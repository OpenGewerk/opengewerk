import { describe, expect, it } from 'vitest'

import {
  educationLeaveAnnounceBy,
  educationLeaveAnswerBy,
  educationLeaveHalfDays,
  educationLeaveKnowsArbitration,
  educationLeavePeriod,
  educationLeaveRefusals,
  type EducationLeaveRule,
  educationLeaveRule,
  educationLeaveRuleAhead,
  educationLeaveSmallEmployer,
  educationLeaveWaitedOn,
} from './education-leave.js'

function rule(
  state: Parameters<typeof educationLeaveRule>[0],
  on = '2026-06-01',
): EducationLeaveRule {
  const found = educationLeaveRule(state, on)

  if (found === null) {
    throw new Error(`No law in ${state}`)
  }

  return found
}

const none = { joinedOn: null, firstLeaveYear: null }
const noHoliday = () => false

describe('the law of a state', () => {
  it('is none in Bayern, and in Sachsen before its law is in force', () => {
    expect(educationLeaveRule('DE-BY', '2027-06-01')).toBeNull()
    expect(educationLeaveRule('DE-SN', '2026-12-31')).toBeNull()
  })

  it('is three days in Sachsen from 2027, asked for twelve weeks before and granted after four without an answer', () => {
    const saxony = rule('DE-SN', '2027-01-01')

    expect(educationLeaveHalfDays(saxony, 5)).toBe(6)
    expect(educationLeaveWaitedOn(saxony, '2026-09-01')).toBe('2027-03-01')
    expect(educationLeaveAnnounceBy(saxony, '2027-06-07')).toBe('2027-03-15')
    expect(educationLeaveAnswerBy(saxony, '2027-03-02', '2027-06-07', noHoliday)).toBe('2027-03-30')
  })

  it('is known ahead where the state has none yet, and only there', () => {
    expect(educationLeaveRuleAhead('DE-SN', '2026-12-19')?.validFrom).toBe('2027-01-01')
    expect(educationLeaveRuleAhead('DE-SN', '2027-01-01')).toBeNull()
    expect(educationLeaveRuleAhead('DE-BY', '2026-12-19')).toBeNull()
    // A law in force is the one asked under, also while a new one is to come.
    expect(educationLeaveRuleAhead('DE-NI', '2026-12-19')).toBeNull()
  })

  it('is the one in force on the day, the old law of Niedersachsen until its end', () => {
    expect(rule('DE-NI', '2026-12-31').noticeWeeks).toBe(4)
    expect(rule('DE-NI', '2027-01-01').noticeWeeks).toBe(8)
  })
})

describe('the period of a day', () => {
  it('is the calendar year where the law counts by the year', () => {
    expect(educationLeavePeriod(rule('DE-BW'), '2026-03-09', none)).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    })
  })

  it('is two years from an odd year', () => {
    expect(educationLeavePeriod(rule('DE-MV'), '2026-03-09', none)).toEqual({
      from: '2025-01-01',
      to: '2026-12-31',
    })
    expect(educationLeavePeriod(rule('DE-MV'), '2027-03-09', none)).toEqual({
      from: '2027-01-01',
      to: '2028-12-31',
    })
  })

  it('is two years from the year of the first leave, and from the day itself before there is one', () => {
    const brandenburg = rule('DE-BB')

    expect(
      educationLeavePeriod(brandenburg, '2027-05-01', { joinedOn: null, firstLeaveYear: 2024 }),
    ).toEqual({ from: '2026-01-01', to: '2027-12-31' })
    expect(
      educationLeavePeriod(brandenburg, '2025-05-01', { joinedOn: null, firstLeaveYear: 2026 }),
    ).toEqual({ from: '2025-01-01', to: '2026-12-31' })
    expect(educationLeavePeriod(brandenburg, '2027-05-01', none)).toEqual({
      from: '2027-01-01',
      to: '2028-12-31',
    })
  })

  it('is two years from the year of entry in Bremen, not from an odd year', () => {
    expect(
      educationLeavePeriod(rule('DE-HB'), '2026-05-01', {
        joinedOn: '2024-08-01',
        firstLeaveYear: null,
      }),
    ).toEqual({ from: '2026-01-01', to: '2027-12-31' })
  })

  it('has none in the year of entry in Hamburg, and two years from the year after', () => {
    const hamburg = rule('DE-HH')
    const joined = { joinedOn: '2025-02-01', firstLeaveYear: null }

    expect(educationLeavePeriod(hamburg, '2025-11-01', joined)).toBeNull()
    expect(educationLeavePeriod(hamburg, '2026-11-01', joined)).toEqual({
      from: '2026-01-01',
      to: '2027-12-31',
    })
  })
})

describe('the days of a period', () => {
  it('are the days of the law for five working days, and fewer for fewer', () => {
    expect(educationLeaveHalfDays(rule('DE-BW'), 5)).toBe(10)
    expect(educationLeaveHalfDays(rule('DE-BW'), 4)).toBe(8)
    expect(educationLeaveHalfDays(rule('DE-BW'), 3)).toBe(6)
    expect(educationLeaveHalfDays(rule('DE-HB'), 3)).toBe(12)
    expect(educationLeaveHalfDays(rule('DE-BW'), 0)).toBe(0)
  })

  it('are half in the year of entry where that is the second year of a period from an odd year', () => {
    const period = { from: '2025-01-01', to: '2026-12-31' } as const

    expect(educationLeaveHalfDays(rule('DE-MV'), 5, { period, joinedOn: '2026-01-01' })).toBe(10)
    expect(
      educationLeaveHalfDays(rule('DE-RP', '2026-06-01'), 5, { period, joinedOn: '2026-01-01' }),
    ).toBe(10)
    expect(educationLeaveHalfDays(rule('DE-MV'), 5, { period, joinedOn: '2025-01-01' })).toBe(20)
    expect(educationLeaveHalfDays(rule('DE-HB'), 5, { period, joinedOn: '2026-01-01' })).toBe(20)
    // The law of Rhineland-Palatinate until February 2026 halved it as well.
    expect(
      educationLeaveHalfDays(rule('DE-RP', '2026-02-01'), 5, { period, joinedOn: '2026-01-01' }),
    ).toBe(10)
  })
})

describe('the terms of a request', () => {
  it('end the waiting time so many months after entry', () => {
    expect(educationLeaveWaitedOn(rule('DE-BW'), '2025-04-01')).toBe('2026-04-01')
    expect(educationLeaveWaitedOn(rule('DE-BW'), null)).toBeNull()
  })

  it('ask for the notice so many weeks before the first day', () => {
    expect(educationLeaveAnnounceBy(rule('DE-BW'), '2026-12-07')).toBe('2026-10-05')
  })

  it('count the weeks for an answer from the request', () => {
    expect(educationLeaveAnswerBy(rule('DE-BW'), '2026-11-02', '2026-12-07', noHoliday)).toBe(
      '2026-11-30',
    )
  })

  it('move the last day for an answer off a weekend and a holiday, to the next working day', () => {
    // Good Friday and Easter Monday 2027.
    const easter = (on: string) => on === '2027-03-26' || on === '2027-03-29'
    const askedOn = (day: string) =>
      educationLeaveAnswerBy(rule('DE-BW'), day, '2027-09-06', easter)

    expect(askedOn('2027-03-01')).toBe('2027-03-30')
    expect(askedOn('2027-02-26')).toBe('2027-03-30')
    // Without a holiday a Saturday and a Sunday move to the Monday.
    expect(askedOn('2027-01-09')).toBe('2027-02-08')
    expect(askedOn('2027-01-10')).toBe('2027-02-08')
    expect(askedOn('2027-01-11')).toBe('2027-02-08')
  })

  it('keep a last day counted back from the first day, on a weekend as well', () => {
    expect(
      educationLeaveAnswerBy(
        rule('DE-SL'),
        '2026-10-01',
        '2026-12-06',
        (on) => on === '2026-11-22',
      ),
    ).toBe('2026-11-22')
  })

  it('count the weeks for an answer back from the first day', () => {
    expect(educationLeaveAnswerBy(rule('DE-SL'), '2026-10-01', '2026-12-07', noHoliday)).toBe(
      '2026-11-23',
    )
  })

  it('start no fiction for a request made after the day for the answer', () => {
    expect(educationLeaveAnswerBy(rule('DE-SL'), '2026-11-24', '2026-12-07', noHoliday)).toBeNull()
    expect(educationLeaveAnswerBy(rule('DE-SL'), '2026-11-23', '2026-12-07', noHoliday)).toBe(
      '2026-11-23',
    )
  })

  it('know no fiction where the law has none', () => {
    expect(educationLeaveAnswerBy(rule('DE-HB'), '2026-11-02', '2026-12-07', noHoliday)).toBeNull()
  })
})

describe('the hint of a small employer', () => {
  it('names the size and the paragraph where the law has one', () => {
    expect(educationLeaveSmallEmployer(rule('DE-NW'))).toBe(
      'Ein Betrieb mit weniger als 10 Beschäftigten muss keinen Bildungsurlaub geben (§§ 3 bis 5 und 12a AWbG). ' +
        'Keinen Anspruch gibt es auch, wenn bei höchstens 50 Beschäftigten im Jahr schon 10 % der Beschäftigten Bildungsurlaub genommen haben. ' +
        'Ob das hier zutrifft, entscheidet der Betrieb.',
    )
    expect(educationLeaveSmallEmployer(rule('DE-RP'))).toContain('höchstens 5 Beschäftigten')
  })

  it('is none where the law has none', () => {
    expect(educationLeaveSmallEmployer(rule('DE-BW'))).toBeNull()
  })
})

describe('the grounds to turn a request down (#1314)', () => {
  it('are none where the law names no number', () => {
    expect(educationLeaveRefusals(rule('DE-HB'))).toEqual([])
    expect(educationLeaveRefusals(rule('DE-HH'))).toEqual([])
    expect(educationLeaveRefusals(rule('DE-SH'))).toEqual([])
  })

  it('name the people, the day they are counted on, and how part-timers count', () => {
    expect(educationLeaveRefusals(rule('DE-BW'))).toEqual([
      'am 1. Januar weniger als 10 Personen beschäftigt sind (ohne Auszubildende; Teilzeit zählt bis 20 Stunden halb, bis 30 Stunden zu drei Vierteln)',
      'im Jahr schon 10 % der Bildungszeit genommen oder bewilligt sind, die am 1. Januar allen zusammen zusteht',
    ])
  })

  it('tell a share that is exceeded from one that is reached, and who is not refused', () => {
    expect(educationLeaveRefusals(rule('DE-HE'))).toEqual([
      'im Jahr mehr als ein Drittel der Beschäftigten Bildungsurlaub genommen haben; das gilt nicht für Auszubildende',
    ])
    expect(educationLeaveRefusals(rule('DE-SN', '2027-06-01'))).toEqual([
      'im Jahr mehr als 25 % der Beschäftigten Bildungsurlaub genommen haben; das gilt nicht für Auszubildende und dual Studierende',
    ])
    // Claimed is enough there, also by people who have not been on leave yet.
    expect(educationLeaveRefusals(rule('DE-SL'))).toEqual([
      'bei höchstens 9 Beschäftigten im Jahr mehr als ein Drittel der Beschäftigten Bildungsurlaub geltend gemacht haben',
    ])
  })

  it('say for every other state what the note of its entry says', () => {
    expect(educationLeaveRefusals(rule('DE-BE'))).toEqual([
      'bei höchstens 20 Beschäftigten im Jahr schon 10 % der Bildungszeit genommen oder bewilligt sind, die allen zusammen zusteht (aus mehreren Jahren zusammengefasste Tage zählen je Person höchstens 10)',
    ])
    expect(educationLeaveRefusals(rule('DE-MV'))).toEqual([
      'bei mehr als 20 Beschäftigten die Tage im Jahr das Zweieinhalbfache der Zahl der Beschäftigten erreichen',
      'bei höchstens 20 Beschäftigten die Tage im Jahr das Eineinhalbfache der Zahl der Beschäftigten erreichen',
    ])
    expect(educationLeaveRefusals(rule('DE-NI'))).toEqual([
      'die Tage im Jahr das Zweieinhalbfache der Zahl der am 30. April Berechtigten erreichen',
    ])
    expect(educationLeaveRefusals(rule('DE-NI', '2027-06-01'))).toEqual([
      'die Tage im Jahr das Zweieinhalbfache der Zahl der am 30. April Beschäftigten erreichen',
    ])
    expect(educationLeaveRefusals(rule('DE-RP', '2026-02-01'))).toEqual([
      'die Tage im Jahr die Zahl der am 30. April Berechtigten erreichen',
    ])
    expect(educationLeaveRefusals(rule('DE-RP'))).toEqual([
      'die Tage im Jahr die Zahl der am 30. April Berechtigten erreichen',
    ])
    expect(educationLeaveRefusals(rule('DE-ST'))).toEqual([
      'die Tage im Jahr die Zahl der am 30. April Beschäftigten erreichen',
    ])
  })

  it('are in steps by the size of the employer where the law has them', () => {
    // Thirty hours count in full there, and up to thirty hours in part in Baden-Württemberg.
    const counting =
      '(ohne Auszubildende; Teilzeit zählt bis 20 Stunden halb, unter 30 Stunden zu drei Vierteln)'

    expect(educationLeaveRefusals(rule('DE-TH'))).toEqual([
      `bei höchstens 25 Beschäftigten im Jahr schon 5 Tage genommen oder zugesagt sind ${counting}`,
      `bei mehr als 25 und höchstens 50 Beschäftigten die Tage im Jahr die Hälfte der Zahl der am 1. Januar Beschäftigten erreichen ${counting}`,
      `bei mehr als 50 Beschäftigten die Tage im Jahr die Zahl der am 1. Januar Beschäftigten erreichen ${counting}`,
    ])
  })

  it('say how many days of one person count where the leave of several years is taken together', () => {
    expect(educationLeaveRefusals(rule('DE-BB'))).toEqual([
      'bei mehr als 20 Berechtigten die Tage im Jahr das Zweieinhalbfache der Zahl der Berechtigten erreichen (aus mehreren Jahren zusammengefasste Tage zählen je Person höchstens 10)',
      'bei höchstens 20 Berechtigten die Tage im Jahr das Eineinhalbfache der Zahl der Berechtigten erreichen (aus mehreren Jahren zusammengefasste Tage zählen je Person höchstens 10)',
    ])
  })

  it('stand with the small employer where they leave no claim at all', () => {
    expect(educationLeaveRefusals(rule('DE-NW'))).toEqual([])
    expect(educationLeaveSmallEmployer(rule('DE-NW'))).toContain(
      'Keinen Anspruch gibt es auch, wenn bei höchstens 50 Beschäftigten im Jahr schon 10 % der Beschäftigten Bildungsurlaub genommen haben.',
    )
  })
})

describe('the arbitration board (#1314)', () => {
  it('is known where the law of the day lets no request count as granted over it', () => {
    expect(educationLeaveKnowsArbitration('DE-BW', '2026-06-01')).toBe(true)
    // Before the version in the package, and in a state without such a board.
    expect(educationLeaveKnowsArbitration('DE-BW', '2021-06-30')).toBe(false)
    expect(educationLeaveKnowsArbitration('DE-NW', '2026-06-01')).toBe(false)
    expect(educationLeaveKnowsArbitration(null, '2026-06-01')).toBe(false)
  })
})
