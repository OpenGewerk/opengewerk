import { describe, expect, it } from 'vitest'

import postalCodes from './state-law/postal-codes.json' with { type: 'json' }
import { RuleError } from './rule.js'
import { federalStateOfPostalCode, postalCodeTablesOf } from './state-law.js'

describe('the state a postal code lies in', () => {
  it('answers by the area where the whole area lies in one state', () => {
    expect(federalStateOfPostalCode('50931')).toBe('DE-NW')
    expect(federalStateOfPostalCode('68535')).toBe('DE-BW')
    expect(federalStateOfPostalCode('10115')).toBe('DE-BE')
    expect(federalStateOfPostalCode('80331')).toBe('DE-BY')
    expect(federalStateOfPostalCode('01067')).toBe('DE-SN')
  })

  it('answers by the code in an area that reaches over a border', () => {
    const [code, state] = Object.entries(postalCodes.codes)[0] ?? []

    expect(code).toBeDefined()
    expect(
      postalCodes.prefixes[(code ?? '').slice(0, 3) as keyof typeof postalCodes.prefixes],
    ).toBeUndefined()
    expect(federalStateOfPostalCode(code)).toBe(state)
  })

  it('answers nothing for a code of a mixed area that the table does not name', () => {
    const mixed = Object.keys(postalCodes.codes)[0]?.slice(0, 3) ?? ''
    const named = new Set(Object.keys(postalCodes.codes))
    const unnamed = Array.from(
      { length: 100 },
      (_, index) => `${mixed}${String(index).padStart(2, '0')}`,
    ).find((code) => !named.has(code))

    expect(unnamed).toBeDefined()
    expect(federalStateOfPostalCode(unnamed)).toBeNull()
  })

  it('answers by the area for a code GeoNames files under a large recipient elsewhere', () => {
    // GeoNames files 12678, a Berlin code, under a firm in Hesse.
    expect(federalStateOfPostalCode('12678')).toBe('DE-BE')
  })

  it('names no code on its own that GeoNames places nowhere', () => {
    // A chamber in North Rhine-Westphalia under 03075 Cottbus, a service centre
    // in Berlin under 60647 Frankfurt am Main: both have no located row.
    expect(federalStateOfPostalCode('03075')).toBeNull()
    expect(federalStateOfPostalCode('60647')).toBeNull()
    expect(federalStateOfPostalCode('03046')).toBe('DE-BB')
  })

  it('answers nothing for a code that reaches over the border of a city state', () => {
    // GeoNames files 22113 wholly under Schleswig-Holstein, Billstedt included.
    expect(federalStateOfPostalCode('22113')).toBeNull()
    expect(federalStateOfPostalCode('22111')).toBe('DE-HH')
  })

  it('answers nothing for a code with a part in another state that the source does not list', () => {
    // Igelsbach in Hesse under 69412 Eberbach, Kirschfurt in Bavaria under 97896 Freudenberg.
    expect(federalStateOfPostalCode('69412')).toBeNull()
    expect(federalStateOfPostalCode('97896')).toBeNull()
    expect(federalStateOfPostalCode('97877')).toBe('DE-BW')
  })

  it('answers nothing for what is not five digits, and reads past spaces', () => {
    expect(federalStateOfPostalCode(null)).toBeNull()
    expect(federalStateOfPostalCode('')).toBeNull()
    expect(federalStateOfPostalCode('5093')).toBeNull()
    expect(federalStateOfPostalCode('509310')).toBeNull()
    expect(federalStateOfPostalCode('A-1010')).toBeNull()
    expect(federalStateOfPostalCode(' 50931 ')).toBe('DE-NW')
  })

  it('names the source of the data', () => {
    expect(postalCodes.note).toContain('GeoNames (geonames.org), CC BY 4.0')
  })
})

describe('a table of postal codes is refused when it is wrong', () => {
  const base = { package: 'postal-codes', note: '', researched: '2026-12-15' }

  it('refuses a state that does not exist', () => {
    expect(() => postalCodeTablesOf({ ...base, prefixes: { '509': 'DE-XX' }, codes: {} })).toThrow(
      RuleError,
    )
  })

  it('refuses an area or a code of the wrong length', () => {
    expect(() => postalCodeTablesOf({ ...base, prefixes: { '5093': 'DE-NW' }, codes: {} })).toThrow(
      RuleError,
    )
    expect(() => postalCodeTablesOf({ ...base, prefixes: {}, codes: { '5093': 'DE-NW' } })).toThrow(
      RuleError,
    )
  })

  it('refuses a code listed on its own in an area of one state', () => {
    expect(() =>
      postalCodeTablesOf({ ...base, prefixes: { '509': 'DE-NW' }, codes: { '50931': 'DE-RP' } }),
    ).toThrow(RuleError)
    expect(() =>
      postalCodeTablesOf({ ...base, prefixes: { '509': 'DE-NW' }, codes: { '51931': 'DE-RP' } }),
    ).not.toThrow()
  })
})
