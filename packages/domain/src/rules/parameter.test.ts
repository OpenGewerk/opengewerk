import { describe, expect, it } from 'vitest'

import { tenantParameterKeys, tenantParameterProblem, tenantParameterUnits } from './parameter.js'

/**
 * What the value of a setting has to be. Asked where a setting is stored, so
 * that no way in writes a value the screens would never send.
 */
describe('the value of a setting a business makes', () => {
  it('is a 1 or a 0 for everything that is a yes or a no', () => {
    const flags = tenantParameterKeys.filter((key) => tenantParameterUnits[key] === 'flag')

    // Four of the five settings there are. The list is not written out here,
    // so that a further yes or no is held to the same rule without a line.
    expect(flags.length).toBeGreaterThanOrEqual(4)

    for (const key of flags) {
      expect(tenantParameterProblem(key, 0)).toBeNull()
      expect(tenantParameterProblem(key, 1)).toBeNull()

      for (const value of [2, -1, 7]) {
        expect(tenantParameterProblem(key, value)).toBe(
          'Diese Einstellung ist an oder aus: der Wert ist 1 oder 0.',
        )
      }
    }
  })

  it('is the range a document may state for the payment term, with the sentence of the forms', () => {
    for (const days of [0, 14, 365]) {
      expect(tenantParameterProblem('invoice.payment_term_days', days)).toBeNull()
    }

    for (const days of [-1, 366]) {
      expect(tenantParameterProblem('invoice.payment_term_days', days)).toBe(
        'Das Zahlungsziel liegt zwischen 0 und 365 Tagen, 0 heißt sofort zahlbar.',
      )
    }
  })

  it('is a month, a quarter or none for the VAT return in advance, and an amount for its prepayment', () => {
    for (const months of [0, 1, 3]) {
      expect(tenantParameterProblem('vat_return.months', months)).toBeNull()
    }

    for (const months of [2, 12, -1]) {
      expect(tenantParameterProblem('vat_return.months', months)).toContain('1, 3 oder 0')
    }

    expect(tenantParameterProblem('vat_return.special_prepayment_cents', 114_000)).toBeNull()
    expect(tenantParameterProblem('vat_return.special_prepayment_cents', -1)).toContain('ab null')
  })

  it('is a percentage, a time of the night or an amount for what is paid on top of the wage', () => {
    for (const [key, value] of [
      ['wage.night_basis_points', 2_500],
      ['wage.night_from_minute', 720],
      ['wage.night_from_minute', 1_439],
      ['wage.night_until_minute', 119],
      ['wage.night_until_minute', 180],
      ['wage.night_until_minute', 720],
      ['wage.away_day_cents', 1_400],
      ['wage.only_highest', 1],
      ['wage.eves', 0],
    ] as const) {
      expect(tenantParameterProblem(key, value)).toBeNull()
    }

    for (const [key, value, problem] of [
      ['wage.night_basis_points', 60_000, 'zwischen 0 und 500 %'],
      ['wage.night_from_minute', 719, 'beginnt zwischen 12:00 und 23:59 Uhr'],
      ['wage.night_until_minute', 120, 'nicht zwischen 2:00 und 3:00 Uhr'],
      ['wage.night_until_minute', 721, 'spätestens um 12:00 Uhr'],
      ['wage.away_day_cents', 200_000, 'höchstens 1.000 € am Tag'],
    ] as const) {
      expect(tenantParameterProblem(key, value)).toContain(problem)
    }

    // One or the other, not a share.
    expect(tenantParameterProblem('wage.only_highest', 2)).not.toBeNull()
    expect(tenantParameterProblem('wage.eves', 2)).not.toBeNull()
  })
})
