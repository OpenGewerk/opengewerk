import { addDays, berlinInstant, type IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import { shippedRules } from '../rules/shipped.js'
import {
  awayDaysOf,
  businessPlace,
  businessVisitsOf,
  mealLimitOver,
  supplementsOf,
  wageParameterProblem,
  type SiteVisit,
  type WageEntry,
  type WagePolicy,
} from './wage-month.js'

/**
 * Supplements and days away (#347) against what section 3b and section 9 (4a)
 * EStG say, case by case. October 2026 is a month with a holiday on a
 * Saturday, the 3rd; the 4th is a Sunday.
 */

const day = (on: string) => on as IsoDate
const at = (on: string, clock: string) => {
  const [hour = 0, minute = 0] = clock.split(':').map(Number)

  return berlinInstant(day(on), hour * 60 + minute)
}
const holidays = new Set(['2026-10-03', '2026-12-25', '2026-12-26', '2027-01-01', '2026-05-01'])
const isHoliday = (on: IsoDate) => holidays.has(on)

const none: WagePolicy = {
  nightBasisPoints: 0,
  nightLateBasisPoints: 0,
  sundayBasisPoints: 0,
  holidayBasisPoints: 0,
  highHolidayBasisPoints: 0,
  emergencyBasisPoints: 0,
  nightFrom: 1200,
  nightUntil: 360,
  onlyHighest: false,
  eves: false,
  awayDayCents: 0,
  awayNightCents: 0,
}
const usual: WagePolicy = {
  ...none,
  nightBasisPoints: 2_500,
  nightLateBasisPoints: 4_000,
  sundayBasisPoints: 5_000,
  holidayBasisPoints: 12_500,
  highHolidayBasisPoints: 15_000,
}

let count = 0
const work = (
  from: readonly [string, string],
  to: readonly [string, string],
  change: Partial<WageEntry> = {},
): WageEntry => ({
  id: `e-${String(++count)}`,
  kind: 'work',
  startedAt: at(...from),
  endedAt: at(...to),
  correctsEntryId: null,
  withdrawn: false,
  jobId: 'j-1',
  siteId: 's-1',
  emergency: false,
  ...change,
})

const year = { from: day('2026-01-01'), to: day('2027-12-31') }
const paid = (
  entries: readonly WageEntry[],
  policy: WagePolicy = usual,
  days = year,
  holiday: (on: IsoDate) => boolean = isHoliday,
) =>
  supplementsOf(entries, days, () => policy, shippedRules, holiday).map((row) => [
    row.kind,
    row.basisPoints,
    row.taxFreeBasisPoints,
    row.minutes,
  ])

describe('a setting of the wage', () => {
  it('ends no night in the hour the clocks change, there twice in October and not at all in March', () => {
    expect(wageParameterProblem('wage.night_until_minute', 120)).toContain('Zeitumstellung')
    expect(wageParameterProblem('wage.night_until_minute', 150)).toContain('Zeitumstellung')
    expect(wageParameterProblem('wage.night_until_minute', 180)).toBeNull()
    expect(wageParameterProblem('wage.night_until_minute', 360)).toBeNull()
  })
})

describe('the supplements', () => {
  it('are none for a day of work on a weekday, and none the business does not pay', () => {
    expect(paid([work(['2026-10-06', '07:00'], ['2026-10-06', '16:00'])])).toEqual([])
    expect(paid([work(['2026-10-04', '07:00'], ['2026-10-04', '16:00'])], none)).toEqual([])
  })

  it('are paid once for time two entries have, and as an emergency call where one is', () => {
    const sunday = '2026-10-04'
    const all = { ...usual, emergencyBasisPoints: 3_000 }
    const call = work([sunday, '10:00'], [sunday, '13:00'], { emergency: true })

    expect(
      paid([
        work([sunday, '08:00'], [sunday, '12:00']),
        work([sunday, '10:00'], [sunday, '12:00']),
      ]),
    ).toEqual([['sunday', 5_000, 5_000, 240]])
    // The job begun during the call is none of it as long as it lasts.
    expect(
      paid(
        [
          work([sunday, '08:00'], [sunday, '11:00']),
          call,
          work([sunday, '12:00'], [sunday, '15:00']),
        ],
        all,
      ),
    ).toEqual([
      ['sunday', 5_000, 5_000, 420],
      ['emergency', 3_000, 0, 180],
    ])
  })

  it('are for the night from 20 to 6, more from midnight to four where it began before', () => {
    // Monday 18:00 to Tuesday 07:00.
    expect(paid([work(['2026-10-05', '18:00'], ['2026-10-06', '07:00'])])).toEqual([
      ['night', 2_500, 2_500, 4 * 60 + 2 * 60],
      ['night_late', 4_000, 4_000, 4 * 60],
    ])
    // Begun at two in the morning, the hours up to four are a night like any other.
    expect(paid([work(['2026-10-06', '02:00'], ['2026-10-06', '08:00'])])).toEqual([
      ['night', 2_500, 2_500, 4 * 60],
    ])
  })

  it('go on over a gap of two hours, and begin anew after a longer one', () => {
    const late = (from: string) =>
      paid([
        work(['2026-10-05', '18:00'], ['2026-10-05', '22:30']),
        work(['2026-10-06', from], ['2026-10-06', '03:00']),
      ])

    expect(late('00:30')).toEqual([
      ['night', 2_500, 2_500, 150],
      ['night_late', 4_000, 4_000, 150],
    ])
    expect(late('00:31')).toEqual([['night', 2_500, 2_500, 299]])
  })

  it('let a break begin no work: the night after it is neither a late one nor the Sunday before', () => {
    // A break from Sunday 23:30 into Monday, and the work only after it.
    expect(
      paid([
        work(['2026-10-04', '23:30'], ['2026-10-05', '00:30'], { kind: 'break' }),
        work(['2026-10-05', '00:30'], ['2026-10-05', '03:00']),
      ]),
    ).toEqual([['night', 2_500, 2_500, 150]])
  })

  it('are free of tax up to the share of a late night only where the night before had work', () => {
    const shift = (until: string) => [
      work(['2026-10-04', '18:00'], ['2026-10-04', until]),
      work(['2026-10-04', until], ['2026-10-05', '00:30'], { kind: 'break' }),
      work(['2026-10-05', '00:30'], ['2026-10-05', '03:00']),
    ]
    const afterMidnight = (until: string) =>
      paid(shift(until)).filter(([kind]) => kind === 'night_late' || kind === 'sunday')

    // Work of the evening alone: the higher rate is paid, and free as any night.
    expect(afterMidnight('20:00')).toEqual([
      ['night_late', 4_000, 2_500, 150],
      ['sunday', 5_000, 5_000, 120],
      ['sunday', 5_000, 0, 150],
    ])
    expect(afterMidnight('20:30')).toEqual([
      ['night_late', 4_000, 4_000, 150],
      ['sunday', 5_000, 5_000, 300],
    ])
  })

  it('are as long as the work, also where they change within a minute of it', () => {
    const at = (time: string) => new Date(`2026-10-06T${time}+02:00`)
    const over = (from: string, until: string) => ({
      ...work(['2026-10-06', '03:00'], ['2026-10-06', '05:00']),
      startedAt: at(from),
      endedAt: at(until),
    })
    const sum = (entry: ReturnType<typeof over>) =>
      paid([entry]).reduce((minutes, [, , , own]) => minutes + Number(own), 0)

    // Half a minute on either side of four, where the night has another share.
    expect(sum(over('03:59:30', '04:00:30'))).toBe(1)
    expect(sum(over('03:00:20', '05:00:20'))).toBe(120)
  })

  it('know the work that began before midnight, also where it is written in two entries', () => {
    expect(
      paid([
        work(['2026-10-05', '21:00'], ['2026-10-05', '23:30']),
        work(['2026-10-06', '00:15'], ['2026-10-06', '02:15']),
      ]),
    ).toEqual([
      ['night', 2_500, 2_500, 150],
      ['night_late', 4_000, 4_000, 120],
    ])
    // Home in between for more than two hours: begun anew.
    expect(
      paid([
        work(['2026-10-05', '20:00'], ['2026-10-05', '21:00']),
        work(['2026-10-06', '01:00'], ['2026-10-06', '02:00']),
      ]),
    ).toEqual([['night', 2_500, 2_500, 120]])
  })

  it('take a holiday before a Sunday, and the night before and after with it', () => {
    // Saturday the 3rd of October is a holiday, Sunday follows.
    expect(paid([work(['2026-10-03', '22:00'], ['2026-10-04', '05:00'])])).toEqual(
      [
        ['night', 2_500, 2_500, 2 * 60 + 60],
        ['night_late', 4_000, 4_000, 4 * 60],
        // Up to four the work of the holiday, which began on it; then the Sunday.
        ['holiday', 12_500, 12_500, 2 * 60 + 4 * 60],
        ['sunday', 5_000, 5_000, 60],
      ].toSorted((left, right) => order(left[0]) - order(right[0])),
    )
    // Monday up to four still belongs to the Sunday it began on.
    expect(paid([work(['2026-10-04', '23:00'], ['2026-10-05', '04:30'])])).toEqual([
      ['night', 2_500, 2_500, 60 + 30],
      ['night_late', 4_000, 4_000, 4 * 60],
      ['sunday', 5_000, 5_000, 5 * 60],
    ])
  })

  it('pay a holiday on a Sunday at least as the Sunday, free of tax as the holiday', () => {
    const only = { ...none, sundayBasisPoints: 6_000 }
    const onSunday = [work(['2026-11-01', '08:00'], ['2026-11-01', '11:00'])]
    const allSaints = (on: IsoDate) => on === '2026-11-01'
    const less = { ...only, holidayBasisPoints: 2_500 }

    expect(paid(onSunday, only, year, allSaints)).toEqual([['sunday', 6_000, 6_000, 180]])
    expect(paid(onSunday, less, year, allSaints)).toEqual([['sunday', 6_000, 6_000, 180]])
    expect(paid(onSunday, { ...only, holidayBasisPoints: 10_000 }, year, allSaints)).toEqual([
      ['holiday', 10_000, 10_000, 180],
    ])
    // Christmas Eve of 2028 is a Sunday, in its afternoon as before, and free of tax as Christmas.
    // Each side of two o'clock by itself: together both would be the same the wrong way round.
    for (const [start, end, free] of [
      ['12:00', '14:00', 5_000],
      ['14:00', '16:00', 6_000],
    ] as const) {
      expect(
        paid([work(['2028-12-24', start], ['2028-12-24', end])], only, {
          from: day('2028-12-01'),
          to: day('2028-12-31'),
        }),
      ).toEqual([['sunday', 6_000, free, 120]])
    }

    // A holiday on another day has nothing of a Sunday.
    expect(paid([work(['2026-10-03', '08:00'], ['2026-10-03', '09:00'])], less)).toEqual([
      ['holiday', 2_500, 2_500, 60],
    ])
  })

  it('pay the hours after midnight as the Sunday before, also where the Monday is a holiday', () => {
    const easter = [work(['2026-04-05', '22:00'], ['2026-04-06', '05:00'])]
    const only = { ...none, sundayBasisPoints: 5_000 }

    // Up to four of the Sunday; the hour after it of the Monday, which has nothing.
    expect(paid(easter, only, year, (on) => on === '2026-04-06')).toEqual([
      ['sunday', 5_000, 5_000, 6 * 60],
    ])
  })

  it('are higher at Christmas and on the 1st of May, from the afternoon of the eves on where that is paid', () => {
    const eves = { ...usual, eves: true }
    const christmasEve = [work(['2026-12-24', '14:00'], ['2026-12-24', '16:00'])]
    const newYearsEve = [work(['2026-12-31', '14:00'], ['2026-12-31', '16:00'])]

    expect(paid(christmasEve, eves)).toEqual([['high_holiday', 15_000, 15_000, 120]])
    expect(paid(newYearsEve, eves)).toEqual([['holiday', 12_500, 12_500, 120]])

    for (const on of ['2026-12-24', '2026-12-31']) {
      expect(paid([work([on, '12:00'], [on, '14:00'])], eves)).toEqual([])
    }

    // Neither is a holiday, and nobody is paid what the business has not said.
    expect(paid(christmasEve)).toEqual([])
    expect(paid(newYearsEve)).toEqual([])
    expect(paid([work(['2026-12-25', '12:00'], ['2026-12-25', '16:00'])])).toEqual([
      ['high_holiday', 15_000, 15_000, 240],
    ])
    expect(paid([work(['2026-05-01', '08:00'], ['2026-05-01', '10:00'])])).toEqual([
      ['high_holiday', 15_000, 15_000, 120],
    ])
  })

  it('stay free of tax up to the shares of the law, also where one of two is paid alone', () => {
    const sunday = [work(['2026-10-04', '08:00'], ['2026-10-04', '09:00'])]

    expect(paid(sunday, { ...none, sundayBasisPoints: 7_000 })).toEqual([
      ['sunday', 7_000, 5_000, 60],
    ])
    // Easter Sunday and Whit Sunday are free like a holiday, also where they are none.
    for (const on of ['2026-04-05', '2026-05-24']) {
      expect(
        paid([work([on, '08:00'], [on, '09:00'])], { ...none, sundayBasisPoints: 13_000 }),
      ).toEqual([['sunday', 13_000, 12_500, 60]])
    }

    // Only that one of the Sundays of a month, also for two entries of each.
    expect(
      paid(
        ['2026-05-17', '2026-05-24', '2026-05-31'].flatMap((on) => [
          work([on, '08:00'], [on, '09:00']),
          work([on, '10:00'], [on, '11:00']),
        ]),
        { ...none, sundayBasisPoints: 13_000 },
        { from: day('2026-05-01'), to: day('2026-05-31') },
      ),
    ).toEqual([
      ['sunday', 13_000, 12_500, 120],
      ['sunday', 13_000, 5_000, 240],
    ])

    // At night on a Sunday 50 and 25 are free together, whatever it is called.
    expect(
      paid([work(['2026-10-04', '21:00'], ['2026-10-04', '22:00'])], {
        ...none,
        sundayBasisPoints: 8_000,
      }),
    ).toEqual([['sunday', 8_000, 7_500, 60]])
  })

  it('pay the highest alone, where the business agreed so', () => {
    expect(
      paid([work(['2026-10-04', '21:00'], ['2026-10-04', '22:00'])], {
        ...usual,
        onlyHighest: true,
      }),
    ).toEqual([['sunday', 5_000, 5_000, 60]])
  })

  it('begin the night when the business says, and count only its hours', () => {
    expect(
      paid([work(['2026-10-06', '20:00'], ['2026-10-06', '23:00'])], {
        ...usual,
        nightFrom: 22 * 60,
      }),
    ).toEqual([['night', 2_500, 2_500, 60]])
  })

  it('tax the one for an emergency call, and leave breaks and withdrawn entries out', () => {
    expect(
      paid(
        [
          work(['2026-10-06', '08:00'], ['2026-10-06', '10:00'], { emergency: true }),
          work(['2026-10-04', '08:00'], ['2026-10-04', '09:00'], { kind: 'break' }),
          work(['2026-10-04', '10:00'], ['2026-10-04', '11:00'], { withdrawn: true }),
        ],
        { ...usual, emergencyBasisPoints: 3_000 },
      ),
    ).toEqual([['emergency', 3_000, 0, 120]])
    // Also at night, where a supplement for the night would be free: it is for the call.
    expect(
      paid([work(['2026-10-06', '20:00'], ['2026-10-06', '22:00'], { emergency: true })], {
        ...none,
        emergencyBasisPoints: 3_000,
      }),
    ).toEqual([['emergency', 3_000, 0, 120]])
  })

  it('count the hour twice that a change of time gives twice, and the days asked for alone', () => {
    // The 25th of October 2026, a Sunday: from 02:00 to 03:00 twice.
    const night = [work(['2026-10-24', '23:00'], ['2026-10-25', '05:00'])]

    expect(paid(night, { ...none, nightLateBasisPoints: 4_000 })).toEqual([
      ['night_late', 4_000, 4_000, 5 * 60],
    ])
    expect(
      paid(
        night,
        { ...none, nightBasisPoints: 2_500 },
        { from: day('2026-10-24'), to: day('2026-10-24') },
      ),
    ).toEqual([['night', 2_500, 2_500, 60]])
  })
})

const order = (kind: unknown) =>
  ['night', 'night_late', 'sunday', 'holiday', 'high_holiday', 'emergency'].indexOf(String(kind))

describe('the days away', () => {
  const october = { from: day('2026-10-01'), to: day('2026-10-31') }
  const away = (
    entries: readonly WageEntry[],
    nights: readonly string[] = [],
    policy: Partial<WagePolicy> = {},
    visits: readonly SiteVisit[] = entries.map((entry) => ({
      siteId: 's-1',
      on: new Date(entry.startedAt).toISOString().slice(0, 10) as IsoDate,
    })),
    businessIsFirstWorkplace = true,
  ) =>
    awayDaysOf(
      entries,
      new Set(nights.map(day)),
      visits,
      october,
      () => ({ ...none, ...policy }),
      shippedRules,
      businessIsFirstWorkplace,
    )

  // Days at the site s-1: so many of each week from a Monday on.
  const there = (from: string, weeks: number, daysAWeek: number) =>
    Array.from({ length: weeks * daysAWeek }, (_, index) => ({
      siteId: 's-1',
      on: new Date(
        Date.parse(`${from}T00:00:00Z`) +
          (Math.floor(index / daysAWeek) * 7 + (index % daysAWeek)) * 86_400_000,
      )
        .toISOString()
        .slice(0, 10) as IsoDate,
    }))

  it('are those of more than eight hours, breaks and gaps included', () => {
    expect(away([work(['2026-10-06', '07:00'], ['2026-10-06', '15:00'])])).toEqual([])
    expect(
      away([
        work(['2026-10-06', '07:00'], ['2026-10-06', '12:00']),
        work(['2026-10-06', '12:30'], ['2026-10-06', '15:01']),
      ]),
    ).toMatchObject([{ on: '2026-10-06', minutes: 481, stay: 'none', allowanceCents: 1_400 }])
    // A few seconds are more, too, though the list names whole minutes.
    expect(
      away([
        {
          ...work(['2026-10-06', '07:00'], ['2026-10-06', '15:00']),
          endedAt: new Date('2026-10-06T15:00:20+02:00'),
        },
      ]),
    ).toMatchObject([{ on: '2026-10-06', minutes: 480, allowanceCents: 1_400 }])
    // At the business first and at a site then: the business is the first place of
    // work, and only the five hours at the site count; it is none, and from home
    // all nine (section 9 (4a) sentence 3 EStG).
    const morning = [
      work(['2026-10-06', '06:00'], ['2026-10-06', '10:00'], { jobId: null, siteId: null }),
      work(['2026-10-06', '10:00'], ['2026-10-06', '15:00']),
    ]

    expect(away(morning)).toEqual([])
    expect(away(morning, [], {}, undefined, false)).toMatchObject([
      { on: '2026-10-06', minutes: 540 },
    ])
    // Back at the business in between, that time is none away either; a journey is.
    expect(
      away([
        work(['2026-10-06', '06:00'], ['2026-10-06', '11:00']),
        work(['2026-10-06', '11:00'], ['2026-10-06', '12:00'], { jobId: null, siteId: null }),
        work(['2026-10-06', '12:00'], ['2026-10-06', '15:30'], {
          jobId: null,
          siteId: null,
          kind: 'travel',
        }),
        work(['2026-10-06', '15:30'], ['2026-10-06', '16:00']),
      ]),
    ).toMatchObject([{ on: '2026-10-06', minutes: 540 }])
    // A break names no job. Beside work at the business it was there, too; between two
    // times at a site it was out there, and counts.
    const pause = { jobId: null, siteId: null, kind: 'break' } as const
    const noon = (before: boolean) => [
      work(['2026-10-06', '07:00'], ['2026-10-06', '11:00']),
      work(['2026-10-06', before ? '11:00' : '11:30'], ['2026-10-06', before ? '11:30' : '12:00'], {
        jobId: null,
        siteId: null,
      }),
      work(
        ['2026-10-06', before ? '11:30' : '11:00'],
        ['2026-10-06', before ? '12:00' : '11:30'],
        pause,
      ),
      work(['2026-10-06', '12:00'], ['2026-10-06', '16:00']),
    ]

    expect(away(noon(true))).toEqual([])
    expect(away(noon(false))).toEqual([])
    expect(
      away([
        work(['2026-10-06', '07:00'], ['2026-10-06', '11:00']),
        work(['2026-10-06', '11:00'], ['2026-10-06', '12:00'], pause),
        work(['2026-10-06', '12:00'], ['2026-10-06', '16:00']),
      ]),
    ).toMatchObject([{ on: '2026-10-06', minutes: 540, allowanceCents: 1_400 }])
    // Of times that overlap only what somebody was at right before and after it counts:
    // with a job that goes on, neither an hour at the business in it that is over, nor
    // one that comes hours later. Each time more than eight hours, and less without the break.
    const shop = (from: string, until: string) =>
      work(['2026-10-06', from], ['2026-10-06', until], { jobId: null, siteId: null })
    const lunch = work(['2026-10-06', '12:00'], ['2026-10-06', '12:30'], pause)

    expect(
      away([work(['2026-10-06', '07:00'], ['2026-10-06', '16:15']), shop('08:00', '09:00'), lunch]),
    ).toMatchObject([{ on: '2026-10-06', minutes: 495 }])
    expect(
      away([
        work(['2026-10-06', '08:00'], ['2026-10-06', '16:15']),
        lunch,
        shop('16:15', '17:00'),
        work(['2026-10-06', '17:00'], ['2026-10-06', '17:10']),
      ]),
    ).toMatchObject([{ on: '2026-10-06', minutes: 505 }])
    // The last hour before it was at the business, whatever else was still running.
    expect(
      away([
        work(['2026-10-06', '07:00'], ['2026-10-06', '12:00']),
        shop('11:00', '12:00'),
        lunch,
        work(['2026-10-06', '12:30'], ['2026-10-06', '16:15']),
      ]),
    ).toEqual([])
    // Out of a day recorded at the business the job in it was out there all the same.
    expect(
      away([shop('06:00', '18:00'), work(['2026-10-06', '07:00'], ['2026-10-06', '17:00'])]),
    ).toMatchObject([{ on: '2026-10-06', minutes: 600, allowanceCents: 1_400 }])
    expect(
      away([shop('07:00', '17:00'), work(['2026-10-06', '06:00'], ['2026-10-06', '18:00'])]),
    ).toEqual([])
    // Nor was anybody back there on a day whose every hour belongs to a job begun since.
    expect(
      away(
        [
          shop('08:00', '17:00'),
          work(['2026-10-06', '08:00'], ['2026-10-06', '12:00']),
          work(['2026-10-06', '12:00'], ['2026-10-06', '18:00']),
        ],
        ['2026-10-05', '2026-10-06'],
      ).map((each) => each.allowanceCents),
    ).toEqual([1_400, 2_800, 1_400])
    // Told twice for the same hours, at the business and for a job, one of them counts.
    const same = (id: string, change: object = {}) =>
      work(['2026-10-06', '06:00'], ['2026-10-06', '18:00'], { id, ...change })

    expect(away([same('a'), same('b', { jobId: null, siteId: null })])).toEqual([])
    expect(away([same('b'), same('a', { jobId: null, siteId: null })])).toMatchObject([
      { minutes: 720 },
    ])
    // Back there in the middle of the break, all of it was beside the business, as it
    // would be with a break before and one after.
    const lunches = (...pauses: (readonly [string, string])[]) => [
      work(['2026-10-06', '07:00'], ['2026-10-06', '12:00']),
      ...pauses.map(([from, until]) => work(['2026-10-06', from], ['2026-10-06', until], pause)),
      shop('12:15', '12:30'),
      work(['2026-10-06', '13:00'], ['2026-10-06', '16:00']),
    ]

    expect(away(lunches(['12:00', '13:00']))).toEqual([])
    expect(away(lunches(['12:00', '12:15'], ['12:30', '13:00']))).toEqual([])
    // And so the first one after it.
    expect(
      away([
        work(['2026-10-06', '07:00'], ['2026-10-06', '12:00']),
        lunch,
        work(['2026-10-06', '12:15'], ['2026-10-06', '16:15']),
        shop('12:30', '13:30'),
      ]),
    ).toEqual([])
    // The journey from the business to the site is away already.
    expect(
      away([
        work(['2026-10-06', '06:00'], ['2026-10-06', '07:00'], { jobId: null, siteId: null }),
        work(['2026-10-06', '07:00'], ['2026-10-06', '08:30'], {
          jobId: null,
          siteId: null,
          kind: 'travel',
        }),
        work(['2026-10-06', '08:30'], ['2026-10-06', '16:00']),
      ]),
    ).toMatchObject([{ on: '2026-10-06', minutes: 540 }])
    // In the workshop all day, nobody was away.
    expect(
      away([work(['2026-10-06', '07:00'], ['2026-10-06', '17:00'], { jobId: null, siteId: null })]),
    ).toEqual([])
  })

  it('give a stretch over midnight to the day with the greater part', () => {
    expect(away([work(['2026-10-06', '20:00'], ['2026-10-07', '05:00'])])).toMatchObject([
      { on: '2026-10-07', minutes: 540 },
    ])
  })

  it('count a day by itself that has more than eight hours, whatever came over midnight', () => {
    const hours = (...entries: Parameters<typeof away>[0]) =>
      away(entries).map((each) => [each.on, each.minutes, each.allowanceCents])
    // Six hours, five of them before midnight: one on the second day.
    const night = work(['2026-10-06', '19:00'], ['2026-10-07', '01:00'])

    expect(hours(night, work(['2026-10-07', '12:00'], ['2026-10-07', '20:00']))).toEqual([
      ['2026-10-07', 540, 1_400],
    ])
    expect(hours(night, work(['2026-10-07', '12:00'], ['2026-10-07', '19:00']))).toEqual([])
    // Between two nights, one mostly of it and one mostly of the next: the hour before
    // midnight is none of the day, neither to have more than eight nor added to them.
    const between = (from: string, until: string) =>
      hours(
        work(['2026-10-06', from], ['2026-10-07', until]),
        work(['2026-10-07', '12:00'], ['2026-10-07', '14:30']),
        work(['2026-10-07', '21:30'], ['2026-10-08', '03:00']),
      )

    expect(between('22:00', '03:00')).toEqual([])
    expect(between('23:00', '04:00')).toEqual([['2026-10-07', 540, 1_400]])
    // With the greater part of the night it has them already, and keeps all of it.
    expect(
      hours(
        work(['2026-10-06', '22:00'], ['2026-10-07', '05:00']),
        work(['2026-10-07', '12:00'], ['2026-10-07', '17:00']),
      ),
    ).toEqual([['2026-10-07', 720, 1_400]])
    // Both days have more than eight of one stretch, each its own.
    expect(hours(work(['2026-10-06', '14:00'], ['2026-10-07', '09:00']))).toEqual([
      ['2026-10-06', 600, 1_400],
      ['2026-10-07', 540, 1_400],
    ])
  })

  it('count no time over midnight for two days, and take none a day needs for its own hours', () => {
    const hours = (night: string, day: string) =>
      away([
        work(['2026-10-06', night], ['2026-10-07', '04:00']),
        work(['2026-10-07', '12:00'], ['2026-10-07', day]),
      ]).map((each) => [each.on, each.minutes])

    // Nine hours, five of them before midnight, and five more: one of the days has more than
    // eight with the four between, not both.
    expect(hours('19:00', '17:00')).toEqual([['2026-10-06', 540]])
    // Thirteen and a half: the first day has more than eight without them.
    expect(hours('14:30', '17:00')).toEqual([
      ['2026-10-06', 570],
      ['2026-10-07', 540],
    ])
    // Without the hours the first day needs, the second has not enough, and takes none
    // of the third either.
    expect(
      away([
        work(['2026-10-06', '19:00'], ['2026-10-07', '04:00']),
        work(['2026-10-07', '12:00'], ['2026-10-07', '15:00']),
        work(['2026-10-07', '22:00'], ['2026-10-08', '05:00']),
        work(['2026-10-08', '12:00'], ['2026-10-08', '16:00']),
      ]).map((each) => [each.on, each.minutes]),
    ).toEqual([
      ['2026-10-06', 540],
      ['2026-10-08', 660],
    ])
    // Beside a night away the first day needs none.
    expect(
      away(
        [
          work(['2026-10-06', '19:00'], ['2026-10-07', '04:00']),
          work(['2026-10-07', '12:00'], ['2026-10-07', '17:00']),
        ],
        ['2026-10-05'],
      ).map((each) => [each.on, each.minutes, each.stay]),
    ).toEqual([
      ['2026-10-05', 0, 'edge'],
      ['2026-10-06', 300, 'edge'],
      ['2026-10-07', 540, 'none'],
    ])
  })

  it('count shift after shift the way that has the most days', () => {
    const hours = (...entries: Parameters<typeof away>[0]) =>
      away(entries).map((each) => [each.on, each.minutes])
    // With the greater parts only the 6th has more than eight hours. By themselves the
    // 6th and the 7th have.
    const night = work(['2026-10-05', '19:00'], ['2026-10-06', '01:30'])
    const between = [
      work(['2026-10-06', '09:00'], ['2026-10-06', '15:00']),
      work(['2026-10-06', '22:00'], ['2026-10-07', '02:00']),
    ]

    expect(
      hours(night, ...between, work(['2026-10-07', '10:00'], ['2026-10-07', '17:30'])),
    ).toEqual([
      ['2026-10-06', 570],
      ['2026-10-07', 570],
    ])
    // Where the 7th has not enough either way, the greater part stays the one that counts.
    expect(
      hours(night, ...between, work(['2026-10-07', '10:00'], ['2026-10-07', '16:00'])),
    ).toEqual([['2026-10-06', 600]])
    // Two shifts on: what the 8th needs of the last one leaves the 7th to what is on itself.
    expect(
      hours(
        work(['2026-10-06', '21:00'], ['2026-10-07', '02:30']),
        work(['2026-10-07', '12:00'], ['2026-10-07', '15:00']),
        work(['2026-10-07', '20:30'], ['2026-10-08', '04:30']),
        work(['2026-10-08', '12:00'], ['2026-10-08', '14:00']),
      ),
    ).toEqual([['2026-10-08', 600]])
    // A day that has them neither way takes nothing from the next one: with the shift
    // before counted whole and the evening by itself the 7th would, but nobody counts so.
    expect(
      hours(
        work(['2026-10-06', '22:00'], ['2026-10-07', '03:00']),
        work(['2026-10-07', '12:00'], ['2026-10-07', '14:30']),
        work(['2026-10-07', '21:30'], ['2026-10-08', '03:00']),
        work(['2026-10-08', '12:00'], ['2026-10-08', '18:00']),
      ),
    ).toEqual([['2026-10-08', 690]])
    // Over two midnights, no day has the greater part of two: each has what is on itself.
    expect(hours(work(['2026-10-06', '18:00'], ['2026-10-08', '06:00']))).toEqual([
      ['2026-10-07', 1_440],
    ])
  })

  it('give a day away from midnight to midnight the whole allowance, also without a night entered', () => {
    const allowed = (
      nights: readonly string[],
      visits: readonly SiteVisit[],
      ...entries: Parameters<typeof away>[0]
    ) => away(entries, nights, {}, visits).map((each) => [each.on, each.allowanceCents])
    const long = work(['2026-10-06', '18:00'], ['2026-10-08', '06:00'])

    expect(allowed([], [], long)).toEqual([['2026-10-07', 2_800]])
    // With one of its two nights entered, too.
    expect(allowed(['2026-10-06'], [], long)).toEqual([
      ['2026-10-06', 1_400],
      ['2026-10-07', 2_800],
    ])
    // The day the clocks go forward is a whole one with its 23 hours.
    expect(
      awayDaysOf(
        [work(['2026-03-28', '18:00'], ['2026-03-30', '06:00'])],
        new Set(),
        [],
        { from: day('2026-03-01'), to: day('2026-03-31') },
        () => none,
        shippedRules,
        true,
      ),
    ).toMatchObject([{ on: '2026-03-29', allowanceCents: 2_800 }])
    // The day they go back has 25, and 24 of them are enough.
    expect(allowed([], [], work(['2026-10-24', '18:00'], ['2026-10-26', '06:00']))).toEqual([
      ['2026-10-25', 2_800],
    ])
    expect(allowed([], [], work(['2026-10-25', '01:00'], ['2026-10-26', '00:00']))).toEqual([
      ['2026-10-25', 2_800],
    ])
    expect(allowed([], [], work(['2026-10-25', '01:15'], ['2026-10-26', '00:00']))).toEqual([
      ['2026-10-25', 1_400],
    ])
    expect(
      allowed(
        [],
        [],
        work(['2026-10-25', '00:00'], ['2026-10-25', '01:00'], { jobId: null }),
        work(['2026-10-25', '01:00'], ['2026-10-26', '00:00']),
      ),
    ).toEqual([['2026-10-25', 1_400]])
    // Nor has a shift over midnight that ends before its 24 hours are full.
    expect(allowed([], [], work(['2026-10-06', '06:00'], ['2026-10-07', '05:30']))).toEqual([
      ['2026-10-06', 1_400],
    ])
    // Half of it where the three months are over is no time away.
    expect(
      allowed(
        [],
        there('2026-07-06', 14, 3),
        work(['2026-10-06', '18:00'], ['2026-10-07', '12:00'], { siteId: 's-2' }),
        work(['2026-10-07', '12:00'], ['2026-10-08', '06:00'], { siteId: 's-1' }),
      ),
    ).toEqual([['2026-10-07', 1_400]])
  })

  it('give the whole allowance to a shift over midnight of 24 hours, for the one day it counts', () => {
    // The letter of the tax office of 25 November 2020, number 47 and example 31 at its end:
    // 28 euros for 24 hours without a night away, though no calendar day is full.
    const allowed = (
      visits: readonly SiteVisit[],
      nights: readonly string[],
      ...entries: Parameters<typeof away>[0]
    ) => away(entries, nights, {}, visits).map((each) => [each.on, each.allowanceCents])
    const long = work(['2026-10-06', '06:00'], ['2026-10-07', '07:30'])

    expect(allowed([], [], long)).toEqual([['2026-10-06', 2_800]])
    expect(allowed([], [], work(['2026-10-06', '16:00'], ['2026-10-07', '16:00']))).toEqual([
      ['2026-10-07', 2_800],
    ])
    // Beside a night away before it, too, but not with the night in the middle of it.
    expect(allowed([], ['2026-10-05'], long)).toEqual([
      ['2026-10-05', 1_400],
      ['2026-10-06', 2_800],
    ])
    expect(allowed([], ['2026-10-06'], long)).toEqual([
      ['2026-10-06', 1_400],
      ['2026-10-07', 1_400],
    ])
    // Either day has more than eight hours by itself: two small ones, no hour twice.
    expect(allowed([], [], work(['2026-10-06', '06:00'], ['2026-10-07', '12:00']))).toEqual([
      ['2026-10-06', 1_400],
      ['2026-10-07', 1_400],
    ])
    // At a place whose three months are over some of it is no time away.
    expect(
      allowed(
        there('2026-07-06', 14, 3),
        [],
        work(['2026-10-06', '06:00'], ['2026-10-07', '04:00'], { siteId: 's-2' }),
        work(['2026-10-07', '04:00'], ['2026-10-07', '07:30'], { siteId: 's-1' }),
      ),
    ).toEqual([['2026-10-06', 1_400]])
    // Two such shifts are two whole days, and no third small one in between.
    expect(allowed([], [], long, work(['2026-10-07', '20:00'], ['2026-10-08', '20:30']))).toEqual([
      ['2026-10-06', 2_800],
      ['2026-10-08', 2_800],
    ])
  })

  it('give no whole allowance to 24 hours with some of them at the business', () => {
    const entries = [
      work(['2026-10-06', '06:00'], ['2026-10-06', '12:00']),
      work(['2026-10-06', '12:00'], ['2026-10-06', '13:00'], { jobId: null, siteId: null }),
      work(['2026-10-06', '13:00'], ['2026-10-07', '07:30']),
    ]

    expect(away(entries, [], {}, []).map((each) => [each.on, each.allowanceCents])).toEqual([
      ['2026-10-06', 1_400],
    ])
  })

  it('give it to 24 hours with some at the business before or after them', () => {
    const at = (...times: [readonly [string, string], readonly [string, string]]) =>
      work(...times, { jobId: null, siteId: null })
    const out = work(['2026-10-06', '06:30'], ['2026-10-07', '07:30'])

    for (const beside of [
      at(['2026-10-06', '06:00'], ['2026-10-06', '06:30']),
      at(['2026-10-07', '07:30'], ['2026-10-07', '08:00']),
    ]) {
      expect(away([beside, out], [], {}, [])).toMatchObject([
        { on: '2026-10-06', minutes: 1_500, allowanceCents: 2_800 },
      ])
    }
  })

  it('count a day from midnight to midnight as a whole one also when the days are chosen', () => {
    // The 8th is whole by itself, so its shift needs nothing of the 9th, which has
    // more than eight hours of its own.
    expect(
      away(
        [
          work(['2026-10-08', '00:00'], ['2026-10-09', '06:00']),
          work(['2026-10-09', '17:30'], ['2026-10-11', '00:00']),
        ],
        [],
        {},
        [],
      ).map((each) => [each.on, each.minutes, each.allowanceCents]),
    ).toEqual([
      ['2026-10-08', 1_440, 2_800],
      ['2026-10-09', 750, 1_400],
      ['2026-10-10', 1_440, 2_800],
    ])
  })

  it('leave an evening abroad to its own day where the next one has an allowance without it', () => {
    const evening = work(['2026-10-06', '18:00'], ['2026-10-07', '00:00'], { siteId: 's-9' })
    const visits = [{ siteId: 's-9', on: day('2026-10-06'), abroad: true }]
    const allowed = (...entries: Parameters<typeof away>[0]) =>
      away(entries, [], {}, visits).map((each) => [
        each.on,
        each.minutes,
        each.abroad,
        each.allowanceCents,
      ])

    // Nine hours for either of the days: abroad there are none for it.
    expect(
      allowed(
        evening,
        work(['2026-10-07', '00:00'], ['2026-10-07', '03:00']),
        work(['2026-10-07', '12:00'], ['2026-10-07', '18:00']),
      ),
    ).toEqual([['2026-10-07', 540, false, 1_400]])
    // Both days have enough by themselves, and the evening is part of neither.
    expect(
      allowed(
        work(['2026-10-06', '05:00'], ['2026-10-06', '14:00']),
        evening,
        work(['2026-10-07', '00:00'], ['2026-10-07', '07:00']),
        work(['2026-10-07', '12:00'], ['2026-10-07', '15:00']),
      ),
    ).toEqual([
      ['2026-10-06', 540, false, 1_400],
      ['2026-10-07', 600, false, 1_400],
    ])
  })

  it('count a shift of December 2019 for its own day, and one over the turn for the day it is on', () => {
    const counted = (month: '2019-12' | '2020-01', ...entries: readonly WageEntry[]) =>
      awayDaysOf(
        entries,
        new Set(),
        [],
        { from: day(`${month}-01`), to: day(`${month}-31`) },
        () => none,
        shippedRules,
        true,
      ).map((each) => [each.on, each.minutes, each.allowanceCents])
    const before = work(['2019-12-30', '20:00'], ['2019-12-31', '06:00'])
    const over = work(['2019-12-31', '20:00'], ['2020-01-01', '06:00'])

    // Twelve euros until 2019, fourteen since, and nothing in both months or in neither.
    expect(counted('2019-12', before)).toEqual([['2019-12-31', 600, 1_200]])
    expect(counted('2020-01', before)).toEqual([])
    expect(counted('2019-12', over)).toEqual([])
    expect(counted('2020-01', over)).toEqual([['2020-01-01', 600, 1_400]])
  })

  it('know the place after a thousand nights without an entry, and walk them once', () => {
    let asked = 0

    // Counted and not timed: with each day walking the nights left again it is half a million.
    class Counted extends Set<IsoDate> {
      override has(value: IsoDate) {
        asked += 1

        return super.has(value)
      }

      // Gone through from the start is as many as there are.
      override values() {
        asked += this.size

        return super.values()
      }

      override [Symbol.iterator]() {
        return this.values()
      }

      override keys() {
        return this.values()
      }

      override entries() {
        asked += this.size

        return super.entries()
      }

      override forEach(...how: Parameters<Set<IsoDate>['forEach']>) {
        asked += this.size
        super.forEach(...how)
      }
    }

    const nights = new Counted(
      Array.from({ length: 1_092 }, (_, night) => addDays(day('2024-01-05'), night)),
    )

    const found = awayDaysOf(
      [],
      nights,
      [{ siteId: 's-1', on: day('2024-01-05'), abroad: true }],
      october,
      () => none,
      shippedRules,
      true,
    )

    expect(found).toHaveLength(31)
    // Still abroad, where nothing is granted: the month begins almost three years after.
    expect(found.every((each) => each.abroad && each.allowanceCents === 0)).toBe(true)
    expect(nights.size).toBe(1_092)
    expect(asked).toBeLessThan(20 * nights.size)
  })

  it('count shift after shift so that most days have an allowance, the three months in mind', () => {
    const at = (siteId: string, ...times: [readonly [string, string], readonly [string, string]]) =>
      work(...times, { siteId })
    const hours = (visits: readonly SiteVisit[], ...entries: Parameters<typeof away>[0]) =>
      away(entries, [], {}, visits).map((each) => [each.on, each.minutes, each.allowanceCents])
    const paid = (visits: readonly SiteVisit[], ...entries: Parameters<typeof away>[0]) =>
      away(entries, [], { awayDayCents: 2_000 }, visits).map((each) => [
        each.on,
        each.paidCents,
        each.taxFreeCents,
      ])
    const late = at('s-1', ['2026-10-06', '18:00'], ['2026-10-07', '00:00'])
    const after = [
      at('s-2', ['2026-10-07', '00:00'], ['2026-10-07', '03:00']),
      at('s-2', ['2026-10-07', '12:00'], ['2026-10-07', '18:00']),
    ]

    // Either way one of the days has nine hours: the first one, with the greater part,
    // and the second one where the three months at the place of the first are over.
    expect(hours([], late, ...after)).toEqual([['2026-10-06', 540, 1_400]])
    expect(hours(there('2026-07-06', 14, 3), late, ...after)).toEqual([['2026-10-07', 540, 1_400]])
    // Paid the same for either, it is the one free of tax as well.
    expect(paid(there('2026-07-06', 14, 3), late, ...after)).toEqual([['2026-10-07', 2_000, 1_400]])
    // Over on the day it counts for, though not yet on the day it was.
    expect(
      hours(
        there('2026-07-06', 14, 3),
        at('s-1', ['2026-10-05', '20:00'], ['2026-10-06', '00:00']),
        at('s-2', ['2026-10-06', '00:00'], ['2026-10-06', '05:00']),
      ),
    ).toEqual([['2026-10-06', 540, 0]])

    const since = there('2026-05-04', 24, 5)
    const shifts = (site: string) => [
      at('s-1', ['2026-10-05', '19:00'], ['2026-10-06', '01:30']),
      at(site, ['2026-10-06', '09:00'], ['2026-10-06', '15:00']),
      at(site, ['2026-10-06', '22:00'], ['2026-10-07', '02:00']),
      at('s-1', ['2026-10-07', '10:00'], ['2026-10-07', '17:30']),
    ]

    // One day with an allowance goes before two without, and two without before one.
    expect(hours(since, ...shifts('s-2'))).toEqual([['2026-10-06', 600, 1_400]])
    expect(hours(since, ...shifts('s-1'))).toEqual([
      ['2026-10-06', 570, 0],
      ['2026-10-07', 570, 0],
    ])
    // Where the business pays for each of the two, neither is given up for the allowance.
    expect(paid(since, ...shifts('s-2'))).toEqual([
      ['2026-10-06', 2_000, 0],
      ['2026-10-07', 2_000, 0],
    ])
  })

  it('know the three months over beside a night away, too, where an evening goes to the next day', () => {
    // At s-1 since May, so its three months are over; s-2 is new. After the night the evening
    // at s-2 stays on the 7th: most of that day is there, and the 8th has nine hours by itself.
    const visits = [
      ...there('2026-05-04', 23, 5),
      { siteId: 's-2', on: day('2026-10-07') },
      { siteId: 's-2', on: day('2026-10-08') },
    ]
    const evening = work(['2026-10-07', '18:30'], ['2026-10-08', '09:00'], { siteId: 's-2' })
    const before = work(['2026-10-06', '08:00'], ['2026-10-06', '17:00'])
    const allowed = (...entries: Parameters<typeof away>[0]) =>
      away(entries, ['2026-10-06'], {}, visits).map((each) => [
        each.on,
        each.minutes,
        each.limited,
        each.allowanceCents,
      ])

    expect(
      allowed(before, work(['2026-10-07', '08:00'], ['2026-10-07', '12:00']), evening),
    ).toEqual([
      ['2026-10-06', 540, true, 0],
      ['2026-10-07', 570, false, 1_400],
      ['2026-10-08', 540, false, 1_400],
    ])
    // Also where the day began at s-1 without any work there. It is at s-2 whichever day the
    // evening counts for, so the greater part decides.
    expect(allowed(before, evening)).toEqual([
      ['2026-10-06', 540, true, 0],
      ['2026-10-07', 0, false, 1_400],
      ['2026-10-08', 870, false, 1_400],
    ])
  })

  it('know where a day beside a night away began, though its hours count for the day before', () => {
    const shift = (siteId: string) =>
      work(['2026-10-08', '15:00'], ['2026-10-09', '05:30'], { siteId })
    const brief = (rows: ReturnType<typeof away>) =>
      rows.map((each) => [each.on, each.minutes, each.limited, each.abroad, each.allowanceCents])

    // The whole shift counts for the 8th. The 9th is where it ended all the same, and so is the
    // morning of the 10th.
    expect(brief(away([shift('s-1')], ['2026-10-09'], {}, there('2026-05-04', 23, 5)))).toEqual([
      ['2026-10-08', 870, true, false, 0],
      ['2026-10-09', 0, true, false, 0],
      ['2026-10-10', 0, true, false, 0],
    ])
    expect(
      brief(
        away([shift('s-9')], ['2026-10-09'], {}, [
          { siteId: 's-9', on: day('2026-10-08'), abroad: true },
          { siteId: 's-9', on: day('2026-10-09'), abroad: true },
        ]),
      ),
    ).toEqual([
      ['2026-10-08', 870, false, true, 0],
      ['2026-10-09', 0, false, true, 0],
      ['2026-10-10', 0, false, true, 0],
    ])
    // Where the day has work of its own, it is there.
    expect(
      brief(
        away(
          [shift('s-1'), work(['2026-10-09', '10:00'], ['2026-10-09', '14:00'], { siteId: 's-2' })],
          ['2026-10-09'],
          {},
          there('2026-05-04', 23, 5),
        ),
      ),
    ).toEqual([
      ['2026-10-08', 870, true, false, 0],
      ['2026-10-09', 240, false, false, 1_400],
      ['2026-10-10', 0, false, false, 1_400],
    ])
    // On the journey back from abroad the hours of the day name no place: it began there.
    expect(
      brief(
        away(
          [
            shift('s-9'),
            work(['2026-10-09', '08:00'], ['2026-10-09', '18:00'], {
              kind: 'travel',
              siteId: null,
            }),
          ],
          [],
          {},
          [
            { siteId: 's-9', on: day('2026-10-08'), abroad: true },
            { siteId: 's-9', on: day('2026-10-09'), abroad: true },
          ],
        ),
      ),
    ).toEqual([
      ['2026-10-08', 870, false, true, 0],
      ['2026-10-09', 600, false, true, 0],
    ])
    // A place that is new has its allowances.
    expect(brief(away([shift('s-2')], ['2026-10-09'], {}, there('2026-05-04', 23, 5)))).toEqual([
      ['2026-10-08', 870, false, false, 1_400],
      ['2026-10-09', 0, false, false, 1_400],
      ['2026-10-10', 0, false, false, 1_400],
    ])
  })

  it('know where somebody went days before the first entry there', () => {
    // Away since Friday the 9th, and at work from Monday on.
    const days = (
      siteId: string,
      nights: readonly string[],
      visits: readonly SiteVisit[],
      ...before: Parameters<typeof away>[0]
    ) =>
      away(
        [...before, work(['2026-10-12', '08:00'], ['2026-10-12', '16:00'], { siteId })],
        [...nights],
        {},
        [...visits],
      ).map((each) => [each.on, each.limited, each.abroad, each.allowanceCents])
    const nights = ['2026-10-09', '2026-10-10', '2026-10-11']
    const abroad = [{ siteId: 's-9', on: day('2026-10-12'), abroad: true }]

    expect(days('s-9', nights, abroad)).toEqual([
      ['2026-10-09', false, true, 0],
      ['2026-10-10', false, true, 0],
      ['2026-10-11', false, true, 0],
      ['2026-10-12', false, true, 0],
    ])
    expect(days('s-1', nights, there('2026-05-04', 22, 5))).toEqual([
      ['2026-10-09', true, false, 0],
      ['2026-10-10', true, false, 0],
      ['2026-10-11', true, false, 0],
      ['2026-10-12', true, false, 0],
    ])
    expect(days('s-2', nights, there('2026-05-04', 22, 5))).toEqual([
      ['2026-10-09', false, false, 1_400],
      ['2026-10-10', false, false, 2_800],
      ['2026-10-11', false, false, 2_800],
      ['2026-10-12', false, false, 1_400],
    ])
    // Also over a day on the road that names no place.
    expect(
      days(
        's-9',
        nights,
        abroad,
        work(['2026-10-10', '10:00'], ['2026-10-10', '14:00'], { kind: 'travel', siteId: null }),
      ),
    ).toEqual([
      ['2026-10-09', false, true, 0],
      ['2026-10-10', false, true, 0],
      ['2026-10-11', false, true, 0],
      ['2026-10-12', false, true, 0],
    ])
    // A night at home between them, and nothing says where the first ones were.
    expect(days('s-9', ['2026-10-09', '2026-10-11'], abroad)).toEqual([
      ['2026-10-09', false, false, 1_400],
      ['2026-10-10', false, false, 1_400],
      ['2026-10-11', false, true, 0],
      ['2026-10-12', false, true, 0],
    ])
  })

  it('are abroad where only a break says so, with no visit there before', () => {
    const journey = { kind: 'travel', jobId: null, siteId: null } as const
    const day6 = (change: Partial<WageEntry>) =>
      away(
        [
          work(['2026-10-06', '06:00'], ['2026-10-06', '11:00'], journey),
          work(['2026-10-06', '11:00'], ['2026-10-06', '12:00'], { kind: 'break', ...change }),
          work(['2026-10-06', '12:00'], ['2026-10-06', '17:00'], journey),
        ],
        [],
        { awayDayCents: 1_400 },
        [],
      ).map((each) => [each.on, each.abroad, each.allowanceCents, each.taxFreeCents])

    expect(day6({ siteId: 's-9', abroad: true })).toEqual([['2026-10-06', true, 0, 0]])
    expect(day6({ siteId: 's-9', abroad: false })).toEqual([['2026-10-06', false, 1_400, 1_400]])
  })

  it('see work abroad on a day beside a night away, though it counts for the day beside it', () => {
    // Another day's visit abroad would tell where the night was, and there is none.
    const eighth = (night: string, ...entries: Parameters<typeof away>[0]) =>
      away(
        entries,
        [night],
        {},
        ['2026-10-08', night === '2026-10-07' ? '2026-10-09' : '2026-10-07'].map((on) => ({
          siteId: 's-9',
          on: day(on),
          abroad: true,
        })),
      )
        .filter((each) => each.on === '2026-10-08')
        .map((each) => [each.minutes, each.abroad, each.allowanceCents])

    // At home in the morning, abroad from the evening on, into the 9th.
    expect(
      eighth(
        '2026-10-07',
        work(['2026-10-08', '08:00'], ['2026-10-08', '12:00'], { siteId: 's-2' }),
        work(['2026-10-08', '21:00'], ['2026-10-09', '06:00'], { siteId: 's-9' }),
      ),
    ).toEqual([[240, true, 0]])
    // And the other way round: abroad since the 7th until the early morning, then at home.
    expect(
      eighth(
        '2026-10-08',
        work(['2026-10-07', '18:00'], ['2026-10-08', '05:00'], { siteId: 's-9' }),
        work(['2026-10-08', '12:00'], ['2026-10-08', '16:00'], { siteId: 's-2' }),
      ),
    ).toEqual([[240, true, 0]])
  })

  it('know where a day beside a night away ended, though its evening counts for the day after', () => {
    // There since the 7th without an entry, and at work from the evening of the 8th on. The
    // shift counts for the 9th, but the 8th was at its place, and so was the 7th.
    const days = (siteId: string, visits: readonly SiteVisit[]) =>
      away(
        [work(['2026-10-08', '21:00'], ['2026-10-09', '06:00'], { siteId })],
        ['2026-10-07'],
        {},
        [...visits],
      ).map((each) => [each.on, each.minutes, each.limited, each.abroad, each.allowanceCents])

    expect(days('s-1', there('2026-05-04', 23, 5))).toEqual([
      ['2026-10-07', 0, true, false, 0],
      ['2026-10-08', 0, true, false, 0],
      ['2026-10-09', 540, true, false, 0],
    ])
    expect(
      days('s-9', [
        { siteId: 's-9', on: day('2026-10-08'), abroad: true },
        { siteId: 's-9', on: day('2026-10-09'), abroad: true },
      ]),
    ).toEqual([
      ['2026-10-07', 0, false, true, 0],
      ['2026-10-08', 0, false, true, 0],
      ['2026-10-09', 540, false, true, 0],
    ])
    expect(days('s-2', there('2026-05-04', 23, 5))).toEqual([
      ['2026-10-07', 0, false, false, 1_400],
      ['2026-10-08', 0, false, false, 1_400],
      ['2026-10-09', 540, false, false, 1_400],
    ])
  })

  it('keep apart where somebody was at the end of a day, whichever way it is counted', () => {
    // The evening ends at s-1, whose three months are over, with a journey through the night
    // after it. Both ways the 6th has its allowance. With the evening it would have ended at
    // s-1, and the morning after the next night with it; by itself nothing says so.
    const rows = away(
      [
        work(['2026-10-05', '17:00'], ['2026-10-05', '20:30'], { siteId: 's-2' }),
        work(['2026-10-05', '20:30'], ['2026-10-05', '22:00']),
        work(['2026-10-05', '22:00'], ['2026-10-06', '09:30'], { kind: 'travel', siteId: null }),
      ],
      ['2026-10-06'],
      {},
      there('2026-05-04', 22, 5),
    )

    expect(rows.map((each) => [each.on, each.minutes, each.limited, each.allowanceCents])).toEqual([
      ['2026-10-06', 570, false, 1_400],
      ['2026-10-07', 0, false, 1_400],
    ])
  })

  it('come to the same at the turn of a month as within one', () => {
    const over = there('2026-05-04', 23, 5)
    const brief = (rows: ReturnType<typeof away>) =>
      rows.map((each) => [each.on, each.minutes, each.abroad, each.allowanceCents])

    // The evening of the 30th of September is part of that day, which has more than eight
    // hours with the morning before it: October does not count it again.
    expect(
      brief(
        away(
          [
            work(['2026-09-29', '20:00'], ['2026-09-30', '04:00'], { siteId: 's-2' }),
            work(['2026-09-30', '17:00'], ['2026-10-01', '06:00'], { siteId: 's-2' }),
            work(['2026-10-01', '06:00'], ['2026-10-01', '16:00']),
          ],
          [],
          {},
          over,
        ),
      ),
    ).toEqual([['2026-10-01', 960, false, 0]])
    // The morning of the 1st of November makes a day of that one, and the 31st has enough
    // without it.
    expect(
      brief(
        away([
          work(['2026-10-31', '14:00'], ['2026-11-01', '07:00']),
          work(['2026-11-01', '10:00'], ['2026-11-01', '12:00']),
        ]),
      ),
    ).toEqual([['2026-10-31', 600, false, 1_400]])
  })

  it('know the place of a day without an entry from the days around it', () => {
    const abroad = [{ siteId: 's-9', on: day('2026-09-21'), abroad: true }]
    const nightsSince = Array.from({ length: 10 }, (_, n) => addDays(day('2026-09-21'), n))
    const elsewhere = (nights: readonly string[], entry: WageEntry) =>
      away([entry], nights, {}, abroad).map((each) => [each.on, each.abroad])

    // Abroad since September, also where the first entry of October is one at home.
    expect(elsewhere(nightsSince, work(['2026-10-01', '08:00'], ['2026-10-01', '12:00']))).toEqual([
      ['2026-10-01', true],
    ])
    // With a night at home in between nothing says that it was abroad again.
    for (const home of nightsSince) {
      expect(
        elsewhere(
          nightsSince.filter((night) => night !== home),
          work(['2026-10-01', '08:00'], ['2026-10-01', '12:00']),
        ),
      ).toEqual(home === '2026-09-30' ? [] : [['2026-10-01', false]])
    }
    // Home since the 6th from a place whose three months are over, and away for a night later
    // on: nothing says that it was there again.
    expect(
      away(
        [work(['2026-10-06', '08:00'], ['2026-10-06', '17:00'])],
        ['2026-10-20'],
        {},
        there('2026-05-04', 23, 5),
      ).map((each) => [each.on, each.limited, each.allowanceCents]),
    ).toEqual([
      ['2026-10-06', true, 0],
      ['2026-10-20', false, 1_400],
      ['2026-10-21', false, 1_400],
    ])
    // On the way there on the 8th, without an entry on that day.
    expect(
      elsewhere(
        ['2026-10-08'],
        work(['2026-10-09', '08:00'], ['2026-10-09', '12:00'], { siteId: 's-9' }),
      ),
    ).toEqual([
      ['2026-10-08', true],
      ['2026-10-09', true],
    ])
  })

  it('take the first of two places with as much time for the one of the day', () => {
    // Six hours at s-2 and, after midnight, as many at s-1, whose three months are over.
    expect(
      away(
        [
          work(['2026-10-07', '18:00'], ['2026-10-08', '00:00'], { siteId: 's-2' }),
          work(['2026-10-08', '00:30'], ['2026-10-08', '06:30']),
        ],
        ['2026-10-08'],
        {},
        there('2026-05-04', 23, 5),
      ).map((each) => [each.on, each.minutes, each.limited, each.allowanceCents]),
    ).toEqual([
      ['2026-10-08', 750, false, 1_400],
      ['2026-10-09', 0, true, 0],
    ])
  })

  it('are whole between two nights away, and half on the days before and after', () => {
    expect(
      away(
        [work(['2026-10-06', '13:00'], ['2026-10-06', '17:00'])],
        ['2026-10-06', '2026-10-07'],
      ).map((each) => [each.on, each.stay, each.allowanceCents]),
    ).toEqual([
      ['2026-10-06', 'edge', 1_400],
      ['2026-10-07', 'whole', 2_800],
      ['2026-10-08', 'edge', 1_400],
    ])
  })

  it('take the time at the business out once, also where two entries overlap there', () => {
    const inside = (from: string, until: string) =>
      work(['2026-10-06', from], ['2026-10-06', until], { jobId: null, siteId: null })
    const day = (...entries: Parameters<typeof away>[0]) =>
      away([
        work(['2026-10-06', '07:00'], ['2026-10-06', '10:00']),
        ...entries,
        work(['2026-10-06', '11:30'], ['2026-10-06', '17:00']),
      ])

    // An hour and a half of the ten: eight and a half are left.
    for (const both of [
      [inside('10:00', '11:00'), inside('10:30', '11:30')],
      [inside('10:00', '11:30'), inside('10:15', '10:45'), inside('11:00', '11:30')],
    ]) {
      expect(day(...both)).toMatchObject([{ minutes: 510, allowanceCents: 1_400 }])
    }

    // Two that only follow each other are taken out both.
    expect(day(inside('10:00', '10:45'), inside('10:45', '11:30'))).toMatchObject([
      { minutes: 510 },
    ])
    expect(day(inside('09:00', '10:00'), inside('10:00', '11:30'))).toEqual([])
  })

  it('take the time at a place whose three months are over out once, too', () => {
    const at = (siteId: string, from: string, until: string) =>
      work(['2026-10-06', from], ['2026-10-06', until], { siteId })
    // Three hours at the place since July, told twice, and nine at another.
    const twice = [at('s-1', '07:00', '10:00'), at('s-1', '07:00', '10:00')]
    const visits = [...there('2026-07-06', 14, 3), { siteId: 's-2', on: '2026-10-06' as IsoDate }]
    const limited = (entries: Parameters<typeof away>[0]) =>
      away(entries, [], {}, visits).map((each) => [each.minutes, each.limited])

    expect(limited([...twice, at('s-2', '10:00', '19:00')])).toEqual([[720, false]])
    expect(limited([...twice, at('s-2', '10:00', '17:00')])).toEqual([[600, true]])

    // An hour of it told at the business as well: out of the eleven and a half either way, once.
    const inside = work(['2026-10-06', '08:00'], ['2026-10-06', '09:00'], {
      jobId: null,
      siteId: null,
    })

    expect(limited([...twice, inside, at('s-2', '10:00', '18:30')])).toEqual([[630, false]])
    // Half an hour less, and what is left is no more than eight hours.
    expect(limited([...twice, inside, at('s-2', '10:00', '18:00')])).toEqual([[600, true]])
    // With a night after it the day goes by where most of it was: four hours, not three told twice.
    expect(
      away([...twice, at('s-2', '10:00', '14:00')], ['2026-10-06'], {}, visits)[0],
    ).toMatchObject({ on: '2026-10-06', stay: 'edge', limited: false })
  })

  it('take the place from the job that counts where two overlap', () => {
    const at = (siteId: string, from: string, until: string, change: object = {}) =>
      work(['2026-10-06', from], ['2026-10-06', until], { siteId, ...change })
    const visits = [...there('2026-07-06', 14, 3), { siteId: 's-2', on: '2026-10-06' as IsoDate }]
    const limited = (entries: Parameters<typeof away>[0], nights: string[] = []) =>
      away(entries, nights, {}, visits)
        .filter((each) => each.on === '2026-10-06')
        .map((each) => [each.limited, each.allowanceCents])

    // Ten hours at the place since July out of a day told for the new one, and the other way round.
    const old = [at('s-2', '06:00', '18:00'), at('s-1', '07:00', '17:00')]
    const fresh = [at('s-1', '06:00', '18:00'), at('s-2', '07:00', '17:00')]

    expect(limited(old)).toEqual([[true, 0]])
    expect(limited(old, ['2026-10-06'])).toEqual([[true, 0]])
    expect(limited(fresh)).toEqual([[false, 1_400]])
    expect(limited(fresh, ['2026-10-06'])).toEqual([[false, 1_400]])

    // A break that names the job was there: with it, half of the day is no time away.
    const pause = at('s-1', '10:00', '12:00', { kind: 'break' })
    const around = [at('s-2', '07:00', '10:00'), at('s-2', '12:00', '16:30')]

    expect(limited([...around, pause])).toEqual([[true, 0]])
    expect(limited([...around, { ...pause, siteId: null, jobId: null }])).toEqual([[false, 1_400]])
  })

  it('end with the time at the business that a job still runs into', () => {
    const shift = [
      work(['2026-10-06', '06:00'], ['2026-10-06', '18:00']),
      work(['2026-10-06', '18:00'], ['2026-10-07', '08:00']),
    ]
    const back = (from: string) =>
      work(['2026-10-07', from], ['2026-10-07', '12:00'], { jobId: null, siteId: null })

    // Twenty-five hours without having been back, and twenty-three.
    expect(away([...shift, back('07:00')])).toMatchObject([
      { minutes: 1_500, allowanceCents: 2_800 },
    ])
    expect(away([...shift, back('05:00')])).toMatchObject([
      { minutes: 1_380, allowanceCents: 1_400 },
    ])
  })

  it('are not whole between two nights where somebody was at the business that day', () => {
    const nights = ['2026-10-06', '2026-10-07']
    const inside = (change: object = {}) =>
      work(['2026-10-07', '09:00'], ['2026-10-07', '10:00'], {
        jobId: null,
        siteId: null,
        ...change,
      })
    const middle = (...entries: Parameters<typeof away>[0]) =>
      away(entries, nights).find((each) => each.on === '2026-10-07')

    expect(middle(inside())).toMatchObject({ stay: 'edge', allowanceCents: 1_400 })
    // Beside work for a job as well.
    expect(middle(inside(), work(['2026-10-07', '10:00'], ['2026-10-07', '18:00']))).toMatchObject({
      stay: 'edge',
    })
    // Withdrawn since, nobody was there.
    expect(middle(inside({ withdrawn: true }))).toMatchObject({ stay: 'whole' })
    // On the way, at a break or for a job nobody is at the business.
    for (const change of [{ kind: 'travel' }, { kind: 'break' }, { jobId: 'job-1' }]) {
      expect(middle(inside(change))).toMatchObject({ stay: 'whole', allowanceCents: 2_800 })
    }
  })

  it('pay what the business agreed, free of tax up to the allowance', () => {
    const policy = { awayDayCents: 1_000, awayNightCents: 4_000 }

    expect(
      away([work(['2026-10-06', '07:00'], ['2026-10-06', '17:00'])], [], policy),
    ).toMatchObject([{ paidCents: 1_000, taxFreeCents: 1_000 }])
    expect(away([], ['2026-10-06'], policy)).toMatchObject([
      { stay: 'edge', paidCents: 4_000, taxFreeCents: 1_400 },
      { stay: 'edge', paidCents: 4_000, taxFreeCents: 1_400 },
    ])
  })

  it('bring no allowance any more once the three months at one place are over', () => {
    const entries = ['2026-10-05', '2026-10-06', '2026-10-07'].map((on) =>
      work([on, '07:00'], [on, '17:00']),
    )

    // There since the 6th of July: over from the 6th of October on.
    expect(
      away(entries, [], { awayDayCents: 1_400 }, there('2026-07-06', 14, 3)).map((each) => [
        each.on,
        each.limited,
        each.allowanceCents,
        each.taxFreeCents,
      ]),
    ).toEqual([
      ['2026-10-05', false, 1_400, 1_400],
      ['2026-10-06', true, 0, 0],
      ['2026-10-07', true, 0, 0],
    ])
  })

  it('count the three months from the first week of three days, and end them by four weeks away', () => {
    const over = (visits: ReturnType<typeof there>, on: string) =>
      mealLimitOver(visits, 's-1', day(on), shippedRules)

    // Once a week since January is no place of work yet; three days a week make it one.
    expect(over([...there('2026-01-05', 39, 1), ...there('2026-10-05', 1, 4)], '2026-10-08')).toBe(
      false,
    )
    // Begun, a week with two days does not stop it.
    expect(over([...there('2026-06-01', 18, 5), ...there('2026-10-05', 1, 2)], '2026-10-06')).toBe(
      true,
    )
    // Four weeks elsewhere do.
    expect(over([...there('2026-04-06', 20, 5), ...there('2026-10-05', 1, 5)], '2026-10-09')).toBe(
      false,
    )
    // 28 days from one day there to the next are less than four weeks without it, 29 are not.
    const fourWeeks = there('2026-04-06', 1, 3)
    const every28 = [
      ...fourWeeks,
      ...['2026-05-06', '2026-06-03', '2026-07-01'].flatMap((on) => there(on, 1, 1)),
    ]

    expect(over([...every28, ...there('2026-07-29', 1, 1)], '2026-07-29')).toBe(true)
    expect(over([...every28, ...there('2026-07-30', 1, 1)], '2026-07-30')).toBe(false)
    // Also before the first day back there, which a night there may be alone.
    expect(over(there('2026-04-06', 20, 5), '2026-09-18')).toBe(true)
    expect(over(there('2026-04-06', 20, 5), '2026-09-19')).toBe(false)
    // Begun on a day the last month does not have, they end with that month.
    const fromTheEnd = [...there('2026-08-31', 13, 5), ...there('2026-11-30', 1, 5)]

    expect(over(fromTheEnd, '2026-11-30')).toBe(false)
    expect(over(fromTheEnd, '2026-12-01')).toBe(true)
    expect(over(there('2026-08-24', 16, 5), '2026-11-23')).toBe(false)
    expect(over(there('2026-08-24', 16, 5), '2026-11-24')).toBe(true)
    // The days after the one asked for count for its week and no further.
    expect(over(there('2026-07-06', 13, 5), '2026-10-01')).toBe(false)
    expect(over([...there('2026-06-01', 18, 5), ...there('2026-11-09', 2, 5)], '2026-10-02')).toBe(
      true,
    )
  })

  it('take off the time at a place whose three months are over, and count what is left', () => {
    const since = there('2026-05-04', 24, 5)
    const split = (until: string, seconds = '00') =>
      away(
        [
          work(['2026-10-12', '07:00'], ['2026-10-12', '11:00']),
          {
            ...work(['2026-10-12', '11:00'], ['2026-10-12', until], { siteId: 's-2' }),
            endedAt: new Date(`2026-10-12T${until}:${seconds}+02:00`),
          },
        ],
        [],
        { awayDayCents: 1_400 },
        since,
      ).map((each) => [each.minutes, each.limited, each.taxFreeCents])

    // Five hours at the new place are not more than eight, nine are.
    expect(split('16:00')).toEqual([[540, true, 0]])
    expect(split('20:00')).toEqual([[780, false, 1_400]])
    expect(split('19:00')).toEqual([[720, true, 0]])
    expect(split('19:00', '20')).toEqual([[720, false, 1_400]])
  })

  it('give each day its own part of a stretch over midnight with a night away in it', () => {
    expect(
      away([work(['2026-10-06', '23:00'], ['2026-10-07', '01:00'])], ['2026-10-06']).map((each) => [
        each.on,
        each.minutes,
      ]),
    ).toEqual([
      ['2026-10-06', 60],
      ['2026-10-07', 60],
    ])
  })

  it('know where somebody was since before the month, and name no allowance abroad', () => {
    const before = there('2026-05-04', 21, 5)
    const nights = (from: string) => {
      const all: string[] = []

      for (let on = day(from); on <= '2026-10-01'; on = addDays(on, 1)) {
        all.push(on)
      }

      return all
    }
    const days = (visits: readonly SiteVisit[], since: string) =>
      away([], nights(since), { awayNightCents: 3_000 }, [...visits]).map((each) => [
        each.on,
        each.limited,
        each.abroad,
        each.taxFreeCents,
      ])

    // The last entry was on Friday the 25th of September, at a place since May, and nobody
    // went home since.
    expect(days(before, '2026-09-25')).toEqual([
      ['2026-10-01', true, false, 0],
      ['2026-10-02', true, false, 0],
    ])
    // Home over the weekend, and away again from the 30th on: as within a month nothing says
    // that it was there again.
    expect(days(before, '2026-09-30')).toEqual([
      ['2026-10-01', false, false, 2_800],
      ['2026-10-02', false, false, 1_400],
    ])
    // An hour abroad on the last day, and the rest of it at home: it goes on at home.
    expect(
      away(
        [
          work(['2026-09-30', '07:00'], ['2026-09-30', '08:00'], { siteId: 's-9' }),
          work(['2026-09-30', '09:00'], ['2026-09-30', '16:00']),
        ],
        ['2026-09-30', '2026-10-01'],
        {},
        [
          { siteId: 's-9', on: day('2026-09-30'), abroad: true },
          { siteId: 's-1', on: day('2026-09-30') },
        ],
      ).map((each) => each.abroad),
    ).toEqual([false, false])
    // The other way round it goes on abroad, over the turn of the month and within it,
    // and a day without an entry before the first place is at that place already.
    const crossed = (on: string) => [
      work([on, '07:00'], [on, '14:00']),
      work([on, '15:00'], [on, '16:00'], { siteId: 's-9' }),
    ]
    const abroadOn = (on: string) => [
      { siteId: 's-9', on: day(on), abroad: true },
      { siteId: 's-1', on: day(on) },
    ]

    expect(
      away(crossed('2026-09-30'), ['2026-09-30', '2026-10-01'], {}, abroadOn('2026-09-30')).map(
        (each) => [each.on, each.abroad],
      ),
    ).toEqual([
      ['2026-10-01', true],
      ['2026-10-02', true],
    ])
    expect(
      away(crossed('2026-10-06'), ['2026-10-05', '2026-10-06'], {}, abroadOn('2026-10-06')).map(
        (each) => [each.on, each.abroad],
      ),
    ).toEqual([
      ['2026-10-05', false],
      ['2026-10-06', true],
      ['2026-10-07', true],
    ])
    // Read out of the visits alone, the place abroad counts, in whatever order they come.
    for (const visits of [abroadOn('2026-09-29'), abroadOn('2026-09-29').toReversed()]) {
      expect(days(visits, '2026-09-29').map(([on, , elsewhere]) => [on, elsewhere])).toEqual([
        ['2026-10-01', true],
        ['2026-10-02', true],
      ])
    }

    // On that day itself an hour of work abroad decides, also where the day ends at home.
    expect(
      away(
        [
          work(['2026-10-06', '06:00'], ['2026-10-06', '07:00'], { siteId: 's-9' }),
          work(['2026-10-06', '08:00'], ['2026-10-06', '16:00']),
        ],
        [],
        {},
        [
          { siteId: 's-9', on: day('2026-10-06'), abroad: true },
          { siteId: 's-1', on: day('2026-10-06') },
        ],
      ).map((each) => [each.on, each.abroad, each.allowanceCents]),
    ).toEqual([['2026-10-06', true, 0]])
    expect(days([{ siteId: 's-9', on: day('2026-09-29'), abroad: true }], '2026-09-29')).toEqual([
      ['2026-10-01', false, true, 0],
      ['2026-10-02', false, true, 0],
    ])
    // Back from a night abroad, with a job at home on that day. Without a night there the
    // day after is one at home.
    expect(
      away(
        [
          work(['2026-10-06', '08:00'], ['2026-10-06', '16:00'], { siteId: 's-9' }),
          work(['2026-10-07', '08:00'], ['2026-10-07', '17:00']),
          work(['2026-10-08', '07:00'], ['2026-10-08', '16:00'], { siteId: 's-9' }),
          work(['2026-10-09', '07:00'], ['2026-10-09', '16:00']),
        ],
        ['2026-10-06'],
        {},
        [
          { siteId: 's-9', on: day('2026-10-06'), abroad: true },
          { siteId: 's-1', on: day('2026-10-07') },
          { siteId: 's-9', on: day('2026-10-08'), abroad: true },
          { siteId: 's-1', on: day('2026-10-09') },
        ],
      ).map((each) => [each.on, each.abroad, each.allowanceCents]),
    ).toEqual([
      ['2026-10-06', true, 0],
      ['2026-10-07', true, 0],
      ['2026-10-08', true, 0],
      ['2026-10-09', false, 1_400],
    ])

    // Of two places on the last day, the one the work ended at.
    const both = (home: number, abroad: number) =>
      days(
        [
          { siteId: 's-9', on: day('2026-09-29'), abroad: true, until: abroad },
          { siteId: 's-1', on: day('2026-09-29'), abroad: false, until: home },
        ],
        '2026-09-29',
      ).map((each) => each[2])

    expect([both(2, 1), both(1, 2)]).toEqual([
      [false, false],
      [true, true],
    ])
  })

  it('know the place of a night shift, and of a day without an entry between two nights', () => {
    const since = there('2026-05-04', 24, 5)

    // From Monday evening to Tuesday noon: the shift is Tuesday's, and so is its place.
    expect(
      away([work(['2026-10-12', '20:00'], ['2026-10-13', '11:00'])], [], {}, since).map((each) => [
        each.on,
        each.limited,
      ]),
    ).toEqual([['2026-10-13', true]])
    expect(
      away(
        [work(['2026-10-12', '07:00'], ['2026-10-12', '17:00'])],
        ['2026-10-12', '2026-10-13'],
        {},
        since,
      ).map((each) => [each.on, each.stay, each.limited]),
    ).toEqual([
      ['2026-10-12', 'edge', true],
      ['2026-10-13', 'whole', true],
      ['2026-10-14', 'edge', true],
    ])
  })
})

describe('the days without a job', () => {
  const october = { from: day('2026-10-01'), to: day('2026-10-31') }
  const away = (
    entries: readonly WageEntry[],
    businessIsFirstWorkplace = false,
    visits: readonly SiteVisit[] = [],
    nights: readonly string[] = [],
  ) =>
    awayDaysOf(
      entries,
      new Set(nights.map(day)),
      visits,
      october,
      () => ({ ...none, awayDayCents: 2_500, awayNightCents: 4_000 }),
      shippedRules,
      businessIsFirstWorkplace,
    )
  const inside = (
    from: readonly [string, string],
    to: readonly [string, string],
    kind: WageEntry['kind'] = 'work',
  ) => work(from, to, { jobId: null, siteId: null, kind })
  // At the business from Monday to Wednesday, every week from a Monday on.
  const atBusiness = (from: string, weeks: number): SiteVisit[] =>
    Array.from({ length: weeks * 3 }, (_, index) => ({
      siteId: businessPlace,
      on: addDays(day(from), Math.floor(index / 3) * 7 + (index % 3)),
    }))

  it('are away for whoever has no first place of work, with the allowance alone', () => {
    const workshop = [
      inside(['2026-10-06', '07:00'], ['2026-10-06', '12:00']),
      inside(['2026-10-06', '12:00'], ['2026-10-06', '12:30'], 'break'),
      inside(['2026-10-06', '12:30'], ['2026-10-06', '15:30']),
    ]

    // Number 2 of the letter of 25 November 2020: away wherever they work. The business
    // pays for work on a job.
    expect(away(workshop)).toEqual([
      {
        on: '2026-10-06',
        minutes: 510,
        stay: 'none',
        allowanceCents: 1_400,
        limited: false,
        abroad: false,
        withoutJob: true,
        paidCents: 0,
        taxFreeCents: 0,
      },
    ])
    expect(away(workshop, true)).toEqual([])
    // Eight hours are not more than eight.
    expect(away([inside(['2026-10-06', '07:00'], ['2026-10-06', '15:00'])])).toEqual([])
  })

  it('are away for everybody on a journey, and for nobody with a break alone', () => {
    const journey = [inside(['2026-10-06', '06:00'], ['2026-10-06', '14:30'], 'travel')]
    const pause = [inside(['2026-10-06', '06:00'], ['2026-10-06', '14:30'], 'break')]

    for (const first of [true, false]) {
      expect(away(journey, first)).toMatchObject([
        { minutes: 510, allowanceCents: 1_400, withoutJob: true, paidCents: 0 },
      ])
      expect(away(pause, first)).toEqual([])
    }
  })

  it('bring nothing the business owes where the job alone is not more than eight hours', () => {
    const split = (until: string) => [
      work(['2026-10-06', '06:00'], ['2026-10-06', until]),
      // More than two hours later: a stretch of its own.
      inside(['2026-10-06', '17:00'], ['2026-10-06', '22:00']),
    ]

    expect(away(split('10:00'))).toMatchObject([
      { minutes: 540, allowanceCents: 1_400, withoutJob: true, paidCents: 0, taxFreeCents: 0 },
    ])
    // The job alone has more, and what the business pays stays free up to the allowance.
    expect(away(split('14:30'))).toMatchObject([
      { minutes: 810, withoutJob: false, paidCents: 2_500, taxFreeCents: 1_400 },
    ])
  })

  it('have the three months of the business for whoever is away there', () => {
    const since = atBusiness('2026-07-06', 14)
    const workshop = ['2026-10-05', '2026-10-06'].map((on) => inside([on, '07:00'], [on, '16:00']))

    // There since the 6th of July: over from the 6th of October on, and then nothing is left
    // to say of a day without a job.
    expect(away(workshop, false, since)).toMatchObject([{ on: '2026-10-05', limited: false }])

    // On a day with a job the time at the business is taken off: seven hours are left of nine.
    const mixed = ['2026-10-05', '2026-10-06'].flatMap((on) => [
      inside([on, '07:00'], [on, '09:00']),
      work([on, '09:00'], [on, '16:00']),
    ])

    expect(away(mixed, false, since)).toMatchObject([
      { on: '2026-10-05', limited: false, paidCents: 2_500, taxFreeCents: 1_400 },
      { on: '2026-10-06', limited: true, paidCents: 2_500, allowanceCents: 0, taxFreeCents: 0 },
    ])
    // A journey is not at the business: nothing is taken off for it.
    expect(
      away(
        [
          inside(['2026-10-06', '07:00'], ['2026-10-06', '09:00'], 'travel'),
          work(['2026-10-06', '09:00'], ['2026-10-06', '16:00']),
        ],
        false,
        since,
      ),
    ).toMatchObject([{ limited: false, taxFreeCents: 1_400 }])
    // Two days a week there begin none.
    expect(
      away(
        mixed,
        false,
        since.filter((_, index) => index % 3 !== 2),
      ),
    ).toMatchObject([{ limited: false }, { limited: false }])
  })

  it('leave a day to its own hours where only those have a job in them', () => {
    // The 6th has nine hours at the business, and nine of a job that goes on over midnight and
    // has its greater part on the 7th. Left to the 7th, they bring nothing more there, and what
    // the business pays for the 6th would be lost.
    expect(
      away([
        inside(['2026-10-05', '22:00'], ['2026-10-06', '09:00']),
        work(['2026-10-06', '15:00'], ['2026-10-07', '10:00']),
      ]),
    ).toMatchObject([
      { on: '2026-10-06', withoutJob: false, paidCents: 2_500 },
      { on: '2026-10-07', withoutJob: false, paidCents: 2_500 },
    ])
  })

  it('place somebody at the business, and not where they were abroad before', () => {
    const basel = { siteId: 's-9', abroad: true }
    const visits: SiteVisit[] = [
      { ...basel, on: day('2026-10-05'), until: 1 },
      { siteId: businessPlace, on: day('2026-10-06'), until: 2 },
    ]
    const days = away(
      [
        work(['2026-10-05', '07:00'], ['2026-10-05', '17:00'], { siteId: 's-9' }),
        inside(['2026-10-06', '07:00'], ['2026-10-06', '17:00']),
      ],
      false,
      visits,
      ['2026-10-06', '2026-10-07'],
    )

    // Two nights after a day at the business: the day between them is at home, not in Basel.
    expect(days.map((each) => [each.on, each.abroad, each.allowanceCents])).toEqual([
      ['2026-10-05', true, 0],
      ['2026-10-06', false, 1_400],
      ['2026-10-07', false, 2_800],
      ['2026-10-08', false, 1_400],
    ])
  })

  it('leave somebody where the sites say, whatever the business is to them', () => {
    // Basel until noon and the business after it, both before the entries that are given.
    const visits: SiteVisit[] = [
      { siteId: 's-9', abroad: true, on: day('2026-10-05'), until: 1 },
      { siteId: businessPlace, on: day('2026-10-05'), until: 2 },
    ]
    const nights = ['2026-10-05', '2026-10-06']
    const second = (first: boolean) =>
      away([], first, visits, nights).find((each) => each.on === '2026-10-06')

    expect(second(true)).toMatchObject({ abroad: true, allowanceCents: 0 })
    expect(second(false)).toMatchObject({ abroad: true, allowanceCents: 0 })

    // Nothing but the business there: over its three months for whoever is away there, and
    // no place at all for whoever has it as the first place of work.
    const between = (first: boolean) =>
      away([], first, atBusiness('2026-07-06', 14), nights).find((each) => each.on === '2026-10-06')

    expect(between(true)).toMatchObject({ limited: false, allowanceCents: 2_800 })
    expect(between(false)).toMatchObject({ limited: true, allowanceCents: 0 })
  })

  it('leave somebody on a journey where the site is, with work without a job beside it', () => {
    const basel = { siteId: 's-9' }
    const nights = ['2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18']
    const visits: SiteVisit[] = ['2026-10-16', '2026-10-19'].map((on) => ({
      ...basel,
      abroad: true,
      on: day(on),
    }))
    const report = inside(['2026-10-16', '17:30'], ['2026-10-16', '18:00'])
    const loading = inside(['2026-10-19', '06:00'], ['2026-10-19', '06:30'])
    const friday = work(['2026-10-16', '07:00'], ['2026-10-16', '17:00'], basel)
    const monday = work(['2026-10-19', '07:00'], ['2026-10-19', '17:00'], basel)

    // The weekend is in Basel, also after a report in the evening.
    expect(
      away([friday, report, monday], false, visits, nights).map((each) => [
        each.on,
        each.abroad,
        each.allowanceCents,
      ]),
    ).toEqual(nights.concat('2026-10-19').map((on) => [on, true, 0]))
    // Also where nothing says where they go next.
    expect(
      away([friday, report], false, visits.slice(0, 1), nights).map((each) => each.abroad),
    ).toEqual([true, true, true, true, true])
    // On the way there on Sunday, with loading before the site on Monday.
    expect(
      away([loading, monday], false, visits, ['2026-10-18']).map((each) => [each.on, each.abroad]),
    ).toEqual([
      ['2026-10-18', true],
      ['2026-10-19', true],
    ])
    // And on Saturday, with the business alone on Sunday.
    expect(
      away([inside(['2026-10-18', '10:00'], ['2026-10-18', '11:00']), monday], false, visits, [
        '2026-10-17',
        '2026-10-18',
      ]).map((each) => each.abroad),
    ).toEqual([true, true, true])
  })

  it('keep the allowance of the day somebody leaves or comes back, however long at the business', () => {
    const since = atBusiness('2026-07-06', 15)
    const nights = ['2026-10-13']
    const days = away(
      [
        inside(['2026-10-13', '07:00'], ['2026-10-13', '12:00']),
        work(['2026-10-13', '14:00'], ['2026-10-13', '16:00']),
        // Back again, and nothing but unloading on that day.
        inside(['2026-10-14', '08:00'], ['2026-10-14', '15:00']),
      ],
      false,
      since,
      nights,
    )

    expect(days.map((each) => [each.on, each.limited, each.taxFreeCents])).toEqual([
      ['2026-10-13', false, 1_400],
      ['2026-10-14', false, 1_400],
    ])
    // Who stays the night beside the business and works nowhere else is there.
    expect(
      away([inside(['2026-10-13', '07:00'], ['2026-10-13', '15:00'])], false, since, nights).map(
        (each) => each.limited,
      ),
    ).toEqual([true, true])
  })

  it('place a day at the site a shift from the day before ended at, and not at the business', () => {
    const visits: SiteVisit[] = atBusiness('2026-07-06', 15).map(({ on }) => ({
      siteId: 's-1',
      on,
    }))
    const days = away(
      [
        // Counts for the 13th, and is at s-1 on the 14th all the same: over its three months.
        work(['2026-10-13', '18:00'], ['2026-10-14', '02:00'], { siteId: 's-1' }),
        inside(['2026-10-14', '08:00'], ['2026-10-14', '12:00']),
      ],
      false,
      visits,
      ['2026-10-14'],
    )

    expect(days.find(({ on }) => on === '2026-10-14')).toMatchObject({
      limited: true,
      taxFreeCents: 0,
    })
  })

  it('leave what the business pays free of tax before a day that brings nothing of it', () => {
    // At s-1 since July, three days a week. In the night somebody is at s-2, and the day after
    // in the workshop or on a journey: one of the two days gets the allowance, not both.
    const visits: SiteVisit[] = atBusiness('2026-07-06', 15).map(({ on }) => ({
      siteId: 's-1',
      on,
    }))

    for (const kind of ['work', 'travel'] as const) {
      expect(
        away(
          [
            work(['2026-10-13', '11:00'], ['2026-10-13', '14:00'], { siteId: 's-1' }),
            work(['2026-10-13', '17:00'], ['2026-10-14', '02:00'], { siteId: 's-2' }),
            inside(['2026-10-14', '08:00'], ['2026-10-14', '15:00'], kind),
          ],
          false,
          visits,
        ),
      ).toMatchObject([{ on: '2026-10-13', paidCents: 2_500, taxFreeCents: 1_400 }])
    }
  })

  it('take a break at the business off with the work there, once its three months are over', () => {
    const entries = (last: string) => [
      inside(['2026-10-06', '07:00'], ['2026-10-06', '09:00']),
      inside(['2026-10-06', '09:00'], ['2026-10-06', '09:30'], 'break'),
      inside(['2026-10-06', '09:30'], ['2026-10-06', '10:00']),
      work(['2026-10-06', '10:00'], ['2026-10-06', last]),
    ]
    const since = atBusiness('2026-07-06', 14)

    // Eight hours with a job are not more than eight, as for whoever has it as the first one.
    expect(away(entries('18:00'), false, since)).toMatchObject([{ limited: true, taxFreeCents: 0 }])
    expect(away(entries('18:01'), false, since)).toMatchObject([
      { limited: false, taxFreeCents: 1_400 },
    ])
  })
})

describe('a great many nights away', () => {
  // Half a second, and seven times that on a busy machine. Looking through a copy of them
  // for each, which the count of the questions above does not see, takes over twenty.
  it('takes time by their number, not by its square', () => {
    const nights = Array.from({ length: 40_000 }, (_, index) => addDays(day('2027-01-01'), index))
    const to = nights.at(-1) ?? day('2027-01-01')
    const visits = [{ siteId: 's-1', on: day('2027-01-01'), abroad: true }]
    const counted = awayDaysOf(
      [],
      new Set(nights),
      visits,
      { from: addDays(to, -20), to },
      () => usual,
      shippedRules,
      true,
    )

    expect(counted.length).toBe(21)
    expect(counted.every((each) => each.abroad)).toBe(true)
  }, 10_000)
})

describe('the days at the business', () => {
  const inside = { jobId: null, siteId: null }

  it('are those with time of work left there once every moment counts once', () => {
    expect(
      businessVisitsOf([
        // All of it beneath a job, which of two as long counts by its id, and then an hour of it left.
        work(['2026-10-05', '07:00'], ['2026-10-05', '17:00'], { ...inside, id: 'a' }),
        work(['2026-10-05', '07:00'], ['2026-10-05', '17:00'], { id: 'b' }),
        work(['2026-10-06', '07:00'], ['2026-10-06', '17:00'], inside),
        work(['2026-10-06', '08:00'], ['2026-10-06', '17:00']),
        // A break takes nothing away, and a journey is not there.
        work(['2026-10-07', '07:00'], ['2026-10-07', '17:00'], inside),
        work(['2026-10-07', '07:00'], ['2026-10-07', '17:00'], { ...inside, kind: 'break' }),
        work(['2026-10-08', '07:00'], ['2026-10-08', '09:00'], { ...inside, kind: 'travel' }),
      ]),
    ).toEqual([
      {
        siteId: businessPlace,
        on: '2026-10-06',
        until: at('2026-10-06', '08:00').getTime() / 1000,
      },
      {
        siteId: businessPlace,
        on: '2026-10-07',
        until: at('2026-10-07', '17:00').getTime() / 1000,
      },
    ])
  })

  it('ask each day of a shift past midnight for itself', () => {
    const shift = work(['2026-10-05', '22:00'], ['2026-10-06', '06:00'], inside)

    expect(businessVisitsOf([shift]).map((visit) => visit.on)).toEqual(['2026-10-05', '2026-10-06'])
    // A job has all of the second day.
    expect(
      businessVisitsOf([shift, work(['2026-10-06', '00:00'], ['2026-10-06', '06:00'])]).map(
        (visit) => visit.on,
      ),
    ).toEqual(['2026-10-05'])
  })
})

describe('a month with a great many entries', () => {
  // Nothing limits how many somebody records, and the server answers nobody while it counts.
  const from = at('2026-10-05', '06:00').getTime()
  const one = work(['2026-10-05', '06:00'], ['2026-10-05', '06:00'])
  const many = Array.from({ length: 150_000 }, (_, index) => ({
    ...one,
    id: `m-${String(index)}`,
    kind: index % 2 === 0 ? ('work' as const) : ('break' as const),
    // Within one day: one begins every 400 ms, each of a minute, so that none counts as nothing.
    startedAt: new Date(from + index * 400),
    endedAt: new Date(from + index * 400 + 60_000),
    ...(index % 16 < 14 ? {} : { jobId: null, siteId: null }),
  }))

  // About a second, and seven times that on a machine busy with other tests. Once for each
  // other entry takes 25 seconds at least, so that the limit tells the two apart on either.
  it('takes time by their number, not by its square', () => {
    const days = { from: day('2026-10-01'), to: day('2026-10-31') }

    // Of every sixteen entries two are at the business, and so overlapping that they fill the day.
    expect(awayDaysOf(many, new Set(), [], days, () => usual, shippedRules, true)).toEqual([])
    // From eight to the end of the last one that works, each minute once.
    expect(paid(many, usual, days)).toEqual([['night', 2_500, 2_500, 161]])
  }, 20_000)
})
