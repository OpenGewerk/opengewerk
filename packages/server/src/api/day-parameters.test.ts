import { describe, expect, it } from 'vitest'

import { dayIn, stretchIn } from './day-parameters.js'

const refusal = 'Von und bis sind Tage, geschrieben 2026-10-03, bis nicht vor von.'

describe('a day in the address of a request', () => {
  it('is the day it names', () => {
    expect(dayIn('2026-10-03')).toBe('2026-10-03')
  })

  it.each([
    ['nothing', undefined],
    ['an empty one', ''],
    ['one given twice', ['2026-10-03', '2026-10-04']],
    ['one given twice, the same', ['2026-10-03', '2026-10-03']],
    ['a list with a single one', ['2026-10-03']],
    ['an object', { from: '2026-10-03' }],
    ['a day there is not', '2026-02-30'],
    ['a moment', '2026-10-03T00:00:00Z'],
  ])('is none for %s', (_, parameter) => {
    expect(dayIn(parameter)).toBeNull()
  })
})

describe('a stretch of days in the address of a request', () => {
  it('goes from one day to another, or is a single one', () => {
    expect(stretchIn('2026-10-03', '2026-10-05')).toEqual({ from: '2026-10-03', to: '2026-10-05' })
    expect(stretchIn('2026-10-03', '2026-10-03')).toEqual({ from: '2026-10-03', to: '2026-10-03' })
  })

  it.each([
    ['without its first day', undefined, '2026-10-05'],
    ['without its last day', '2026-10-03', undefined],
    ['with a day given twice', ['2026-10-03', '2026-10-04'], '2026-10-05'],
    ['that ends before it begins', '2026-10-05', '2026-10-03'],
  ])('is refused %s', (_, from, to) => {
    expect(() => stretchIn(from, to)).toThrow(refusal)
  })
})
