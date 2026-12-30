import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import { taxTreatments } from '../model/document.js'
import { vatRates } from '../rules/tax.js'
import {
  accountFor,
  accountPurposes,
  type AccountPurpose,
  automaticOf,
  type AutomaticTax,
  automaticTaxes,
  chartData,
  ChartError,
  charts,
  ownAccountProblem,
  placementOf,
  rangeOf,
  revenuePurposes,
  taxGroupOf,
  taxGroups,
  taxKeyOf,
  taxKeys,
} from './chart.js'

/** A day in each year the data covers, and the turn of the year in between. */
const days: readonly IsoDate[] = [
  '2024-01-01',
  '2024-12-31',
  '2025-01-01',
  '2026-11-28',
  '2031-06-30',
] as IsoDate[]

describe('the tax groups', () => {
  it('cover every rate and treatment a document line can have', () => {
    for (const rate of vatRates) {
      for (const treatment of taxTreatments) {
        expect(taxGroups).toContain(taxGroupOf(rate, treatment))
      }
    }

    expect(taxGroupOf('standard', 'small_business')).toBe('small_business')
    expect(taxGroupOf('zero', 'reverse_charge')).toBe('reverse_charge')
    expect(taxGroupOf('zero', 'standard')).toBe('zero_rate')
  })

  it('have a revenue account that carries the tax by itself, so that a booking to it takes no key, in both charts on every day', () => {
    for (const chart of charts) {
      for (const group of taxGroups) {
        for (const day of days) {
          const account = accountFor(chart, revenuePurposes[group], day)

          expect(account.number).toMatch(/^[0-9]{4}$/)
          // Either the account books the tax by itself, or the group has none to book
          // (the small business until 2024, on 8195 and 4185 without an automatic).
          expect(
            account.automatic !== null || taxKeys[group] === null,
            `${chart} ${group} ${day}`,
          ).toBe(true)
          expect(taxKeyOf(chart, account.number, group, day)).toBeNull()
        }
      }
    }
  })

  it('give a key only to a booking to an account without an automatic', () => {
    const day = '2026-11-28' as IsoDate

    expect(taxKeyOf('skr03', '8200', 'standard_rate', day)).toBe('3')
    expect(taxKeyOf('skr03', '8200', 'reduced_rate', day)).toBe('2')
    expect(taxKeyOf('skr04', '4200', 'standard_rate', day)).toBe('3')
    expect(taxKeyOf('skr03', '8400', 'standard_rate', day)).toBeNull()
    expect(taxKeyOf('skr03', '8401', 'standard_rate', day)).toBeNull()
    expect(taxKeyOf('skr04', '4300', 'reduced_rate', day)).toBeNull()
    expect(taxKeyOf('skr03', '8200', 'tax_free', day)).toBeNull()
    // Output tax only on revenue: a carryforward in class 9 computes none.
    expect(taxKeyOf('skr03', '9001', 'standard_rate', day)).toBeNull()
    expect(taxKeyOf('skr04', '9001', 'standard_rate', day)).toBeNull()
    // Nor on revenue the chart marks KU, such as benefits in kind without VAT.
    expect(taxKeyOf('skr03', '8614', 'standard_rate', day)).toBeNull()
    expect(taxKeyOf('skr04', '4949', 'standard_rate', day)).toBeNull()
    // Nor on revenue the chart marks V, where it allows input tax alone.
    expect(taxKeyOf('skr03', '2736', 'standard_rate', day)).toBeNull()
    expect(taxKeyOf('skr04', '4932', 'standard_rate', day)).toBeNull()
    expect(taxKeyOf('skr04', '4934', 'reduced_rate', day)).toBeNull()
    expect(Object.values(taxKeys).filter((key) => key !== null)).toEqual(['3', '2'])
  })

  it('put a revenue account where the profit statement and the VAT return expect it', () => {
    const expected: Readonly<Record<string, readonly [string | null, string | null]>> = {
      standard_rate: ['taxable_revenue', 'turnover_standard'],
      reduced_rate: ['taxable_revenue', 'turnover_reduced'],
      zero_rate: ['tax_free_revenue', 'turnover_zero'],
      reverse_charge: ['tax_free_revenue', 'reverse_charge_supplier'],
      tax_free: ['tax_free_revenue', 'tax_free'],
      small_business: ['small_business_revenue', null],
    }

    for (const chart of charts) {
      for (const group of taxGroups) {
        const day = '2026-11-28' as IsoDate
        const placement = placementOf(
          chart,
          accountFor(chart, revenuePurposes[group], day).number,
          day,
        )

        expect([placement.kind, placement.euer, placement.vat]).toEqual([
          'revenue',
          ...(expected[group] ?? []),
        ])
        expect(placement.bwa).toBe('revenue')
      }
    }
  })
})

describe('an account with a period', () => {
  it('holds its purpose only within it', () => {
    const smallBusiness = { skr03: ['8195', '8192'], skr04: ['4185', '4184'] } as const

    for (const chart of charts) {
      const [before, after] = smallBusiness[chart]

      expect(accountFor(chart, 'revenue_small_business', '2024-12-31' as IsoDate).number).toBe(
        before,
      )
      expect(accountFor(chart, 'revenue_small_business', '2025-01-01' as IsoDate).number).toBe(
        after,
      )
    }
  })

  it('gives its number no answer outside it, though an automatic range holds the number', () => {
    const before = '2024-12-31' as IsoDate

    expect(() => automaticOf('skr03', '8192', before)).toThrow(ChartError)
    expect(() => placementOf('skr04', '4184', before)).toThrow(ChartError)
    expect(() => placementOf('skr03', '8195', '2025-01-01' as IsoDate)).toThrow(ChartError)
    expect(automaticOf('skr03', '8192', '2025-01-01' as IsoDate)).toBe('output_small_business')
    expect(placementOf('skr04', '4184', '2025-01-01' as IsoDate).euer).toBe(
      'small_business_revenue',
    )
  })

  it('gives the automatic of a number from the year of its edition on, and before only for an account it ships', () => {
    const before = '2025-12-31' as IsoDate
    const from = '2026-01-01' as IsoDate

    // New in 2026, an own account among the automatic accounts, and one reserved since 2026.
    for (const [chart, number] of [
      ['skr03', '8198'],
      ['skr03', '8401'],
      ['skr04', '4133'],
      ['skr04', '4401'],
    ] as const) {
      expect(() => automaticOf(chart, number, before), `${chart} ${number}`).toThrow(ChartError)
      expect(automaticOf(chart, number, from), `${chart} ${number}`).toBe('output_standard')
    }

    // Reserved since 2026, with an automatic of its own until 2025, and a number without one.
    expect(() => automaticOf('skr03', '8196', before)).toThrow(ChartError)
    expect(automaticOf('skr03', '8196', from)).toBeNull()
    expect(() => taxKeyOf('skr03', '8200', 'standard_rate', before)).toThrow(ChartError)
    expect(taxKeyOf('skr03', '8200', 'standard_rate', from)).toBe('3')
    expect(automaticOf('skr03', '8400', '2024-06-30' as IsoDate)).toBe('output_standard')
    expect(placementOf('skr04', '4400', '2024-06-30' as IsoDate).vat).toBe('turnover_standard')

    for (const chart of charts) {
      for (const range of chartData(chart).automatic) {
        expect(range.validFrom, `${chart} ${range.from}`).toBe('2026-01-01')
      }
    }
  })

  it('answers nothing for what is not a number of four digits', () => {
    expect(() => automaticOf('skr03', '84005', '2026-11-28' as IsoDate)).toThrow(ChartError)
    expect(() => automaticOf('skr04', '440', '2026-11-28' as IsoDate)).toThrow(ChartError)
    expect(automaticOf('skr03', '8405', '2026-11-28' as IsoDate)).toBe('output_standard')
  })

  it('answers nothing before the data begins, instead of a guess', () => {
    expect(() => accountFor('skr03', 'bank', '2023-12-31' as IsoDate)).toThrow(ChartError)
    expect(() => placementOf('skr03', '8400', '2023-12-31' as IsoDate)).toThrow(ChartError)
    expect(() => placementOf('skr04', '4405', '2023-12-31' as IsoDate)).toThrow(ChartError)
  })

  it('leaves no purpose without an account and none with two, in either chart', () => {
    for (const chart of charts) {
      const { accounts } = chartData(chart)

      for (const purpose of accountPurposes) {
        const held = accounts.filter((account) => account.purpose === purpose)

        expect(held.length, `${chart} ${purpose}`).toBeGreaterThan(0)

        for (const day of days) {
          const on = held.filter(
            (account) =>
              account.validFrom <= day &&
              (account.validUntil === null || day <= account.validUntil),
          )

          expect(on, `${chart} ${purpose} ${day}`).toHaveLength(1)
        }
      }
    }
  })
})

describe('the ranges of a chart', () => {
  it('hold every four digit number exactly once', () => {
    for (const chart of charts) {
      const { ranges } = chartData(chart)
      let next = 0

      for (const range of ranges) {
        // Compared as text: "599" would sort after "0600" and take numbers of another range.
        expect(range.from, `${chart} ${range.from}`).toMatch(/^[0-9]{4}$/)
        expect(range.to, `${chart} ${range.to}`).toMatch(/^[0-9]{4}$/)
        expect(Number(range.from), `${chart} ${range.from}`).toBe(next)
        expect(Number(range.to)).toBeGreaterThanOrEqual(Number(range.from))
        next = Number(range.to) + 1
      }

      expect(next).toBe(10_000)
    }
  })

  it('place every account OpenGewerk books where its purpose belongs', () => {
    const expected: Partial<Record<AccountPurpose, readonly [string, string | null]>> = {
      cash: ['asset', null],
      bank: ['asset', null],
      receivables: ['asset', null],
      payables: ['liability', null],
      input_vat_reduced: ['asset', 'input_tax'],
      input_vat_standard: ['asset', 'input_tax'],
      output_vat_reduced: ['liability', 'vat_received'],
      output_vat_standard: ['liability', 'vat_received'],
      vat_prepayments: ['liability', 'vat_paid'],
      private_withdrawals: ['private', null],
      private_contributions: ['private', null],
      external_services: ['expense', 'external_services'],
      goods_reduced: ['expense', 'goods'],
      goods_standard: ['expense', 'goods'],
      bank_charges: ['expense', 'other_expenses'],
      interest_income: ['revenue', 'tax_free_revenue'],
      carryforward: ['carryforward', null],
    }

    for (const chart of charts) {
      for (const account of chartData(chart).accounts) {
        const wanted = expected[account.purpose]

        if (wanted !== undefined) {
          const placement = placementOf(chart, account.number, account.validFrom)

          expect([placement.kind, placement.euer], `${chart} ${account.number}`).toEqual(wanted)
        }
      }
    }
  })

  it('place the same tax or asset in both charts where the profit statement expects it', () => {
    const day = '2026-11-28' as IsoDate
    const pairs = [
      ['4320', '7610', 'trade_tax'],
      ['4855', '6260', 'low_value_assets'],
      ['2375', '7680', 'premises_other'],
      ['4681', '6691', 'meals'],
      ['4945', '6821', 'training'],
      ['4958', '6833', 'leasing'],
      ['4946', '6822', 'other_expenses'],
      ['8801', '6885', 'asset_disposals'],
      ['8807', '6884', 'asset_disposals'],
      ['2310', '6895', 'disposed_book_value'],
      ['4510', '7685', 'vehicle_tax_insurance'],
      // What the form of 2026 has a line of its own for (#341).
      ['4570', '6560', 'vehicle_leasing'],
      ['4530', '6530', 'vehicle_other'],
      ['4673', '6673', 'vehicle_other'],
      ['4590', '6590', 'private_vehicle_trips'],
      ['4680', '6690', 'commute_total'],
      ['4678', '6688', 'commute_deductible'],
      ['4679', '6689', null],
      ['4822', '6200', 'depreciation_intangible'],
      ['4830', '6220', 'depreciation_movable'],
      ['4832', '6222', 'depreciation_movable'],
      ['4831', '6221', 'depreciation_buildings'],
      ['4851', '6241', 'special_depreciation'],
      ['4853', '6243', 'investment_deduction_offset'],
      ['4862', '6264', 'pooled_assets'],
      ['4805', '6470', 'repairs'],
      ['4801', '6450', 'premises_other'],
      ['4806', '6495', 'it_costs'],
      ['4930', '6815', 'work_supplies'],
      ['4910', '6800', 'work_supplies'],
      ['4969', '6859', 'waste'],
      ['4730', '6740', 'packaging_transport'],
      ['4366', '6405', 'premises_other'],
      ['4212', '6312', 'second_household'],
      ['4215', '6315', 'rent'],
      // Stock and what was paid ahead on it count with their payment, as do the changes of the stock.
      ['3970', '1000', 'goods'],
      ['3980', '1140', 'goods'],
      ['1518', '1186', 'goods'],
      ['3960', '5885', 'goods'],
      ['3990', '5860', 'goods'],
      ['4892', '6278', 'goods'],
      ['4760', '6770', 'external_services'],
      ['4780', '6780', 'external_services'],
      ['4790', '6790', 'other_expenses'],
      ['8604', '4838', 'tax_free_revenue'],
      // Tax to and from the tax office, on whatever account it waited.
      ['1545', '1420', 'vat_paid'],
      ['1546', '1422', 'vat_paid'],
      ['1539', '1425', 'vat_paid'],
      ['1797', '3860', 'vat_paid'],
      // The reserves of the tax law have lines of their own.
      ['2342', '6922', 'reserves_added'],
      ['2727', '4927', 'reserves_released'],
      ['2729', '4929', 'reserves_released'],
      // No money moves with a write-up, a provision let go or a doubtful claim.
      ['2710', '4910', null],
      ['2730', '4920', null],
      ['2735', '4930', null],
      ['2450', '6920', null],
      ['2451', '6923', null],
      // The share of a partnership stands after the sum, in line 92.
      ['2618', '7008', null],
      // No invoice holds the tax of an acquisition or of section 13b (guide, line 58).
      ['1574', '1404', null],
      ['1577', '1407', null],
      ['1584', '1432', null],
      ['4660', '6650', 'personnel'],
      ['4654', '6644', 'entertainment_nondeductible'],
      ['4635', '6620', 'gifts_nondeductible'],
      ['4652', '6642', 'other_nondeductible'],
      ['4397', '6437', 'other_nondeductible'],
      ['2126', '7326', 'interest_assets'],
      ['2110', '7310', 'interest'],
      ['2105', '7308', 'other_nondeductible'],
      // Tax the business owes itself on a purchase is no income (guide to the form, line 58).
      ['1774', '3804', null],
      ['1789', '3840', 'vat_paid'],
      ['8921', '4645', 'private_vehicle_use'],
      ['8924', '4639', 'private_vehicle_use'],
      ['8922', '4646', 'other_withdrawals'],
      ['2751', '4861', 'tax_free_revenue'],
      ['2752', '4862', 'taxable_revenue'],
    ] as const

    for (const [skr03, skr04, euer] of pairs) {
      expect(placementOf('skr03', skr03, day).euer, skr03).toBe(euer)
      expect(placementOf('skr04', skr04, day).euer, skr04).toBe(euer)
    }
  })

  it('keep an account DATEV names alike in both charts in the same place in every report', () => {
    const day = '2026-11-28' as IsoDate
    // Each pair is one account in SKR03 and SKR04, found by its name in the chart.
    const pairs = [
      ['0930', '2980'],
      ['0988', '2968'],
      ['9950', '0080'],
      ['1573', '1436'],
      ['2281', '7641'],
      ['2283', '7643'],
      ['2310', '6895'],
      ['2315', '4855'],
      ['8801', '6885'],
      ['4139', '6440'],
      ['4856', '6245'],
      ['4859', '6249'],
      ['4681', '6691'],
      ['4963', '6838'],
      ['4964', '6837'],
      ['4971', '6879'],
      ['2660', '4840'],
      ['2661', '4847'],
      ['2666', '4843'],
      ['8853', '4869'],
      ['8320', '4320'],
      ['8336', '4336'],
      ['8590', '4940'],
      ['8611', '4947'],
      ['8614', '4949'],
      ['4946', '6822'],
      ['4949', '6824'],
      ['4958', '6833'],
    ] as const

    for (const [skr03, skr04] of pairs) {
      expect(placementOf('skr04', skr04, day), `${skr03} ${skr04}`).toEqual(
        placementOf('skr03', skr03, day),
      )
    }
  })

  it('give an own account among automatic accounts the place of its range in the VAT return', () => {
    const day = '2026-11-28' as IsoDate

    expect(placementOf('skr03', '8401', day).vat).toBe('turnover_standard')
    expect(placementOf('skr04', '4405', day).vat).toBe('turnover_standard')
    expect(placementOf('skr03', '3305', day).vat).toBe('input_tax')
    expect(placementOf('skr04', '4302', day).vat).toBe('turnover_reduced')
    expect(placementOf('skr03', '8411', day).vat).toBe('turnover_standard')
    expect(placementOf('skr04', '4415', day).vat).toBe('turnover_standard')
    expect(placementOf('skr03', '8420', day).vat).toBeNull()
  })

  it('hold each number in one automatic range at most, with a tax OpenGewerk knows', () => {
    for (const chart of charts) {
      const sorted = [...chartData(chart).automatic].sort((a, b) => a.from.localeCompare(b.from))

      sorted.forEach((range, index) => {
        expect(automaticTaxes, `${chart} ${range.from}`).toContain(range.tax)
        expect(range.to >= range.from, `${chart} ${range.from}`).toBe(true)

        const before = sorted[index - 1]

        if (before !== undefined) {
          expect(range.from > before.to, `${chart} ${before.from} ${range.from}`).toBe(true)
        }
      })
    }
  })

  it('carry the automatic of accounts the chart marks, checked by number rather than from the data', () => {
    const day = '2026-11-28' as IsoDate
    const expected = {
      skr03: {
        '3130': 'input_reverse_charge',
        '3717': 'input_acquisition',
        '3718': 'input_acquisition',
        '3736': 'input_standard',
        '3738': 'input_standard',
        '3741': 'input_acquisition',
        '3751': 'input_reduced',
        '3754': 'input_reduced',
        '3761': 'input_standard',
        '3784': 'input_reduced',
        '8160': 'output_tax_free',
        '8165': 'output_tax_free',
        '8613': 'output_standard',
        '8627': 'output_tax_free',
        '8632': 'output_reduced',
        '8643': 'output_standard',
        '8730': 'unplaced',
        '8917': 'output_reduced',
      },
      skr04: {
        '4130': 'output_tax_free',
        '4133': 'output_standard',
        '4704': 'output_tax_free',
        '4706': 'output_tax_free',
        '4730': 'unplaced',
        '5717': 'input_acquisition',
        '5718': 'input_acquisition',
        '5721': 'input_standard',
        '5751': 'input_reduced',
        '5754': 'input_reduced',
        '5784': 'input_reduced',
        '5791': 'input_standard',
      },
    } as const

    for (const chart of charts) {
      for (const [number, tax] of Object.entries(expected[chart])) {
        expect(automaticOf(chart, number, day), `${chart} ${number}`).toBe(tax)
      }
    }
  })

  it('place every automatic of both charts in the VAT return, or leave it unplaced', () => {
    const day = '2026-11-28' as IsoDate
    const pairs = [
      ['2752', '4862', 'turnover_standard'],
      ['8198', '4133', 'turnover_standard'],
      ['8340', '4340', 'turnover_other_rates'],
      ['8336', '4336', 'not_taxable'],
      ['8338', '4338', 'not_taxable'],
      ['8125', '4125', 'tax_free'],
      ['8335', '4335', 'reverse_charge_supplier'],
      ['1518', '1186', 'input_tax'],
      ['3505', '5505', 'input_tax'],
      ['3425', '5425', 'intra_community_acquisition'],
      // The last purchaser in a triangular transaction states the tax under 69
      // and deducts it under 66, not as an acquisition: no group until #342.
      ['3553', '5553', null],
      ['3089', '5189', null],
      ['3120', '5920', 'reverse_charge_recipient'],
      ['3730', '5730', null],
      ['3560', '5560', null],
    ] as const

    for (const [skr03, skr04, vat] of pairs) {
      expect(placementOf('skr03', skr03, day).vat, skr03).toBe(vat)
      expect(placementOf('skr04', skr04, day).vat, skr04).toBe(vat)
    }
  })

  it('split the revenue by the tax status of the accounts in it', () => {
    const day = '2026-11-28' as IsoDate
    const samples = [
      ['skr03', '8310', 'taxable_revenue'],
      ['skr03', '8320', 'tax_free_revenue'],
      ['skr03', '8331', 'tax_free_revenue'],
      ['skr03', '8335', 'tax_free_revenue'],
      ['skr03', '8514', 'tax_free_revenue'],
      ['skr03', '8519', 'taxable_revenue'],
      ['skr03', '8590', 'taxable_revenue'],
      ['skr03', '8614', 'tax_free_revenue'],
      ['skr03', '8707', 'small_business_revenue'],
      ['skr03', '8950', 'tax_free_revenue'],
      ['skr03', '8196', 'taxable_revenue'],
      ['skr04', '4186', 'taxable_revenue'],
      ['skr04', '4690', 'tax_free_revenue'],
      ['skr04', '4133', 'taxable_revenue'],
      ['skr04', '4134', 'taxable_revenue'],
      ['skr04', '4135', 'tax_free_revenue'],
      ['skr04', '4136', 'taxable_revenue'],
      ['skr04', '4320', 'tax_free_revenue'],
      ['skr04', '4335', 'tax_free_revenue'],
      ['skr04', '4940', 'taxable_revenue'],
      ['skr04', '4949', 'tax_free_revenue'],
      ['skr04', '4707', 'small_business_revenue'],
    ] as const

    for (const [chart, number, euer] of samples) {
      expect(placementOf(chart, number, day).euer, `${chart} ${number}`).toBe(euer)
    }
  })

  it('give every revenue account with an automatic the status its tax has in the profit statement', () => {
    const day = '2026-11-28' as IsoDate
    const revenue: readonly (string | null)[] = [
      'taxable_revenue',
      'tax_free_revenue',
      'small_business_revenue',
    ]
    const statusOfTax: Partial<Record<AutomaticTax, string>> = {
      output_standard: 'taxable_revenue',
      output_reduced: 'taxable_revenue',
      // Line 16 of the form takes the 0 % of section 12 (3) UStG, line 15 says so.
      output_zero: 'tax_free_revenue',
      output_other_rate: 'taxable_revenue',
      output_reverse_charge: 'tax_free_revenue',
      output_tax_free: 'tax_free_revenue',
      output_not_taxable: 'tax_free_revenue',
      output_small_business: 'small_business_revenue',
    }
    // Revenue the profit statement lists apart from the turnover, whatever its tax.
    const apart: readonly (string | null)[] = [
      'asset_disposals',
      'other_withdrawals',
      'private_vehicle_use',
    ]
    let checked = 0

    for (const chart of charts) {
      for (const range of chartData(chart).automatic) {
        const wanted = statusOfTax[range.tax]

        for (let number = Number(range.from); number <= Number(range.to); number += 1) {
          const placement = placementOf(chart, String(number).padStart(4, '0'), day)

          if (wanted !== undefined && placement.kind === 'revenue') {
            const at = `${chart} ${String(number)}`

            expect(revenue.includes(placement.euer) || apart.includes(placement.euer), at).toBe(
              true,
            )

            if (revenue.includes(placement.euer)) {
              expect(placement.euer, at).toBe(wanted)
            }

            checked += 1
          }
        }
      }
    }

    expect(checked).toBeGreaterThan(100)
  })

  it('hold a profit or loss passed on under a contract among the results, not the equity', () => {
    const day = '2026-11-28' as IsoDate

    for (const [chart, number, kind, bwa] of [
      ['skr03', '2490', 'expense', 'neutral_expense'],
      ['skr03', '2494', 'expense', 'neutral_expense'],
      ['skr03', '2792', 'revenue', 'neutral_income'],
      ['skr04', '7390', 'expense', 'neutral_expense'],
      ['skr04', '7192', 'revenue', 'neutral_income'],
      // The reserves and the profit carried forward beside them are none.
      ['skr03', '2496', 'equity', null],
      ['skr03', '2860', 'equity', null],
      ['skr04', '7700', 'equity', null],
    ] as const) {
      const placement = placementOf(chart, number, day)

      expect([placement.kind, placement.bwa], `${chart} ${number}`).toEqual([kind, bwa])
    }
  })

  it('count import VAT as input tax in the profit statement', () => {
    const day = '2026-11-28' as IsoDate

    expect(placementOf('skr03', '1588', day).euer).toBe('input_tax')
    expect(placementOf('skr04', '1433', day).euer).toBe('input_tax')

    // Beside them, what only passes through and what is deductible later keep no position.
    expect(placementOf('skr03', '1590', day).euer).toBeNull()
    expect(placementOf('skr04', '1434', day).euer).toBeNull()
  })

  it('refuse what is not a number of four digits', () => {
    expect(() => rangeOf('skr03', '840')).toThrow(ChartError)
    expect(() => rangeOf('skr04', '84000')).toThrow(ChartError)
    expect(() => rangeOf('skr04', 'abcd')).toThrow(ChartError)
  })
})

describe('an own account', () => {
  it('is refused under a number whose automatic the VAT return has no group for', () => {
    expect(ownAccountProblem('skr03', '3553', 'Dreieck')).toMatch(/nicht in die Voranmeldung/)
    expect(ownAccountProblem('skr04', '5553', 'Dreieck')).toMatch(/nicht in die Voranmeldung/)
    expect(ownAccountProblem('skr03', '3552', 'Dreieck')).toMatch(/nicht in die Voranmeldung/)
  })

  it('is refused under 0000, which DATEV reads as no account, and taken under 0001', () => {
    expect(ownAccountProblem('skr03', '0000', 'Kasse')).toMatch(/fehlendes Konto/)
    expect(ownAccountProblem('skr04', '0000', 'Kasse')).toMatch(/fehlendes Konto/)
    expect(ownAccountProblem('skr03', '0001', 'Anlagen im Bau')).toBeNull()
  })

  it('takes a free number of four digits and a name', () => {
    expect(ownAccountProblem('skr03', '4986', 'Arbeitskleidung')).toBeNull()
    expect(ownAccountProblem('skr04', '6846', 'Arbeitskleidung')).toBeNull()
  })

  it('is refused under a number OpenGewerk books, in any year', () => {
    expect(ownAccountProblem('skr03', '8400', 'Erlöse')).toMatch(/schon ein Konto/)
    expect(ownAccountProblem('skr03', '8195', 'Erlöse')).toMatch(/schon ein Konto/)
    expect(ownAccountProblem('skr04', '1800', 'Bank')).toMatch(/schon ein Konto/)
  })

  it('is refused under a number whose automatic OpenGewerk cannot place, and taken among those it can', () => {
    expect(ownAccountProblem('skr03', '3730', 'Skonti')).toMatch(/Automatik/)
    expect(ownAccountProblem('skr04', '5560', 'Lager')).toMatch(/Automatik/)
    // Collective accounts for discounts on an acquisition or under section 13b, without a rate.
    for (const [chart, number] of [
      ['skr03', '3744'],
      ['skr03', '3745'],
      ['skr03', '3150'],
      ['skr04', '5744'],
      ['skr04', '5745'],
      ['skr04', '5950'],
    ] as const) {
      expect(ownAccountProblem(chart, number, 'Skonti'), `${chart} ${number}`).toMatch(/Automatik/)
    }
    expect(ownAccountProblem('skr03', '8401', 'Erlöse Montage')).toBeNull()
    expect(ownAccountProblem('skr04', '4401', 'Erlöse Montage')).toBeNull()
  })

  it('is refused without four digits or without a name, and with a name too long for a list', () => {
    expect(ownAccountProblem('skr03', '498', 'Kleidung')).toMatch(/vier Ziffern/)
    expect(ownAccountProblem('skr03', '4986', '   ')).toMatch(/Bezeichnung/)
    expect(ownAccountProblem('skr03', '4986', 'x'.repeat(61))).toMatch(/höchstens 60/)
    expect(ownAccountProblem('skr03', '4986', 'x'.repeat(60))).toBeNull()
  })

  it('counts a name in characters, as the database does, and takes no control character', () => {
    // 60 characters outside the basic plane are 120 units of UTF-16.
    expect(ownAccountProblem('skr03', '4986', '🔧'.repeat(60))).toBeNull()
    expect(ownAccountProblem('skr03', '4986', '🔧'.repeat(61))).toMatch(/höchstens 60/)
    expect(ownAccountProblem('skr03', '4986', 'Werk\u0000zeug')).toMatch(/Steuerzeichen/)
    expect(ownAccountProblem('skr03', '4986', 'Werk\tzeug')).toMatch(/Steuerzeichen/)
    expect(ownAccountProblem('skr03', '4986', 'Werk\u0085zeug')).toMatch(/Steuerzeichen/)
  })

  it('is refused under a number DATEV keeps free, and taken beside it', () => {
    // Reserved since 2026 (R), and inner numbers of longer reserved ranges.
    expect(ownAccountProblem('skr03', '8196', 'Automaten')).toMatch(/hält DATEV/)
    expect(ownAccountProblem('skr04', '4186', 'Automaten')).toMatch(/hält DATEV/)
    expect(ownAccountProblem('skr03', '8430', 'Erlöse')).toMatch(/hält DATEV/)
    // The end of a reserved range the chart prints on the next line ("R 2000" and "-03").
    expect(ownAccountProblem('skr03', '2003', 'Material')).toMatch(/hält DATEV/)
    expect(ownAccountProblem('skr03', '8200', 'Erlöse Montage')).toBeNull()
  })
})
