import { describe, expect, it } from 'vitest'

import { scaledNumber } from './number.js'

describe('a number as somebody types it', () => {
  it.each([
    ['2,5', 2500],
    ['2.5', 2500],
    ['1.234', 1_234_000],
    ['1.234,5', 1_234_500],
    ['1.234.567', 1_234_567_000],
    // No thousand begins with a zero: a comma typed as a dot.
    ['0.096', 96],
    ['.250', 250],
    ['-0.250', -250],
    // As much as a column of the database holds, one more below zero than above.
    ['2147483,647', 2_147_483_647],
    ['-2147483,648', -2_147_483_648],
  ])('is read with its comma, its thousands and a dot that slipped in: %s', (typed, read) => {
    expect(scaledNumber(typed, 3)).toBe(read)
  })

  it.each([
    '',
    '.',
    'zwölf',
    '1,2,3',
    '0,0961',
    // Dots that part no thousands.
    '1.2.3',
    '1,2.3',
    '1,2.',
    '12.34,5',
    '1234.567',
    '0.250,5',
    '2147483,648',
    '-2147483,649',
  ])('is none where it cannot be read: "%s"', (typed) => {
    expect(scaledNumber(typed, 3)).toBeNull()
  })
})
