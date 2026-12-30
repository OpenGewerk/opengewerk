import { describe, expect, it } from 'vitest'

import {
  defaultLetterPaperLayout,
  followingPagesTopProblem,
  footerRaiseProblem,
  ibanIsValid,
  type LetterPaperLayout,
  letterPaperLayoutProblem,
  sameLetterPaperLayout,
} from './letterhead.js'

/**
 * The IBAN is the one field of a letterhead where a typing error costs money:
 * it is printed on every invoice, and a customer who pays into a wrong
 * account has paid. The check digits catch every single wrong character and
 * every swap of two neighbours, which is what this holds on to.
 */
describe('an IBAN', () => {
  it('adds up when it is right, however it is spaced', () => {
    expect(ibanIsValid('DE89370400440532013000')).toBe(true)
    expect(ibanIsValid('DE89 3704 0044 0532 0130 00')).toBe(true)
    expect(ibanIsValid('de89 3704 0044 0532 0130 00')).toBe(true)
    // Austria, shorter, and it has to work all the same.
    expect(ibanIsValid('AT61 1904 3002 3457 3201')).toBe(true)
  })

  it('does not add up with a single character wrong', () => {
    expect(ibanIsValid('DE89 3704 0044 0532 0130 01')).toBe(false)
  })

  it('does not add up with two neighbours swapped', () => {
    expect(ibanIsValid('DE89 3704 0044 0532 0103 00')).toBe(false)
  })

  it('does not add up with a zero too many, which the check digits let pass', () => {
    expect(ibanIsValid('DE02 1203 0000 0000 2020 51')).toBe(true)
    expect(ibanIsValid('DE02 0120 3000 0000 0202 051')).toBe(false)
    // A country whose length is not known here goes by the check digits.
    expect(ibanIsValid('SA03 8000 0000 6080 1016 7519')).toBe(true)
  })

  it('is refused when it is not shaped like one at all', () => {
    expect(ibanIsValid('')).toBe(false)
    expect(ibanIsValid('DE89')).toBe(false)
    expect(ibanIsValid('Kontonummer 12345')).toBe(false)
  })
})

/** The room a letter paper leaves at the top of the following pages (#1411). */
describe('the room at the top of the following pages', () => {
  it('is a whole number of millimetres from 15 to 80', () => {
    for (const fine of [15, 45, 80]) {
      expect(followingPagesTopProblem(fine)).toBeNull()
    }

    for (const refused of [14, 81, 45.5, Number.NaN, '45', null, undefined]) {
      expect(followingPagesTopProblem(refused)).toContain('zwischen 15 und 80 mm')
    }
  })
})

/** How much further up the footer stands on a letter paper (#1411). */
describe('the height of the footer', () => {
  it('is a whole number of millimetres from 0 to 20', () => {
    for (const fine of [0, 8, 20]) {
      expect(footerRaiseProblem(fine)).toBeNull()
    }

    for (const refused of [-1, 21, 4.5, Number.NaN, 'viel', '', '8', null, undefined, true]) {
      expect(footerRaiseProblem(refused)).toContain('0 bis 20 mm')
    }
  })
})

describe('the layout of a letter paper', () => {
  const layout: LetterPaperLayout = {
    version: 1,
    pages: 'first',
    followingPagesTopMm: 52,
    senderLine: false,
    footerRaiseMm: 8,
  }

  it('prints on every page, with the sender and the footer at its place, until told otherwise', () => {
    expect(defaultLetterPaperLayout).toEqual({
      version: 1,
      pages: 'all',
      followingPagesTopMm: 45,
      senderLine: true,
      footerRaiseMm: 0,
    })
    expect(letterPaperLayoutProblem(defaultLetterPaperLayout)).toBeNull()
    expect(letterPaperLayoutProblem(layout)).toBeNull()
  })

  it.each([
    ['version', [2, '1', null], 'Fassung'],
    ['pages', ['last', '', null, 1], 'allen Seiten oder nur auf Seite 1'],
    ['followingPagesTopMm', [14, 81, '45', null], 'zwischen 15 und 80 mm'],
    ['senderLine', ['nein', 'true', 1, null], 'Absenderzeile'],
    ['footerRaiseMm', [-1, 21, 4.5, 'viel', null, true], '0 bis 20 mm'],
  ] as const)(
    'is refused with a sentence when %s is wrong or missing',
    (field, wrong, sentence) => {
      const { [field]: _, ...without } = layout

      expect(letterPaperLayoutProblem(without)).toContain(sentence)

      for (const value of wrong) {
        expect(letterPaperLayoutProblem({ ...layout, [field]: value })).toContain(sentence)
      }
    },
  )

  it('is refused when it is no layout at all', () => {
    for (const refused of [null, undefined, 'viel', 45, [], {}]) {
      expect(letterPaperLayoutProblem(refused)).toContain('Einstellungen des Briefpapiers')
    }
  })

  it('is the same whatever the order of its fields, and another with any one of them changed', () => {
    const turned = Object.fromEntries(Object.entries(layout).reverse()) as unknown as typeof layout

    expect(sameLetterPaperLayout(layout, turned)).toBe(true)

    for (const change of [
      { pages: 'all' },
      { followingPagesTopMm: 53 },
      { senderLine: true },
      { footerRaiseMm: 9 },
    ] as const) {
      expect(sameLetterPaperLayout(layout, { ...layout, ...change })).toBe(false)
    }
  })
})
