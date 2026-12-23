import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import {
  addedLines,
  correctionOf,
  daysWithoutAgreedHours,
  monthAfter,
  paidWorkMinutes,
  payoutProblem,
  type PayrollLine,
  payrollLinesOf,
  standingLines,
} from './payroll.js'
import {
  kindsWithNumber,
  payrollFiles,
  payrollGaps,
  payrollNotes,
  type PayrollPerson,
  type PayrollSettings,
  payrollSettingsProblem,
} from './payroll-files.js'

/** The payroll of a month (#348): the lines of a person, what is told later, and the files. */

const day = (on: string) => on as IsoDate
const week = {
  validFrom: day('2026-01-01'),
  deletedAt: null,
  mondayMinutes: 480,
  tuesdayMinutes: 480,
  wednesdayMinutes: 480,
  thursdayMinutes: 480,
  fridayMinutes: 360,
  saturdayMinutes: 0,
  sundayMinutes: 0,
}
const away = (
  kind: 'vacation' | 'sickness' | 'education_leave',
  firstDay: string,
  lastDay: string,
  change: { startsAtNoon?: boolean; endsAtNoon?: boolean; state?: 'requested' } = {},
) => ({
  kind,
  state: change.state ?? ('approved' as const),
  firstDay: day(firstDay),
  lastDay: day(lastDay),
  startsAtNoon: change.startsAtNoon ?? false,
  endsAtNoon: change.endsAtNoon ?? false,
})
// October 2026: the 3rd is a Saturday, the 5th a Monday.
const october = {
  days: { from: day('2026-10-01'), to: day('2026-10-31') },
  salaried: false,
  times: [week],
  away: [],
  isHoliday: () => false,
  workMinutes: 10_000,
  payoutMinutes: 0,
  supplements: [],
  daysAway: [],
}
const short = (lines: readonly PayrollLine[]) =>
  lines.map((each) => [each.kind, each.on, each.minutes, each.halfDays, each.cents])

describe('the payroll lines of a month', () => {
  it('pay the agreed hours, and what is beyond them only where it is paid out', () => {
    expect(short(payrollLinesOf(october))).toEqual([['work', null, 10_000, 0, 0]])
    expect(short(payrollLinesOf({ ...october, payoutMinutes: 300 }))).toEqual([
      ['work', null, 10_000, 0, 0],
      ['overtime', null, 300, 0, 0],
    ])
  })

  it('are the agreed hours of the account, and what was recorded on the days outside of it', () => {
    const on = (target: number, worked: number) => ({
      on: day('2026-10-15'),
      targetMinutes: target,
      workedMinutes: worked,
      counted: true,
    })

    expect(paidWorkMinutes([on(480, 600), on(480, 300)], 900)).toBe(960)
    expect(paidWorkMinutes([on(0, 0), on(480, 480)], 900)).toBe(900)
    expect(paidWorkMinutes([], 10_500)).toBe(10_500)
  })

  it('tell a salary neither its hours nor its holidays, but its days off and its overtime', () => {
    expect(
      short(
        payrollLinesOf({
          ...october,
          salaried: true,
          payoutMinutes: 120,
          isHoliday: (on) => on === '2026-10-06',
          away: [away('vacation', '2026-10-05', '2026-10-06')],
        }),
      ),
    ).toEqual([
      ['overtime', null, 120, 0, 0],
      ['vacation', '2026-10-05', 480, 2, 0],
    ])
  })

  it('pay a holiday as one, also to who is sick, who still is that day, and nothing on a day nobody works', () => {
    expect(
      short(
        payrollLinesOf({
          ...october,
          workMinutes: 0,
          isHoliday: (on) => on === '2026-10-03' || on === '2026-10-06',
          away: [away('sickness', '2026-10-06', '2026-10-06')],
        }),
      ),
    ).toEqual([
      ['public_holiday', '2026-10-06', 480, 2, 0],
      ['sickness', '2026-10-06', 0, 0, 0],
    ])
  })

  it('leave a holiday one where only half of it is sick, whatever is paid', () => {
    const lines = (salaried: boolean, ...own: Parameters<typeof payrollLinesOf>[0]['away']) =>
      short(
        payrollLinesOf({
          ...october,
          salaried,
          workMinutes: 0,
          isHoliday: (on) => on === '2026-10-06',
          away: own,
        }),
      )
    const from = { ...away('sickness', '2026-10-06', '2026-10-07'), startsAtNoon: true }
    const until = { ...away('sickness', '2026-10-06', '2026-10-06'), endsAtNoon: true }

    expect(lines(false, from)).toEqual([
      ['public_holiday', '2026-10-06', 480, 2, 0],
      ['sickness', '2026-10-07', 480, 2, 0],
    ])
    expect(lines(true, from)).toEqual([['sickness', '2026-10-07', 480, 2, 0]])
    // One until noon and one from then on are a whole day of it.
    expect(lines(true, until, from).slice(0, 2)).toEqual([
      ['public_holiday', '2026-10-06', 480, 2, 0],
      ['sickness', '2026-10-06', 0, 0, 0],
    ])
  })

  it('leave no gap in a sickness on a salary, and tell a holiday only within one', () => {
    const lines = (kind: 'sickness' | 'vacation') =>
      short(
        payrollLinesOf({
          ...october,
          salaried: true,
          isHoliday: (on) => on === '2026-10-06',
          away: [away(kind, '2026-10-05', '2026-10-07')],
        }),
      )

    expect(lines('sickness')).toEqual([
      ['sickness', '2026-10-05', 480, 2, 0],
      // With its hours, as each day of a sickness somebody would have worked on.
      ['public_holiday', '2026-10-06', 480, 2, 0],
      ['sickness', '2026-10-06', 0, 0, 0],
      ['sickness', '2026-10-07', 480, 2, 0],
    ])
    expect(lines('vacation')).toEqual([
      ['vacation', '2026-10-05', 480, 2, 0],
      ['vacation', '2026-10-07', 480, 2, 0],
    ])
  })

  it('tell the days off without agreed hours, none of them worth any, and name them', () => {
    // Agreed from Monday the 19th on, the 2nd and the 23rd are holidays.
    const times = [{ ...week, validFrom: day('2026-10-19') }]
    const month = {
      ...october,
      times,
      isHoliday: (on: string) =>
        ['2026-10-02', '2026-10-09', '2026-10-17', '2026-10-23'].includes(on),
      away: [
        away('vacation', '2026-10-08', '2026-10-12'),
        away('sickness', '2026-10-16', '2026-10-19'),
      ],
    }
    const lines = payrollLinesOf(month)

    expect(short(lines)).toEqual([
      ['work', null, 10_000, 0, 0],
      ['public_holiday', '2026-10-02', 0, 2, 0],
      ['vacation', '2026-10-08', 0, 2, 0],
      ['public_holiday', '2026-10-09', 0, 2, 0],
      // Not on Sunday the 11th, which is no day of leave for anybody.
      ['vacation', '2026-10-10', 0, 2, 0],
      ['vacation', '2026-10-12', 0, 2, 0],
      ['sickness', '2026-10-16', 0, 2, 0],
      ['public_holiday', '2026-10-17', 0, 2, 0],
      ['sickness', '2026-10-17', 0, 0, 0],
      ['sickness', '2026-10-18', 0, 0, 0],
      ['sickness', '2026-10-19', 480, 2, 0],
      ['public_holiday', '2026-10-23', 360, 2, 0],
    ])
    expect(daysWithoutAgreedHours(times, lines)).toEqual([
      '2026-10-02',
      '2026-10-08',
      '2026-10-09',
      '2026-10-10',
      '2026-10-12',
      '2026-10-16',
      '2026-10-17',
      '2026-10-18',
    ])
    // A file alone has no holiday to pay, a salary none to tell but in a sickness.
    const holidays = (change: object) =>
      payrollLinesOf({ ...month, ...change }).flatMap((each) =>
        each.kind === 'public_holiday' && each.minutes === 0 ? [each.on] : [],
      )

    expect(holidays({ workMinutes: 0 })).toEqual(['2026-10-09', '2026-10-17'])
    expect(holidays({ salaried: true })).toEqual(['2026-10-17'])
    // A day nobody works in agreed hours is no such day.
    expect(
      daysWithoutAgreedHours(
        [week],
        payrollLinesOf({ ...october, away: [away('sickness', '2026-10-17', '2026-10-18')] }),
      ),
    ).toEqual([])

    // Of a month before: a day whose agreed hours are gone since, but none that is as
    // it was told, and none that is taken back.
    const later = (now: readonly PayrollLine[], told: readonly PayrollLine[]) =>
      daysWithoutAgreedHours(times, [], [{ now, lines: correctionOf(now, told) }])
    const once = payrollLinesOf({
      ...month,
      times: [{ ...week, validFrom: day('2026-10-12') }],
    })

    expect(later(lines, once)).toEqual(['2026-10-12', '2026-10-16', '2026-10-17'])
    expect(later(lines, lines)).toEqual([])
    expect(later([], lines)).toEqual([])
  })

  it('tell half a day off without agreed hours as one, and that a whole one became half', () => {
    const leave = (startsAtNoon: boolean) =>
      payrollLinesOf({
        ...october,
        workMinutes: 0,
        times: [],
        away: [away('vacation', '2026-10-12', '2026-10-12', { startsAtNoon })],
      })
    const half = of('vacation', { on: day('2026-10-12'), halfDays: 1 })

    expect(leave(false)).toEqual([{ ...half, halfDays: 2 }])
    expect(leave(true)).toEqual([half])

    const changed = correctionOf(leave(true), leave(false))

    expect(changed).toEqual([{ ...half, halfDays: -1, count: 0 }])

    const texts = (program: PayrollSettings['program']) =>
      payrollFiles({ ...settings, program }, '2026-11', [
        {
          ...anna,
          lines: [of('vacation', { on: day('2026-11-05'), halfDays: 2 })],
          corrections: [{ month: '2026-10', salaried: false, lines: changed, now: leave(true) }],
        },
      ])
        .map((each) => each.text)
        .join('')

    // The days, and no hours: none would say that the day is worth nothing.
    expect(texts('lodas')).toContain('1;01.11.2026;1001;;71;1,0;')
    expect(texts('lodas')).toContain('2;01.11.2026;01.10.2026;1001;;71;-0,5;')
    expect(texts('lodas')).not.toContain(';1;0,00;')
    expect(texts('lohn_und_gehalt')).toContain('1001;5;U;;;1,00;;;;;;')
    expect(texts('lohn_und_gehalt')).toContain('1001;12;U;;;0,50;;;;;;')
    expect(texts('csv')).toMatch(/;Urlaub;05\.11\.2026;;1,0;/)
    expect(texts('csv')).toMatch(/;Nachtrag;[^;]*;Urlaub;12\.10\.2026;;-0,5;/)
  })

  it('give a sickness its half before leave, and its days without work as well', () => {
    expect(
      short(
        payrollLinesOf({
          ...october,
          workMinutes: 0,
          away: [
            away('vacation', '2026-10-08', '2026-10-12'),
            away('sickness', '2026-10-09', '2026-10-11', { startsAtNoon: true }),
            away('education_leave', '2026-10-14', '2026-10-14', { state: 'requested' }),
          ],
        }),
      ),
    ).toEqual([
      ['vacation', '2026-10-08', 480, 2, 0],
      ['sickness', '2026-10-09', 180, 1, 0],
      ['vacation', '2026-10-09', 180, 1, 0],
      ['sickness', '2026-10-10', 0, 0, 0],
      ['sickness', '2026-10-11', 0, 0, 0],
      ['vacation', '2026-10-12', 480, 2, 0],
    ])
  })

  it('give the two halves of an uneven day no minute more than it has', () => {
    const monday = {
      ...october,
      times: [{ ...week, mondayMinutes: 465 }],
      workMinutes: 0,
      away: [
        away('sickness', '2026-10-12', '2026-10-12', { endsAtNoon: true }),
        away('vacation', '2026-10-12', '2026-10-12', { startsAtNoon: true }),
      ],
    }

    expect(short(payrollLinesOf(monday))).toEqual([
      ['sickness', '2026-10-12', 233, 1, 0],
      ['vacation', '2026-10-12', 232, 1, 0],
    ])
  })

  it('keep two rates of a supplement apart, two shares free of tax too, and the taxed part of the allowance', () => {
    const daysAway = [
      { on: day('2026-10-05'), paidCents: 2_000, taxFreeCents: 1_400 },
      { on: day('2026-10-06'), paidCents: 1_000, taxFreeCents: 1_000 },
    ] as never

    expect(
      payrollLinesOf({
        ...october,
        workMinutes: 0,
        supplements: [
          { kind: 'night', basisPoints: 2_500, taxFreeBasisPoints: 2_500, minutes: 60 },
          { kind: 'night', basisPoints: 2_500, taxFreeBasisPoints: 0, minutes: 30 },
          { kind: 'night', basisPoints: 3_000, taxFreeBasisPoints: 2_500, minutes: 10 },
        ],
        daysAway,
      }).map((each) => [
        each.kind,
        each.basisPoints,
        each.taxFreeBasisPoints,
        each.minutes,
        each.cents,
      ]),
    ).toEqual([
      ['night', 2_500, 2_500, 60, 0],
      ['night', 2_500, 0, 30, 0],
      ['night', 3_000, 2_500, 10, 0],
      ['allowance_free', null, null, 0, 2_400],
      ['allowance_taxed', null, null, 0, 600],
    ])
  })
})

const of = (kind: PayrollLine['kind'], change: Partial<PayrollLine> = {}): PayrollLine => ({
  kind,
  on: null,
  basisPoints: null,
  taxFreeBasisPoints: null,
  minutes: 0,
  halfDays: 0,
  cents: 0,
  count: 1,
  ...change,
})

describe('what is told later for a month before', () => {
  it('is the difference, line by line, and nothing where nothing changed', () => {
    const sick = of('sickness', { on: day('2026-10-09'), minutes: 360, halfDays: 2 })
    const delivered = [of('work', { minutes: 10_000 }), sick]
    const now = [of('work', { minutes: 9_700 })]

    expect(correctionOf(delivered, delivered)).toEqual([])
    expect(correctionOf(now, delivered)).toEqual([
      of('work', { minutes: -300, count: 0 }),
      { ...sick, minutes: -360, halfDays: -2, count: -1 },
    ])
    // Told once, it is not told again.
    expect(correctionOf(now, [...delivered, ...correctionOf(now, delivered)])).toEqual([])
    expect(
      addedLines([of('night', { basisPoints: 2_500 }), of('night', { basisPoints: 3_000 })]),
    ).toHaveLength(2)
    // The same minutes with another share free of tax are another line.
    const [free, taxed] = [2_500, 0].map((taxFreeBasisPoints) =>
      of('night', { basisPoints: 2_500, taxFreeBasisPoints, minutes: 60 }),
    ) as [PayrollLine, PayrollLine]
    const moved = correctionOf([taxed], [free])

    expect(moved).toHaveLength(2)
    expect(moved).toEqual(expect.arrayContaining([{ ...free, minutes: -60, count: -1 }, taxed]))
    expect(standingLines([free, ...moved])).toEqual([taxed])
    // A Sunday of a sickness has no hours, and comes and goes all the same.
    const sunday = of('sickness', { on: day('2026-10-11') })

    expect(correctionOf([sunday], [])).toEqual([sunday])
    expect(correctionOf([], [sunday])).toEqual([{ ...sunday, count: -1 }])
    expect(standingLines([sunday, sick, ...correctionOf([sunday], [sunday, sick])])).toEqual([
      sunday,
    ])
  })
})

describe('overtime paid out', () => {
  it('is no more than stands on the account at the end of the month', () => {
    expect(payoutProblem(300, 300)).toBeNull()
    expect(payoutProblem(0, -60)).toBeNull()
    expect(payoutProblem(301, 300)).toContain('So viele Überstunden')
    expect(payoutProblem(1, -60)).toContain('So viele Überstunden')
    expect(payoutProblem(1.5, 300)).toContain('Stunden und Minuten')
  })

  it('is no more than one line of DATEV holds', () => {
    expect(payoutProblem(744 * 60, 1_000 * 60)).toBeNull()
    expect(payoutProblem(744 * 60 + 1, 1_000 * 60)).toContain('höchstens 744 Stunden')
  })

  it('knows the month after, over the turn of a year', () => {
    expect([monthAfter('2026-11'), monthAfter('2026-12'), monthAfter('2028-02')]).toEqual([
      '2026-12',
      '2027-01',
      '2028-03',
    ])
  })
})

const settings: PayrollSettings = {
  program: 'lodas',
  adviserNumber: 28_547,
  clientNumber: 90_909,
  wageTypes: {
    work: 440,
    overtime: 441,
    vacation: 450,
    sickness: 451,
    night: 442,
    allowance_free: 460,
  },
}
const anna: PayrollPerson = {
  name: 'Anna Weber',
  personnelNumber: 1_001,
  salaried: false,
  lines: [
    of('work', { minutes: 9_610 }),
    of('vacation', { on: day('2026-11-05'), minutes: 480, halfDays: 2 }),
    of('vacation', { on: day('2026-11-06'), minutes: 180, halfDays: 1 }),
    of('sickness', { on: day('2026-11-07') }),
    of('night', { basisPoints: 2_500, minutes: 210 }),
    of('allowance_free', { cents: 5_600 }),
  ],
  corrections: [
    {
      month: '2026-10',
      salaried: false,
      lines: [
        of('work', { minutes: -480 }),
        of('sickness', { on: day('2026-10-09'), minutes: 480, halfDays: 2 }),
      ],
      now: [
        of('work', { minutes: 9_120 }),
        of('vacation', { on: day('2026-10-02'), minutes: 480, halfDays: 2 }),
        of('sickness', { on: day('2026-10-09'), minutes: 480, halfDays: 2 }),
      ],
    },
  ],
}

describe('the file for LODAS', () => {
  it('has a sum for each kind of pay, days without one, and the month before recalculated', () => {
    const [file] = payrollFiles(settings, '2026-11', [anna])

    expect(file?.name).toBe('LODAS_90909_2026-11.txt')
    expect(file?.encoding).toBe('windows-1252')
    expect(file?.text.split('\r\n')).toEqual([
      '[Allgemein]',
      'Ziel=LODAS',
      'Version_SST=1.0',
      'BeraterNr=28547',
      'MandantenNr=90909',
      'Feldtrennzeichen=;',
      'Zahlenkomma=,',
      'Datumsformat=TT.MM.JJJJ',
      '',
      '[Satzbeschreibung]',
      '1;u_lod_bwd_buchung_standard;abrechnung_zeitraum#bwd;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;',
      '2;u_lod_bwd_buchung_nachber;abrechnung_zeitraum#bwd;nb_datum_mm#bwd;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;',
      '',
      '[Bewegungsdaten]',
      '1;01.11.2026;1001;440;1;160,17;',
      '1;01.11.2026;1001;450;1;11,00;',
      '1;01.11.2026;1001;;71;1,5;',
      '1;01.11.2026;1001;442;1;3,50;',
      '1;01.11.2026;1001;460;2;56,00;',
      '2;01.11.2026;01.10.2026;1001;440;1;-8,00;',
      '2;01.11.2026;01.10.2026;1001;451;1;8,00;',
      '2;01.11.2026;01.10.2026;1001;;72;1,0;',
      '',
      '[Hinweisdaten]',
      'Bewegungsdaten 2026-11 aus OpenGewerk',
      '',
    ])
  })

  it('tells an amount under a number of net pay with the key of its own', () => {
    // DATEV books the allowance for meals free of tax as net pay 9979 with key 3, also
    // for a month before. A number below 9000 is a kind of pay, whose key is 2.
    const away = {
      ...anna,
      lines: [
        of('work', { minutes: 60 }),
        of('allowance_free', { cents: 5_600 }),
        of('allowance_taxed', { cents: 600 }),
      ],
      corrections: [
        {
          month: '2026-10',
          salaried: false,
          lines: [of('allowance_free', { cents: -1_400 })],
          now: [],
        },
      ],
    }
    const told = (free: number, taxed: number) =>
      payrollFiles(
        {
          ...settings,
          wageTypes: { ...settings.wageTypes, allowance_free: free, allowance_taxed: taxed },
        },
        '2026-11',
        [away],
      )
        .flatMap((each) => each.text.split('\r\n'))
        .filter((each) => /^[12];01/.test(each))

    expect(told(9_979, 8_999)).toEqual([
      '1;01.11.2026;1001;440;1;1,00;',
      '1;01.11.2026;1001;9979;3;56,00;',
      '1;01.11.2026;1001;8999;2;6,00;',
      '2;01.11.2026;01.10.2026;1001;9979;3;-14,00;',
    ])
    // The first of the numbers a business gives itself.
    expect(told(460, 9_000).slice(1)).toEqual([
      '1;01.11.2026;1001;460;2;56,00;',
      '1;01.11.2026;1001;9000;3;6,00;',
      '2;01.11.2026;01.10.2026;1001;460;2;-14,00;',
    ])
  })

  it('takes no hours under a number of net pay, which is an amount', () => {
    const gaps = (work: number, program: PayrollSettings['program'] = 'lodas') =>
      payrollGaps(
        {
          ...settings,
          program,
          wageTypes: { ...settings.wageTypes, work, vacation: 9_100, allowance_free: 9_979 },
        },
        [
          {
            ...anna,
            lines: [of('work', { minutes: 60 }), of('allowance_free', { cents: 1_400 })],
            corrections: [],
          },
        ],
      )

    // Only what the month has: leave is under one as well, and nobody took any.
    expect(gaps(9_000)).toEqual([
      'Eine Nummer ab 9000 ist in LODAS ein Netto-Bezug und nimmt keine Stunden. Bitte eine andere Lohnart eintragen für: Arbeitszeit.',
    ])
    expect(gaps(8_999)).toEqual([])
    // Lohn und Gehalt has kinds of pay up there, too.
    expect(gaps(9_000, 'lohn_und_gehalt')).toEqual([])
  })

  it('names a number only beside what is left to book, but for a table', () => {
    const lines = [
      of('work', { minutes: 60 }),
      of('sickness', { on: day('2026-10-25') }),
      // Moved from one day to the other.
      of('vacation', { on: day('2026-10-06'), minutes: -480, halfDays: -2 }),
      of('vacation', { on: day('2026-10-07'), minutes: 480, halfDays: 2 }),
      of('allowance_free', { cents: 1_400 }),
    ]

    expect(kindsWithNumber('lodas', lines)).toEqual(['work', 'allowance_free'])
    expect(kindsWithNumber('lohn_und_gehalt', lines)).toEqual(['work', 'allowance_free'])
    expect(new Set(kindsWithNumber('csv', lines))).toEqual(
      new Set(['work', 'sickness', 'vacation', 'allowance_free']),
    )
  })

  it('takes a month back under the kinds of pay it went out with', () => {
    // The work went out under 439 and is numbered 440 today: what is taken back is 439.
    const later = {
      ...anna,
      lines: [],
      corrections: [
        {
          month: '2026-10',
          salaried: false,
          lines: [of('work', { minutes: -60 })],
          now: [],
          wageTypes: { work: 439 },
        },
      ],
    }
    const text = (program: PayrollSettings['program']) =>
      payrollFiles({ ...settings, program }, '2026-11', [later])
        .map((each) => each.text)
        .join('')

    expect(text('lodas')).toContain('2;01.11.2026;01.10.2026;1001;439;1;-1,00;')
    expect(text('lohn_und_gehalt')).toContain('1001;;;439;;;-1,00;')
    expect(text('csv')).toContain(';Nachtrag;439;Arbeitszeit;;-1,00;')
    expect(text('lodas')).not.toContain(';440;')
  })

  it('tells nothing of a kind whose shares cancel each other out', () => {
    const night = of('night', { basisPoints: 2_500, taxFreeBasisPoints: 2_500, minutes: 60 })
    const later = {
      ...anna,
      lines: [],
      corrections: [
        {
          month: '2026-10',
          salaried: false,
          lines: [night, { ...night, basisPoints: 3_000, minutes: -60 }],
          now: [night],
        },
      ],
    }
    const text = (program: PayrollSettings['program']) =>
      payrollFiles({ ...settings, program }, '2026-11', [later])
        .map((each) => each.text)
        .join('')

    expect(text('lohn_und_gehalt')).not.toContain('1001;')
    expect(text('lodas')).not.toContain(';1001;')
    // The table names each share, and there the change is one.
    expect(text('csv')).toContain(';-1,00;')
  })

  it('tells a difference as the rounded month now less the rounded month that went out', () => {
    // 61 minutes went out as 1,02 hours; 62 are 1,03, so one minute more adds 0,01.
    const later = {
      ...anna,
      lines: [],
      corrections: [
        {
          month: '2026-10',
          salaried: false,
          lines: [of('work', { minutes: 1 })],
          now: [of('work', { minutes: 62 })],
        },
      ],
    }
    const [lodas] = payrollFiles(settings, '2026-11', [later])
    const [, wages] = payrollFiles({ ...settings, program: 'lohn_und_gehalt' }, '2026-11', [later])
    const [table] = payrollFiles({ ...settings, program: 'csv' }, '2026-11', [later])

    expect(lodas?.text).toContain('2;01.11.2026;01.10.2026;1001;440;1;0,01;\r\n')
    expect(wages?.text).toContain('1001;;;440;;;0,01;;;;;\r\n')
    expect(table?.text).toContain(';Nachtrag;440;Arbeitszeit;;0,01;;;;\r\n')
  })

  it('tells the days off of a salary without hours, and no record it does not use', () => {
    const [file] = payrollFiles(settings, '2026-11', [
      { ...anna, salaried: true, lines: anna.lines.slice(1, 3), corrections: [] },
    ])

    expect(file?.text).not.toContain('nachber')
    expect(file?.text.split('\r\n').filter((each) => each.startsWith('1;01.'))).toEqual([
      '1;01.11.2026;1001;;71;1,5;',
    ])
  })

  it('tells leave for further education with its hours to a wage, and not to a salary', () => {
    const course = of('education_leave', { on: day('2026-11-10'), minutes: 480, halfDays: 2 })
    const types = { ...settings, wageTypes: { ...settings.wageTypes, education_leave: 455 } }
    const files = (salaried: boolean, program: PayrollSettings['program']) =>
      payrollFiles({ ...types, program }, '2026-11', [
        { ...anna, salaried, lines: [course], corrections: [] },
      ])
        .map((each) => each.text)
        .join('')

    expect(files(false, 'lodas')).toContain('1;01.11.2026;1001;455;1;8,00;')
    expect(files(true, 'lodas')).not.toContain(';455;')
    expect(files(false, 'lohn_und_gehalt')).toContain('1001;;;455;;;8,00;')
    expect(files(true, 'lohn_und_gehalt')).not.toContain(';455;')
    expect(
      payrollGaps({ ...settings, wageTypes: {} }, [
        { ...anna, salaried: true, lines: [course], corrections: [] },
      ]),
    ).toEqual([])
  })
})

describe('the files for Lohn und Gehalt', () => {
  const program = { ...settings, program: 'lohn_und_gehalt' } as const

  it('go on with a sickness over a holiday, which is paid as one', () => {
    const lines = [
      of('sickness', { on: day('2026-12-24'), minutes: 480, halfDays: 2 }),
      of('public_holiday', { on: day('2026-12-25'), minutes: 480, halfDays: 2 }),
      of('sickness', { on: day('2026-12-25') }),
      of('sickness', { on: day('2026-12-26') }),
    ]
    const later = {
      month: '2026-12',
      salaried: false,
      lines: [of('sickness', { on: day('2026-12-25') })],
      now: lines,
    }
    const textsOf = (person: PayrollPerson) =>
      payrollFiles(
        { ...program, wageTypes: { ...settings.wageTypes, public_holiday: 452 } },
        '2027-01',
        [person],
      ).map((each) => each.text.split('\r\n').slice(1, -1))
    const days = [
      '1001;24;K;451;8,00;1,00;;;;;;',
      '1001;25;KF;452;8,00;1,00;;;;;;',
      '1001;26;K;;;;;;;;;',
    ]

    expect(textsOf({ ...anna, lines, corrections: [] })[0]).toEqual(days)
    // The sickness came to light after the month went out with the holiday alone.
    expect(textsOf({ ...anna, lines: [], corrections: [later] })[1]).toEqual(days)
    expect(textsOf({ ...anna, lines: lines.slice(1, 2), corrections: [] })[0]).toEqual([
      '1001;25;F;452;8,00;1,00;;;;;;',
    ])
  })

  it('tell a holiday in a sickness apart on a salary, too, and pay nothing with it', () => {
    const lines = payrollLinesOf({
      ...october,
      salaried: true,
      workMinutes: 0,
      isHoliday: (on) => on === '2026-10-06',
      away: [away('sickness', '2026-10-05', '2026-10-06')],
    })

    expect(
      payrollFiles(program, '2026-10', [{ ...anna, salaried: true, lines, corrections: [] }])[0]
        ?.text.split('\r\n')
        .slice(1, -1),
      // No kind of pay with either, so that nothing is paid beside the salary.
    ).toEqual(['1001;5;K;;8,00;1,00;;;;;;', '1001;6;KF;;8,00;1,00;;;;;;'])
  })

  it('have each day off, sums for the rest, and the month before in a file of its own', () => {
    const files = payrollFiles(program, '2026-11', [anna])

    expect(files.map((each) => each.name)).toEqual([
      'LohnUndGehalt_90909_2026-11.txt',
      'LohnUndGehalt_90909_2026-10_Nachtrag.txt',
      'OpenGewerk.ini',
    ])
    expect(files[0]?.text.split('\r\n')).toEqual([
      '28547;90909;11/2026',
      '1001;5;U;450;8,00;1,00;;;;;;',
      '1001;6;U;450;3,00;0,50;;;;;;',
      '1001;7;K;;;;;;;;;',
      '1001;;;440;;;160,17;;;;;',
      '1001;;;442;;;3,50;;;;;',
      '1001;;;460;;;56,00;;;;;',
      '',
    ])
    // The sum is a difference; the days are all of them, for one changed.
    expect(files[1]?.text.split('\r\n')).toEqual([
      '28547;90909;10/2026',
      '1001;2;U;450;8,00;1,00;;;;;;',
      '1001;9;K;451;8,00;1,00;;;;;;',
      '1001;;;440;;;-8,00;;;;;',
      '',
    ])
    expect(files[2]?.text).toContain('Feldanzahl = 12\r\n')
    expect(files[2]?.text).toContain('Feld3 = Ausfallschlüssel\r\n')
  })

  it('leave the days of a month before alone where only a sum changed', () => {
    const [, later] = payrollFiles(program, '2026-11', [
      {
        ...anna,
        corrections: anna.corrections.map((each) => ({ ...each, lines: each.lines.slice(0, 1) })),
      },
    ])

    expect(later?.text.split('\r\n')).toEqual([
      '28547;90909;10/2026',
      '1001;;;440;;;-8,00;;;;;',
      '',
    ])
  })
})

describe('a file for DATEV fetched again', () => {
  it.each(['lodas', 'lohn_und_gehalt'] as const)(
    'is the same after somebody was renamed: %s',
    (program) => {
      const bernd = { ...anna, name: 'Bernd Vogt', personnelNumber: 1_000 }
      const texts = (people: readonly PayrollPerson[]) =>
        payrollFiles({ ...settings, program }, '2026-11', people).map((each) => each.text)

      // As the people come, by their names: Bernd Vogt is Aaron Vogt now.
      expect(texts([{ ...bernd, name: 'Aaron Vogt' }, anna])).toEqual(texts([anna, bernd]))
      expect(texts([anna, bernd])[0]).toMatch(/1000;[^]*1001;/)
    },
  )
})

describe('the table', () => {
  it('names every line, and a name is never a formula', () => {
    const [file] = payrollFiles({ ...settings, program: 'csv' }, '2026-11', [
      { ...anna, name: '-1+Anna; Weber' },
    ])
    const rows = file?.text.split('\r\n') ?? []

    expect(file?.encoding).toBe('utf-8')
    expect(rows).toHaveLength(10)
    // The Saturday of a sickness, without hours.
    expect(rows.filter((each) => each.includes('Krankheit'))).toHaveLength(2)
    expect(rows[1]).toBe('1001;"\'-1+Anna; Weber";11/2026;;440;Arbeitszeit;;160,17;;;;')
    expect(rows[5]).toBe('1001;"\'-1+Anna; Weber";11/2026;;442;Zuschlag Nacht;;3,50;;;25,00;')
    expect(rows[7]).toBe('1001;"\'-1+Anna; Weber";10/2026;Nachtrag;440;Arbeitszeit;;-8,00;;;;')
  })
})

describe('what is missing before a month goes out', () => {
  it('is the program, the numbers of the firm, of a person, and of a kind of pay', () => {
    expect(payrollGaps(null, [anna])).toEqual(['Das Lohnprogramm ist noch nicht eingestellt.'])
    expect(payrollGaps(settings, [anna])).toEqual([])
    expect(
      payrollGaps({ ...settings, clientNumber: null, wageTypes: { work: 440, vacation: 450 } }, [
        { ...anna, personnelNumber: null },
        { ...anna, name: 'Ohne Zeit', personnelNumber: null, lines: [], corrections: [] },
      ]),
    ).toEqual([
      'Es fehlt die Mandantennummer.',
      'Ohne Personalnummer: Anna Weber.',
      'Ohne Lohnart: Krankheit, Zuschlag Nacht, Auslöse, steuerfrei.',
    ])
    expect(payrollGaps({ ...settings, adviserNumber: null }, [anna])).toEqual([
      'Es fehlt die Beraternummer.',
    ])
    expect(payrollGaps({ ...settings, adviserNumber: null, clientNumber: null }, [anna])).toEqual([
      'Es fehlen Beraternummer und Mandantennummer.',
    ])
    expect(payrollGaps({ ...settings, program: 'csv', wageTypes: {} }, [anna])).toEqual([])
  })

  it('is a number of its own for an amount where the program takes hours or an amount under one', () => {
    const shared = { ...settings.wageTypes, allowance_free: 440 }
    const sentence =
      'Lohnart 440 steht für Stunden und für einen Betrag: Arbeitszeit; Auslöse, steuerfrei. In Lohn und Gehalt geht nur eines von beiden.'

    expect(
      payrollGaps({ ...settings, program: 'lohn_und_gehalt', wageTypes: shared }, [anna]),
    ).toEqual([sentence])
    // Its values name which of the two they are.
    expect(payrollGaps({ ...settings, program: 'lodas', wageTypes: shared }, [anna])).toEqual([])
    // Hours of a month before go out under the number they were told by, which no setting
    // changes any more: that is for the firm to know, and holds no month back.
    const since: PayrollSettings = {
      ...settings,
      program: 'lohn_und_gehalt',
      wageTypes: { ...settings.wageTypes, work: 460, allowance_free: 440 },
    }
    const swapped = {
      ...anna,
      corrections: [
        ...anna.corrections.map((each) => ({ ...each, wageTypes: { work: 440 } })),
        // This one went out under the numbers of today, its allowance under the same one.
        {
          month: '2026-09',
          salaried: false,
          lines: [of('work', { minutes: 60 }), of('allowance_free', { cents: 1_400 })],
          now: [],
        },
      ],
    }

    expect(payrollGaps(since, [swapped])).toEqual([])
    expect(payrollNotes(since, [swapped])).toEqual([
      `${sentence} Nachträge für 10/2026 behalten die Lohnart von damals, bitte der Kanzlei dazu sagen.`,
    ])
    expect(payrollNotes({ ...since, wageTypes: shared }, [anna])).toEqual([])
    // Two amounts under one, and hours that share theirs, go out as a sum.
    expect(
      payrollGaps(
        {
          ...settings,
          program: 'lohn_und_gehalt',
          wageTypes: { ...settings.wageTypes, night: 440, allowance_taxed: 443 },
        },
        [anna],
      ),
    ).toEqual([])
  })

  it('is no kind of pay for a day off that pays nothing', () => {
    const { sickness: _, ...without } = settings.wageTypes
    const saturday = {
      ...anna,
      corrections: [],
      lines: [of('sickness', { on: day('2026-11-07') })],
    }

    expect(payrollGaps({ ...settings, wageTypes: without }, [saturday])).toEqual([])
    expect(
      payrollGaps({ ...settings, program: 'lohn_und_gehalt', wageTypes: without }, [saturday]),
    ).toEqual([])
  })

  it('is a kind of pay for a day that goes out anew beside the one that changed', () => {
    const sick = anna.corrections.map((each) => ({
      ...each,
      lines: each.lines.filter((own) => own.kind === 'sickness'),
    }))
    const without = { work: 440, sickness: 451 }

    expect(
      payrollGaps({ ...settings, program: 'lohn_und_gehalt', wageTypes: without }, [
        { ...anna, lines: [], corrections: sick },
      ]),
    ).toEqual(['Ohne Lohnart: Urlaub.'])
    expect(
      payrollGaps({ ...settings, wageTypes: without }, [{ ...anna, lines: [], corrections: sick }]),
    ).toEqual([])
  })

  it('is no number of a person the file has nothing of', () => {
    const gaps = (
      program: 'lodas' | 'lohn_und_gehalt',
      salaried: boolean,
      own: Pick<PayrollPerson, 'lines' | 'corrections'>,
    ) =>
      payrollGaps({ ...settings, program }, [
        { ...anna, salaried, personnelNumber: null, ...own },
      ]).filter((each) => each.startsWith('Ohne Personalnummer'))
    const missing = ['Ohne Personalnummer: Anna Weber.']
    const month = (...lines: readonly PayrollLine[]) => ({ lines, corrections: [] })
    // Sick on a Sunday, which is a day of the calendar and of nothing else.
    const sunday = of('sickness', { on: day('2026-11-08') })
    const holiday = of('public_holiday', { on: day('2026-11-02'), minutes: 480, halfDays: 2 })
    const leave = of('vacation', { on: day('2026-11-03'), minutes: 480, halfDays: 2 })

    expect(gaps('lodas', false, month(sunday))).toEqual([])
    expect(gaps('lohn_und_gehalt', false, month(sunday))).toEqual(missing)
    // On a salary a holiday has no hours of its own, and leave has its days alone.
    expect(gaps('lodas', true, month(holiday))).toEqual([])
    expect(gaps('lodas', false, month(holiday))).toEqual(missing)
    expect(gaps('lohn_und_gehalt', true, month(holiday))).toEqual(missing)
    expect(gaps('lodas', true, month(leave))).toEqual(missing)

    // Leave of the month before that is none any more: hours go off, or nothing can say so.
    const gone = {
      lines: [],
      corrections: [
        {
          month: '2026-10',
          salaried: false,
          lines: [of('vacation', { on: day('2026-10-05'), minutes: -480, halfDays: -2 })],
          now: [],
        },
      ],
    }

    expect(gaps('lodas', false, gone)).toEqual(missing)
    expect(gaps('lohn_und_gehalt', false, gone)).toEqual([])
    expect(
      payrollFiles({ ...settings, program: 'lohn_und_gehalt' }, '2026-11', [
        { ...anna, personnelNumber: null, ...gone },
      ])
        .map((file) => file.text)
        .join(''),
    ).not.toContain('null')
  })

  it('is no kind of pay for what cancels out in the file, but for each day in a calendar', () => {
    const { night: _, vacation: __, ...without } = settings.wageTypes
    const changed = (lines: readonly PayrollLine[], now: readonly PayrollLine[] = []) => [
      {
        ...anna,
        lines: [],
        corrections: [{ month: '2026-10', salaried: false, lines, now }],
      },
    ]
    const gaps = (program: 'lodas' | 'lohn_und_gehalt', people: ReturnType<typeof changed>) =>
      payrollGaps({ ...settings, program, wageTypes: without }, people)
    // The share changed, and the hours did not.
    const share = [
      of('night', { minutes: 60, basisPoints: 3_000 }),
      of('night', { minutes: -60, basisPoints: 2_500 }),
    ]
    // A day off moved by one, and one that is none any more.
    const taken = of('vacation', { on: day('2026-10-06'), minutes: 480, halfDays: 2 })
    const gone = of('vacation', { on: day('2026-10-05'), minutes: -480, halfDays: -2 })

    for (const program of ['lodas', 'lohn_und_gehalt'] as const) {
      expect(gaps(program, changed(share))).toEqual([])
      expect(
        gaps(program, changed([...share, of('night', { minutes: 30, basisPoints: 2_500 })])),
      ).toEqual(['Ohne Lohnart: Zuschlag Nacht.'])
    }

    expect(gaps('lodas', changed([taken, gone], [taken]))).toEqual([])
    expect(gaps('lohn_und_gehalt', changed([taken, gone], [taken]))).toEqual([
      'Ohne Lohnart: Urlaub.',
    ])
    // The hours of it go off one, and the other cannot write that there is none.
    expect(gaps('lodas', changed([gone]))).toEqual(['Ohne Lohnart: Urlaub.'])
    expect(gaps('lohn_und_gehalt', changed([gone]))).toEqual([])
    // It is still told that the share changed, for the file says nothing of it.
    expect(payrollNotes(settings, changed(share))).toEqual([
      expect.stringContaining('Zuschlag Nacht steht mit mehreren Sätzen darin (25 %, 30 %)'),
    ])
  })

  it('is no share of a supplement: two of them are told, for the file has one', () => {
    const night = anna.lines.filter((each) => each.kind === 'night')
    const two = {
      ...anna,
      lines: [...night, ...night.map((each) => ({ ...each, basisPoints: 3_000 }))],
    }

    expect(payrollNotes(settings, [anna])).toEqual([])
    expect(payrollNotes(settings, [two])).toEqual([
      expect.stringContaining('Zuschlag Nacht steht mit mehreren Sätzen darin (25 %, 30 %)'),
    ])
    // Told for two people as well: the number is one kind of pay in the program, with one share.
    expect(
      payrollNotes(settings, [
        anna,
        { ...anna, lines: night.map((each) => ({ ...each, basisPoints: 3_000 })) },
      ]),
    ).toEqual([
      expect.stringContaining('Zuschlag Nacht steht mit mehreren Sätzen darin (25 %, 30 %)'),
    ])
    expect(payrollNotes({ ...settings, program: 'csv' }, [two])).toEqual([])
    // A personnel number changed since is told for a table as well.
    expect(
      payrollNotes({ ...settings, program: 'csv' }, [
        {
          ...anna,
          corrections: anna.corrections.map((each) => ({
            ...each,
            wentOutWith: { personnelNumbers: [1_000], offices: [] },
          })),
        },
      ]),
    ).toEqual([expect.stringContaining('unter der Personalnummer 1000 hinaus, heute gilt 1001')])
  })

  it('is no share of a supplement beside the hours of the work, nor what of an allowance is free', () => {
    const one = (...kinds: readonly PayrollLine['kind'][]) => ({
      ...settings,
      wageTypes: {
        ...settings.wageTypes,
        ...Object.fromEntries(kinds.map((kind) => [kind, 440])),
      },
    })
    const night = of('night', { basisPoints: 2_500, taxFreeBasisPoints: 2_500, minutes: 60 })
    const both = { ...anna, corrections: [], lines: [of('work', { minutes: 600 }), night] }

    expect(payrollNotes(one('work', 'night'), [both])).toEqual([
      expect.stringContaining(
        'Arbeitszeit und Zuschlag Nacht stehen mit mehreren Sätzen darin (ohne Zuschlag, 25 %)',
      ),
    ])
    expect(payrollNotes(settings, [both])).toEqual([])
    // A day of leave has the same worth as one of work. On a salary it goes out under no
    // number, and without hours in none.
    const leave = of('vacation', { on: day('2026-11-04'), minutes: 480, halfDays: 2 })

    expect(
      payrollNotes(one('work', 'vacation'), [{ ...both, lines: [...both.lines, leave] }]),
    ).toEqual([])
    expect(
      payrollNotes(one('vacation', 'night'), [{ ...both, salaried: true, lines: [leave, night] }]),
    ).toEqual([])
    expect(
      payrollNotes(one('vacation', 'night'), [
        { ...both, lines: [{ ...leave, minutes: 0 }, night] },
      ]),
    ).toEqual([])

    const allowances = {
      ...both,
      lines: [of('allowance_free', { cents: 1_400 }), of('allowance_taxed', { cents: 600 })],
    }

    expect(payrollNotes(one('allowance_free', 'allowance_taxed'), [allowances])).toEqual([
      expect.stringContaining('Auslöse stehen unter derselben Lohnart'),
    ])
    expect(payrollNotes(settings, [allowances])).toEqual([])
  })

  it('is no share of two kinds under the number their month went out with, nor a number changed since', () => {
    const night = of('night', { basisPoints: 2_500, taxFreeBasisPoints: 2_500, minutes: 60 })
    const sunday = of('sunday', { basisPoints: 5_000, taxFreeBasisPoints: 5_000, minutes: -60 })
    const today = { ...settings, wageTypes: { ...settings.wageTypes, night: 443, sunday: 444 } }
    const correction = {
      month: '2026-10',
      salaried: false,
      lines: [night, sunday],
      now: [],
      wageTypes: { night: 442, sunday: 442 },
      wentOutWith: {
        personnelNumbers: [1_000],
        offices: [{ adviserNumber: 28_547, clientNumber: 90_909 }],
      },
    }

    expect(payrollNotes(today, [{ ...anna, lines: [], corrections: [correction] }])).toEqual([
      expect.stringContaining(
        'Zuschlag Nacht und Zuschlag Sonntag stehen mit mehreren Sätzen darin',
      ),
      expect.stringContaining('Zuschlag Nacht und Zuschlag Sonntag stehen mit verschiedenen'),
      'Für 10/2026 ging Anna Weber schon unter der Personalnummer 1000 hinaus, heute gilt 1001. Der Nachtrag steht unter der heutigen, bitte der Kanzlei dazu sagen.',
    ])
    expect(
      payrollNotes({ ...settings, clientNumber: 17 }, [
        {
          ...anna,
          lines: [],
          corrections: [
            {
              ...correction,
              wageTypes: {},
              lines: [night],
              wentOutWith: { ...correction.wentOutWith, personnelNumbers: [1_001] },
            },
          ],
        },
      ]),
    ).toEqual([
      '10/2026 ging an Beraternummer 28547 und Mandantennummer 90909. Sein Nachtrag steht unter den heutigen Nummern, bitte der Kanzlei dazu sagen.',
    ])
    // It went out as a table, for which nobody needs the two.
    expect(
      payrollNotes(settings, [
        {
          ...anna,
          lines: [],
          corrections: [
            {
              ...correction,
              wageTypes: {},
              lines: [night],
              wentOutWith: { personnelNumbers: [1_001], offices: [] },
            },
          ],
        },
      ]),
    ).toEqual([])

    // Told under several, all of them are named, and what went out for another person too.
    // A table names no office, and has none of them to tell of.
    const told = (personnelNumbers: readonly number[], ...clients: readonly number[]) => ({
      ...anna,
      lines: [],
      corrections: [
        {
          ...correction,
          wageTypes: {},
          lines: [night],
          wentOutWith: {
            personnelNumbers,
            offices: clients.map((clientNumber) => ({ adviserNumber: 28_547, clientNumber })),
          },
        },
      ],
    })

    expect(
      payrollNotes({ ...settings, clientNumber: 17 }, [
        told([1_000, 1_000, 1_001, 1_002], 90_909, 17),
        { ...told([1_003], 90_909, 18), name: 'Bernd Vogel', personnelNumber: 1_003 },
      ]),
    ).toEqual([
      'Für 10/2026 ging Anna Weber schon unter den Personalnummern 1000 und 1002 hinaus, heute gilt 1001. Der Nachtrag steht unter der heutigen, bitte der Kanzlei dazu sagen.',
      '10/2026 ging an Beraternummer 28547 und Mandantennummer 90909 sowie an Beraternummer 28547 und Mandantennummer 18. Sein Nachtrag steht unter den heutigen Nummern, bitte der Kanzlei dazu sagen.',
    ])
    expect(
      payrollNotes({ ...settings, program: 'csv', clientNumber: 17 }, [told([1_001], 90_909)]),
    ).toEqual([])
  })

  it('is no worth of a day off without agreed hours, in any program', () => {
    const person = {
      ...anna,
      lines: [],
      withoutAgreedHours: ['2026-10-06', '2026-10-07', '2026-10-12'].map(day),
    }

    for (const program of ['lodas', 'lohn_und_gehalt', 'csv'] as const) {
      expect(payrollNotes({ ...settings, program }, [person])).toEqual([
        'Für Anna Weber ist an diesen Tagen keine Arbeitszeit vereinbart: 06.10.2026 bis 07.10.2026, 12.10.2026. Urlaub, Krankheit und Feiertage gehen dafür ohne Stunden hinaus. Bitte die Arbeitszeit bei „Mitarbeiter“ eintragen oder der Kanzlei die Stunden sagen.',
      ])
    }
  })

  it('is no share of two kinds of supplement on one kind of pay, nor two shares free of tax', () => {
    const night = of('night', { basisPoints: 2_500, taxFreeBasisPoints: 2_500, minutes: 60 })
    const sunday = of('sunday', { basisPoints: 5_000, taxFreeBasisPoints: 5_000, minutes: 60 })
    const shared = { ...settings, wageTypes: { ...settings.wageTypes, sunday: 442 } }

    expect(payrollNotes(settings, [{ ...anna, lines: [night, sunday] }])).toEqual([])
    expect(payrollNotes(shared, [{ ...anna, lines: [night, sunday] }])).toEqual([
      expect.stringContaining(
        'Zuschlag Nacht und Zuschlag Sonntag stehen mit mehreren Sätzen darin (25 %, 50 %)',
      ),
      expect.stringContaining(
        'Zuschlag Nacht und Zuschlag Sonntag stehen mit verschiedenen steuerfreien Anteilen darin (25 %, 50 %)',
      ),
    ])
    expect(
      payrollNotes(settings, [
        { ...anna, lines: [night, { ...night, taxFreeBasisPoints: 0, minutes: 30 }] },
      ]),
    ).toEqual([
      expect.stringContaining(
        'Zuschlag Nacht steht mit verschiedenen steuerfreien Anteilen darin (0 %, 25 %)',
      ),
    ])
  })

  it('is a day that is none off any more, which the calendar of Lohn und Gehalt cannot be told', () => {
    const [correction] = anna.corrections
    // The 9th was a sickness, and is one no more; the 2nd stays a day of leave.
    const cleared = {
      ...anna,
      corrections: [
        {
          ...correction!,
          lines: [
            of('work', { minutes: 480 }),
            of('sickness', { on: day('2026-10-09'), minutes: -480, halfDays: -2, count: -1 }),
          ],
          now: correction!.now.filter((each) => each.kind !== 'sickness'),
        },
      ],
    }
    const program = { ...settings, program: 'lohn_und_gehalt' } as const

    expect(payrollNotes(program, [cleared])).toEqual([
      'Anna Weber hat an diesen Tagen nicht mehr Urlaub, Krankheit oder Feiertag: 09.10.2026. Die Datei kann einen Tag im Kalender von Lohn und Gehalt nicht leeren, bitte der Kanzlei dazu sagen.',
    ])
    // A day that changed and is still one off goes out anew, and needs no word.
    expect(payrollNotes(program, [anna])).toEqual([])
    expect(payrollNotes(settings, [cleared])).toEqual([])
  })

  it('is no kind of pay for the days off of a salary', () => {
    expect(
      payrollGaps({ ...settings, wageTypes: {} }, [
        { ...anna, salaried: true, lines: anna.lines.slice(1, 4), corrections: [] },
      ]),
    ).toEqual([])
  })

  it('holds the numbers to the ranges of the program', () => {
    expect(payrollSettingsProblem(settings)).toBeNull()
    expect(payrollSettingsProblem({ ...settings, adviserNumber: 999 })).toContain('Beraternummer')
    expect(payrollSettingsProblem({ ...settings, clientNumber: 100_000 })).toContain('Mandanten')
    expect(payrollSettingsProblem({ ...settings, wageTypes: { work: 0 } })).toContain('1 bis 9999')
    expect(payrollSettingsProblem({ ...settings, wageTypes: { work: 6_000 } })).toBeNull()
    expect(
      payrollSettingsProblem({
        ...settings,
        program: 'lohn_und_gehalt',
        wageTypes: { work: 6_000 },
      }),
    ).toContain('zwischen 8000')
  })
})
