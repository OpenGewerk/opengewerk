import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import {
  isVatReturnRhythm,
  specialPrepaymentOf,
  vatPeriodDays,
  vatPeriodFrom,
  vatPeriodKey,
  vatPeriodLabel,
  vatPeriodMonths,
  vatPeriodsOf,
  type VatReturnPeriod,
  vatReturnDueOn,
} from './period.js'

const month = (year: number, first: number): VatReturnPeriod => ({ year, month: first, months: 1 })
const quarter = (year: number, number: number): VatReturnPeriod => ({
  year,
  month: number * 3 - 2,
  months: 3,
})
const never = () => false

describe('the periods of a year', () => {
  it.each([1, 3] as const)('cover it without a gap, %i months each', (months) => {
    const periods = vatPeriodsOf(2028, months)

    expect(periods).toHaveLength(12 / months)
    expect(vatPeriodDays(periods[0] as VatReturnPeriod).from).toBe('2028-01-01')
    expect(vatPeriodDays(periods.at(-1) as VatReturnPeriod).until).toBe('2028-12-31')

    for (const [index, period] of periods.entries()) {
      const next = periods[index + 1]

      if (next !== undefined) {
        const after = new Date(`${vatPeriodDays(period).until}T00:00:00Z`)

        after.setUTCDate(after.getUTCDate() + 1)
        expect(vatPeriodDays(next).from).toBe(after.toISOString().slice(0, 10))
      }

      expect(vatPeriodFrom(vatPeriodKey(period))).toEqual(period)
    }
  })

  it('are named as the form names them', () => {
    expect(vatPeriodLabel(month(2026, 3))).toBe('März 2026')
    expect(vatPeriodLabel(quarter(2026, 4))).toBe('IV. Kalendervierteljahr 2026')
    expect(vatPeriodKey(quarter(2026, 4))).toBe('2026-Q4')
    expect(vatPeriodMonths(quarter(2026, 2))).toEqual([
      { year: 2026, month: 4 },
      { year: 2026, month: 5 },
      { year: 2026, month: 6 },
    ])
  })

  it.each(['2026', '2026-13', '2026-00', '2026-Q5', '26-01', '2026-1', 'x'])(
    'are not read from %s',
    (key) => {
      expect(vatPeriodFrom(key)).toBeNull()
    },
  )

  it('are a month, a quarter or none', () => {
    expect([0, 1, 3].every(isVatReturnRhythm)).toBe(true)
    expect([2, 12, null, undefined].some(isVatReturnRhythm)).toBe(false)
  })
})

describe('the last day to return the tax', () => {
  it('is the tenth after the period, and a month later with the extension', () => {
    expect(vatReturnDueOn(month(2026, 2), false, never)).toBe('2026-03-10')
    expect(vatReturnDueOn(month(2026, 2), true, never)).toBe('2026-04-10')
    expect(vatReturnDueOn(quarter(2026, 2), false, never)).toBe('2026-07-10')
  })

  it('crosses the year', () => {
    expect(vatReturnDueOn(month(2025, 12), false, never)).toBe('2026-01-12')
    expect(vatReturnDueOn(month(2025, 12), true, never)).toBe('2026-02-10')
    expect(vatReturnDueOn(month(2025, 11), true, never)).toBe('2026-01-12')
  })

  it('is the next working day where it falls on a weekend or a holiday', () => {
    // The 10th of May 2026 is a Sunday.
    expect(vatReturnDueOn(month(2026, 4), false, never)).toBe('2026-05-11')
    expect(vatReturnDueOn(month(2026, 4), false, (day) => day === ('2026-05-11' as IsoDate))).toBe(
      '2026-05-12',
    )
  })
})

describe('the special prepayment', () => {
  it('is an eleventh of what was paid in advance the year before, in whole euros', () => {
    expect(specialPrepaymentOf(1_100_000)).toBe(100_000)
    expect(specialPrepaymentOf(1_234_567)).toBe(112_200)
    expect(specialPrepaymentOf(1_099)).toBe(0)
  })

  it('is none where the year before brought money back', () => {
    expect(specialPrepaymentOf(0)).toBe(0)
    expect(specialPrepaymentOf(-500_000)).toBe(0)
  })
})
