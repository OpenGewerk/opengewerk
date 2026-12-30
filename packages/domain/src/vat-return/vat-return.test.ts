import { describe, expect, it } from 'vitest'

import { type VatPeriodAmounts, vatFormOf, vatFormYears, vatReturnOf } from './vat-return.js'

const nothing: VatPeriodAmounts = {
  turnover: {},
  outputTaxCents: 0,
  roundedTaxes: 0,
  recipient: { netCents: 0, taxCents: 0 },
  inputTaxCents: 0,
  recipientInputTaxCents: 0,
  specialPrepaymentCents: 0,
  service: { netCents: 0, taxCents: 0 },
  acquired: { standard: 0, reduced: 0, zero: 0 },
  acquiredInputTaxCents: 0,
  importInputTaxCents: 0,
  unplaced: {},
}
const form = vatFormOf(2026)

if (form === null) {
  throw new Error('The form of 2026 is on board.')
}

const returned = (amounts: Partial<VatPeriodAmounts>) =>
  vatReturnOf(form, { ...nothing, ...amounts })
const fields = (amounts: Partial<VatPeriodAmounts>) =>
  Object.fromEntries(
    returned(amounts).lines.flatMap((line) => [
      ...(line.baseField === null ? [] : [[line.baseField, line.baseEuros]]),
      ...(line.taxField === null ? [] : [[line.taxField, line.taxCents]]),
    ]),
  ) as Record<string, number>

describe('the forms on board', () => {
  it.each(vatFormYears)(
    'number every field of %i once, line by line, with their source',
    (year) => {
      const { fields: all, sections, source, url } = vatFormOf(year) ?? form
      const codes = all.flatMap((field) => [field.base, field.tax]).filter((code) => code !== null)
      const lines = all.map((field) => field.line)

      expect(new Set(codes).size).toBe(codes.length)
      expect(lines).toEqual([...lines].sort((left, right) => left - right))
      expect(new Set(all.map((field) => field.section))).toEqual(
        new Set(sections.map((section) => section.key)),
      )
      expect(source).toMatch(/^BMF, Schreiben vom \d{2}\.\d{2}\.\d{4}/)
      expect(url).toMatch(/^https:\/\/www\.bundesfinanzministerium\.de\//)
    },
  )

  it('are not stretched over a year whose form nobody has read', () => {
    expect(vatFormOf(2025)).toBeNull()
    expect(vatFormOf(2027)).toBeNull()
  })
})

describe('the VAT return of a period', () => {
  it.each([
    ['turnover_standard', '81'],
    ['turnover_reduced', '86'],
    ['turnover_zero', '87'],
    ['reverse_charge_supplier', '60'],
    ['small_business', '48'],
  ] as const)('puts %s into field %s and no other', (group, field) => {
    expect(fields({ turnover: { [group]: 123_456 } })).toEqual({ [field]: 1_234 })
  })

  it('puts the work under section 13b into its base, its tax and the input tax of its own', () => {
    expect(
      fields({
        recipient: { netCents: 185_000, taxCents: 35_150 },
        recipientInputTaxCents: 35_150,
      }),
    ).toEqual({ 84: 1_850, 85: 35_150, 67: 35_150 })
    // Owed and deducted at once, nothing is left to pay.
    expect(
      returned({
        recipient: { netCents: 185_000, taxCents: 35_150 },
        recipientInputTaxCents: 35_150,
      }).payableCents,
    ).toBe(0)
  })

  it('puts goods and services from the EU into lines of their own (#1325)', () => {
    expect(
      fields({
        acquired: { standard: 100_050, reduced: 20_000, zero: 0 },
        acquiredInputTaxCents: 20_410,
        service: { netCents: 5_900, taxCents: 1_121 },
        recipientInputTaxCents: 1_121,
      }),
    ).toEqual({ 89: 1_000, 93: 200, 61: 20_410, 46: 59, 47: 1_121, 67: 1_121 })
    // At the zero rate of section 12 (3) UStG only the base, in line 27 (#1347).
    expect(fields({ acquired: { standard: 0, reduced: 0, zero: 30_050 } })).toEqual({ 90: 300 })
    // The tax comes from whole euros and the deduction from the cent: 10 cents come back.
    expect(
      returned({
        acquired: { standard: 100_050, reduced: 20_000, zero: 0 },
        acquiredInputTaxCents: 20_410,
      }).payableCents,
    ).toBe(19_000 + 1_400 - 20_410)
  })

  it('puts the tax on imports into field 62, which lessens what is to be paid (#1473)', () => {
    expect(fields({ importInputTaxCents: 12_345 })).toEqual({ 62: 12_345 })
    expect(returned({ importInputTaxCents: 12_345 }).payableCents).toBe(-12_345)
  })

  it('works the tax out of whole euros, and takes the input tax off to the cent', () => {
    const { outputTaxCents, inputTaxCents, dueCents, payableCents, lines } = returned({
      turnover: { turnover_standard: 1_000_099, turnover_reduced: 50_050, turnover_zero: 900_000 },
      outputTaxCents: 190_019 + 3_504,
      inputTaxCents: 45_678,
    })

    // 10.000 € at 19 % and 500 € at 7 %.
    expect(lines.map((line) => [line.line, line.taxCents])).toEqual([
      [13, 190_000],
      [14, 3_500],
      [15, 0],
      [38, 45_678],
    ])
    expect([outputTaxCents, inputTaxCents, dueCents, payableCents]).toEqual([
      193_500, 45_678, 147_822, 147_822,
    ])
  })

  it('drops the cents of an amount taken back as well, and gives money back', () => {
    const { lines, payableCents } = returned({
      turnover: { turnover_standard: -10_050 },
      inputTaxCents: 1_000,
    })

    expect(lines[0]?.baseEuros).toBe(-100)
    expect(payableCents).toBe(-1_900 - 1_000)
  })

  it('sets the special prepayment off at the end', () => {
    const december = returned({
      turnover: { turnover_standard: 1_000_000 },
      outputTaxCents: 190_000,
      specialPrepaymentCents: 50_000,
    })

    expect([december.dueCents, december.payableCents]).toEqual([190_000, 140_000])
    expect(december.lines.at(-1)).toMatchObject({ line: 49, taxField: '39', taxCents: 50_000 })
  })

  it('tells a difference to the journal that rounding does not explain', () => {
    const at = (outputTaxCents: number, roundedTaxes = 0, reduced = 0) =>
      returned({
        turnover: { turnover_standard: 1_000_099, turnover_reduced: reduced },
        outputTaxCents,
        roundedTaxes,
      })

    expect(at(190_019)).toMatchObject({ roundingCents: 19, differs: false })
    // A rate nobody billed at drops no cents, and so explains none.
    expect(at(190_020)).toMatchObject({ roundingCents: 20, differs: true })
    expect(at(190_026, 0, 99)).toMatchObject({ roundingCents: 26, differs: false })
    expect(at(190_027, 0, 99)).toMatchObject({ roundingCents: 27, differs: true })
    expect(at(189_900)).toMatchObject({ roundingCents: -100, differs: true })
    // Sixty invoices each rounded their tax: half a cent each adds up.
    expect(at(190_056, 60)).toMatchObject({ roundingCents: 56, differs: false })
    expect(at(190_080, 60)).toMatchObject({ roundingCents: 80, differs: true })
  })

  it('names what it has no place for instead of leaving it out', () => {
    expect(returned({ unplaced: { intra_community_acquisition: 5_000 } }).unplaced).toEqual({
      intra_community_acquisition: 5_000,
    })
  })
})
