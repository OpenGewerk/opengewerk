import { describe, expect, it } from 'vitest'

import { csvCell, inCsv } from './csv.js'

/** A cell of a CSV file is text to a table program, and never a formula. */

describe('a cell of a CSV file', () => {
  it('takes a name that begins like a formula as text', () => {
    expect(['=HYPERLINK("x")', '+49 621', '-Rabatt', '@SUM(A1)', '\tFrei'].map(csvCell)).toEqual([
      '\'=HYPERLINK("x")',
      "'+49 621",
      "'-Rabatt",
      "'@SUM(A1)",
      "'\tFrei",
    ])
  })

  it('leaves an amount a number, a minus in front included', () => {
    expect([inCsv(-1_250), inCsv(0), 'Spenden', '2380'].map(csvCell)).toEqual([
      '-12,50',
      '0,00',
      'Spenden',
      '2380',
    ])
  })
})
