import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import type { TaxTreatment } from '../model/document.js'
import type { IsoDate } from '@opengewerk/platform-domain'
import type { BilledAmount, Deducted } from './invoice.js'
import {
  addedAmounts,
  deductedPart,
  correctionTotals,
  billedAfter,
  billedOf,
  comparableQuantities,
  lineNetCents,
  receivedShare,
  totalsFor,
  treatmentFor,
} from './invoice.js'
import { RuleError } from '@opengewerk/platform-domain'
import { type VatRate, vatRates } from './tax.js'
import { shippedRules } from './shipped.js'

/**
 * The arithmetic of an invoice, which is the part of this package with the
 * shortest way to somebody's money. Section 4.8 asks for properties and not
 * only examples, and the three at the bottom are why: a sum that is right for
 * the cases somebody thought of is not yet a sum that is right.
 */

const rules = shippedRules

function line(netCents: number, vatRate: VatRate = 'standard') {
  return { netCents, vatRate }
}

const standard = {
  documentDate: '2026-09-20',
  serviceFrom: null,
  serviceUntil: null,
  taxTreatment: 'standard',
} as const

describe('a line total', () => {
  it('is quantity times price, in whole cents', () => {
    // 2.5 hours at 58.00 euros.
    expect(lineNetCents({ quantityMilli: 2500, unitPriceCents: 5800 })).toBe(14500)
  })

  it('rounds half away from zero, the same way the tax does', () => {
    // 0.005 times 100 cents is exactly half a cent.
    expect(lineNetCents({ quantityMilli: 5, unitPriceCents: 100 })).toBe(1)
    expect(lineNetCents({ quantityMilli: -5, unitPriceCents: 100 })).toBe(-1)
  })

  it('handles the quantity a lump sum carries', () => {
    expect(lineNetCents({ quantityMilli: 1000, unitPriceCents: 249900 })).toBe(249900)
  })

  it('divides by the price unit once, at the end (#456)', () => {
    // 300 cable ties at 3,50 euros per 100: 10,50 euros, not three times a
    // rounded cent.
    expect(lineNetCents({ quantityMilli: 300_000, unitPriceCents: 350, priceBase: 100 })).toBe(1050)
    // 50 clamps at 23,50 euros per 100: 11,75 euros.
    expect(lineNetCents({ quantityMilli: 50_000, unitPriceCents: 2350, priceBase: 100 })).toBe(1175)
    // 7 pieces at 3,50 euros per 100 are 24,5 cents, rounded half away from zero.
    expect(lineNetCents({ quantityMilli: 7000, unitPriceCents: 350, priceBase: 100 })).toBe(25)
    expect(lineNetCents({ quantityMilli: -7000, unitPriceCents: 350, priceBase: 100 })).toBe(-25)
    // 12,5 metres of cable at 92,00 euros per 1000 metres.
    expect(lineNetCents({ quantityMilli: 12_500, unitPriceCents: 9200, priceBase: 1000 })).toBe(115)
    // A price for one unit is what every line was before.
    expect(lineNetCents({ quantityMilli: 2500, unitPriceCents: 5800, priceBase: 1 })).toBe(14500)
  })
})

describe('the totals of a document', () => {
  it('add the lines up and tax the sum, not each line', () => {
    // Three lines that would come to one cent more if each were taxed on its
    // own. This is the case the order in the law exists for.
    const totals = totalsFor(rules, [line(1003), line(1003), line(1003)], standard)

    expect(totals.netCents).toBe(3009)
    // 19 percent of 3009 is 571.71, rounded commercially 572.
    expect(totals.taxCents).toBe(572)
    // Taxed line by line it would be three times 191, which is 573.
    expect(totals.taxCents).not.toBe(573)
    expect(totals.grossCents).toBe(3581)
  })

  it('shows one figure per rate, because a document can carry two', () => {
    const totals = totalsFor(rules, [line(10000), line(5000, 'reduced')], standard)

    expect(totals.byRate).toHaveLength(2)
    const byRate = new Map(totals.byRate.map((entry) => [entry.rate, entry]))
    expect(byRate.get('standard')?.taxCents).toBe(1900)
    expect(byRate.get('reduced')?.taxCents).toBe(350)
    expect(totals.taxCents).toBe(2250)
  })

  /**
   * The engine turns on the date, so this is the test that says so. Nothing in
   * the calculation reads a clock, and an invoice from the second half of 2020
   * is still an invoice at sixteen percent.
   */
  it('uses the rates of the document date and not of today', () => {
    const then = totalsFor(rules, [line(10000)], {
      documentDate: '2020-08-01',
      serviceFrom: null,
      serviceUntil: null,
      taxTreatment: 'standard',
    })

    expect(then.taxCents).toBe(1600)
    expect(then.byRate[0]?.basisPoints).toBe(1600)
  })

  it('taxes work by the day it was done, not by the day it was invoiced (#1017)', () => {
    // Section 27 (1) UStG: a change applies to supplies carried out from its
    // day on. Work finished in June 2020 kept nineteen percent, however late
    // in the second half of the year it was invoiced.
    const june = totalsFor(rules, [line(10000)], {
      documentDate: '2020-07-15',
      serviceFrom: '2020-06-01',
      serviceUntil: '2020-06-30',
      taxTreatment: 'standard',
    })
    const july = totalsFor(rules, [line(10000)], {
      documentDate: '2021-01-10',
      serviceFrom: null,
      serviceUntil: '2020-12-31',
      taxTreatment: 'standard',
    })

    expect(june.taxCents).toBe(1900)
    expect(july.taxCents).toBe(1600)
    // Only a day: the day it names.
    expect(
      totalsFor(rules, [line(10000)], {
        documentDate: '2021-01-10',
        serviceFrom: '2020-12-01',
        serviceUntil: null,
        taxTreatment: 'standard',
      }).taxCents,
    ).toBe(1600)
  })

  it('taxes a period across a change of the rates by its end, as the e-invoice dates it (#1017)', () => {
    // Work from June into July 2020 was finished at sixteen percent, and
    // work from December 2020 into January 2021 at nineteen again.
    for (const [serviceFrom, serviceUntil, cents] of [
      ['2020-06-15', '2020-07-15', 1600],
      ['2020-12-15', '2021-01-15', 1900],
    ] as const) {
      expect(
        totalsFor(rules, [line(10000)], {
          documentDate: '2021-02-01',
          serviceFrom,
          serviceUntil,
          taxTreatment: 'standard',
        }).taxCents,
      ).toBe(cents)
    }
  })

  it('carries no rate block and no zero when no tax is shown', () => {
    for (const treatment of ['small_business', 'reverse_charge'] as const) {
      const totals = totalsFor(rules, [line(10000), line(5000, 'reduced')], {
        documentDate: '2026-09-20',
        serviceFrom: null,
        serviceUntil: null,
        taxTreatment: treatment,
      })

      expect(totals.netCents).toBe(15000)
      expect(totals.taxCents).toBe(0)
      expect(totals.grossCents).toBe(15000)
      // Kein Eintrag mit null, sondern gar keiner. Eine Zeile "0,00 EUR
      // Umsatzsteuer" sagt etwas anderes und Falsches.
      expect(totals.byRate).toEqual([])
      expect(totals.taxNote).not.toBeNull()
    }
  })

  it('names the paragraph in the sentence, because that is what makes it valid', () => {
    const small = totalsFor(rules, [line(100)], {
      documentDate: '2026-09-20',
      serviceFrom: null,
      serviceUntil: null,
      taxTreatment: 'small_business',
    })
    const reverse = totalsFor(rules, [line(100)], {
      documentDate: '2026-09-20',
      serviceFrom: null,
      serviceUntil: null,
      taxTreatment: 'reverse_charge',
    })

    expect(small.taxNote).toContain('§ 19')
    expect(reverse.taxNote).toContain('§ 13b')
  })

  it('leaves a title out, so it opens no tax group of zero at its default rate', () => {
    const heading = { netCents: 0, vatRate: 'standard', kind: 'title' } as const
    const totals = totalsFor(rules, [heading, line(5000, 'reduced')], standard)

    expect(totals.byRate.map((entry) => entry.rate)).toEqual(['reduced'])
    expect(totals.grossCents).toBe(5350)
  })

  it('is empty rather than wrong for a document without lines', () => {
    const totals = totalsFor(rules, [], standard)

    expect(totals).toMatchObject({ netCents: 0, taxCents: 0, grossCents: 0, byRate: [] })
  })

  it('gives the same answer whatever order the lines arrive in', () => {
    const lines = [line(1234), line(5678, 'reduced'), line(99)]
    const forwards = totalsFor(rules, lines, standard)
    const backwards = totalsFor(rules, [...lines].reverse(), standard)

    expect(backwards).toEqual(forwards)
  })
})

describe('which treatment a document gets', () => {
  it('puts section 19 in front of section 13b, because there is nothing to reverse', () => {
    expect(
      treatmentFor({
        businessClaimsSmallBusiness: true,
        customerIsConstructionServiceRecipient: true,
      }),
    ).toBe('small_business')
  })

  it('reverses the charge for a construction customer of a taxed business', () => {
    expect(
      treatmentFor({
        businessClaimsSmallBusiness: false,
        customerIsConstructionServiceRecipient: true,
      }),
    ).toBe('reverse_charge')
  })

  it('is standard when neither applies', () => {
    expect(
      treatmentFor({
        businessClaimsSmallBusiness: false,
        customerIsConstructionServiceRecipient: false,
      }),
    ).toBe('standard')
  })
})

describe('a quantity comparison', () => {
  it('only compares the same unit, and never a lump sum with itself', () => {
    expect(comparableQuantities('hour', 'hour')).toBe(true)
    expect(comparableQuantities('hour', 'piece')).toBe(false)
    // Two lump sums are the same unit and still not comparable: that both are
    // "1" says nothing about whether the same work was done.
    expect(comparableQuantities('flat_rate', 'flat_rate')).toBe(false)
  })
})

/**
 * The properties. Section 4.8 asks for these because the examples above only
 * cover what somebody imagined, and a sum is the kind of thing that is wrong
 * in the case nobody imagined.
 */
/**
 * A chain of cumulative invoices. Every state is the total progress so far,
 * every invoice deducts what the ones before it billed, and the last one is
 * the final invoice.
 */
function billedChain(
  states: readonly (readonly { netCents: number; vatRate: VatRate }[])[],
  dates: readonly IsoDate[] = [],
  taxTreatment: TaxTreatment = 'standard',
): readonly BilledAmount[] {
  const earlier: Deducted[] = []

  states.forEach((state, index) => {
    const document = {
      documentDate: dates[index] ?? '2026-09-20',
      serviceFrom: null,
      serviceUntil: null,
      taxTreatment,
    }
    const billed = billedAfter(totalsFor(rules, state, document), earlier, taxTreatment)

    earlier.push({ number: `RE-2026-000${String(index + 1)}`, taxTreatment, billed })
  })

  return earlier.map((entry) => entry.billed)
}

describe('a cumulative invoice', () => {
  /**
   * The case #74 names: two progress invoices and a final one, and together
   * they come to the total of the work. Three times 4.000,50 euros, because at
   * that amount the tax of each part falls on half a cent. Billed one by one,
   * every part rounds up and the three together state 2.280,30 euros of tax on
   * work that owes 2.280,29. Billed cumulatively, the second invoice states a
   * cent less and the chain ends exactly on the whole.
   */
  it('adds up to the whole work to the cent, which billing each part alone does not', () => {
    const part = 400050
    const billed = billedChain([[line(part)], [line(2 * part)], [line(3 * part)]])
    const whole = totalsFor(rules, [line(3 * part)], standard)

    expect(billed.map((one) => one.netCents)).toEqual([400050, 400050, 400050])
    expect(billed.map((one) => one.taxCents)).toEqual([76010, 76009, 76010])
    expect(billed.map((one) => one.grossCents)).toEqual([476060, 476059, 476060])

    expect(whole.taxCents).toBe(228029)
    expect(billed.reduce((sum, one) => sum + one.taxCents, 0)).toBe(whole.taxCents)
    expect(billed.reduce((sum, one) => sum + one.grossCents, 0)).toBe(whole.grossCents)

    // Each part taxed on its own, the way unrelated invoices would be.
    const alone = totalsFor(rules, [line(part)], standard).taxCents

    expect(3 * alone).toBe(228030)
  })

  /**
   * The rate of 2020: sixteen percent from July to December. A progress
   * invoice in October states sixteen, the final invoice in January taxes the
   * whole work at nineteen and deducts the tax that was stated, which settles
   * the three points on the first part as well.
   */
  it('settles a change of rate in the final invoice', () => {
    const [progress, final] = billedChain(
      [[line(1_000_000)], [line(2_500_000)]],
      ['2020-10-01', '2021-01-15'],
    )

    expect(progress).toMatchObject({ netCents: 1_000_000, taxCents: 160_000 })
    expect(final).toMatchObject({ netCents: 1_500_000, taxCents: 315_000 })
    expect(final?.byRate).toEqual([
      {
        rate: 'standard',
        basisPoints: 1900,
        netCents: 1_500_000,
        taxCents: 315_000,
        grossCents: 1_815_000,
      },
    ])
  })

  it('deducts every rate from its own rate', () => {
    const [, final] = billedChain([
      [line(100_000), line(50_000, 'reduced')],
      [line(300_000), line(80_000, 'reduced')],
    ])

    expect(final?.byRate.map((entry) => [entry.rate, entry.netCents, entry.taxCents])).toEqual([
      ['reduced', 30_000, 2_100],
      ['standard', 200_000, 38_000],
    ])
  })

  it('bills its totals when there is nothing to deduct', () => {
    const totals = totalsFor(rules, [line(12_345)], standard)

    expect(billedAfter(totals, [], 'standard')).toEqual(billedOf(totals))
  })

  it('refuses progress invoices taxed another way, and names the one that does not fit', () => {
    const totals = totalsFor(rules, [line(100_000)], standard)
    const other: Deducted = {
      number: 'RE-2026-0007',
      taxTreatment: 'small_business',
      billed: billedOf(
        totalsFor(rules, [line(40_000)], { ...standard, taxTreatment: 'small_business' }),
      ),
    }

    expect(() => billedAfter(totals, [other], 'standard')).toThrow(RuleError)
    expect(() => billedAfter(totals, [other], 'standard')).toThrow(/RE-2026-0007/)
  })

  it('works under section 19 as well, without a rate block and without tax', () => {
    const billed = billedChain([[line(60_000)], [line(100_000)]], [], 'small_business')

    expect(billed.map((one) => [one.netCents, one.taxCents, one.byRate.length])).toEqual([
      [60_000, 0, 0],
      [40_000, 0, 0],
    ])
  })

  /**
   * The property behind the example: however long the chain, however the
   * progress moved, up or back, and whatever rates it touched, what all the
   * invoices billed together is exactly the total of the last state, in each
   * rate and in each figure.
   */
  it('a chain of any length ends exactly on its last total, always', () => {
    const amount = fc.integer({ min: -5_000_000, max: 50_000_000 })
    const rate: fc.Arbitrary<VatRate> = fc.constantFrom(...vatRates)
    const state = fc.array(fc.record({ netCents: amount, vatRate: rate }), { maxLength: 8 })

    fc.assert(
      fc.property(fc.array(state, { minLength: 1, maxLength: 6 }), (states) => {
        const billed = billedChain(states)
        const last = totalsFor(rules, states.at(-1) ?? [], standard)
        const sum = (pick: (one: BilledAmount) => number) =>
          billed.reduce((total, one) => total + pick(one), 0)

        expect(sum((one) => one.netCents)).toBe(last.netCents)
        expect(sum((one) => one.taxCents)).toBe(last.taxCents)
        expect(sum((one) => one.grossCents)).toBe(last.grossCents)

        for (const which of vatRates) {
          const perRate = (entries: readonly { rate: VatRate; taxCents: number }[]) =>
            entries.find((entry) => entry.rate === which)?.taxCents ?? 0

          expect(sum((one) => perRate(one.byRate))).toBe(perRate(last.byRate))
        }
      }),
    )
  })
})

/**
 * What came in on a progress invoice, and what a final invoice takes off
 * (#189). Section 14 (5) UStG deducts the partial amounts received and the tax
 * on them, not the ones billed.
 */
describe('a payment on a progress invoice', () => {
  const progress = billedOf(totalsFor(rules, [line(400_000)], standard))
  const mixed = billedOf(totalsFor(rules, [line(300_000), line(100_000, 'reduced')], standard))

  it('is the whole invoice when the whole amount came in, and nothing when nothing did', () => {
    expect(receivedShare(progress, progress.grossCents)).toEqual(progress)

    const nothing = receivedShare(progress, 0)

    expect([nothing.netCents, nothing.taxCents, nothing.grossCents]).toEqual([0, 0, 0])
  })

  it('splits a part into net and tax the way the invoice is split', () => {
    const half = receivedShare(progress, 238_000)

    expect([half.netCents, half.taxCents, half.grossCents]).toEqual([200_000, 38_000, 238_000])
  })

  it('shares a part out over the rates and adds up to the payment to the cent', () => {
    const part = receivedShare(mixed, 100_001)

    expect(part.grossCents).toBe(100_001)
    expect(part.byRate.reduce((sum, entry) => sum + entry.grossCents, 0)).toBe(100_001)
    expect(part.netCents + part.taxCents).toBe(100_001)
    // Three quarters of the gross is at the standard rate, a quarter reduced.
    expect(part.byRate.map((entry) => entry.rate)).toEqual(mixed.byRate.map((entry) => entry.rate))
  })

  it('is what a final invoice takes off in place of what was billed', () => {
    const totals = totalsFor(rules, [line(1_000_000)], standard)
    const billedOnly: Deducted = {
      number: 'RE-2026-0001',
      taxTreatment: 'standard',
      billed: progress,
    }
    const halfPaid: Deducted = { ...billedOnly, received: receivedShare(progress, 238_000) }
    const unpaid: Deducted = { ...billedOnly, received: receivedShare(progress, 0) }

    expect(billedAfter(totals, [billedOnly], 'standard').grossCents).toBe(
      totals.grossCents - progress.grossCents,
    )
    expect(billedAfter(totals, [halfPaid], 'standard').grossCents).toBe(totals.grossCents - 238_000)
    expect(billedAfter(totals, [unpaid], 'standard')).toEqual(billedOf(totals))
  })

  it('works under section 19 as well, where the whole payment is the net amount', () => {
    const noTax = billedOf(
      totalsFor(rules, [line(60_000)], { ...standard, taxTreatment: 'small_business' }),
    )
    const part = receivedShare(noTax, 25_000)

    expect([part.netCents, part.taxCents, part.byRate]).toEqual([25_000, 0, []])
  })

  it('never divides a payment into parts that do not add up to it', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: mixed.grossCents }), (paid) => {
        const part = receivedShare(mixed, paid)

        return (
          part.grossCents === paid &&
          part.netCents + part.taxCents === paid &&
          part.byRate.reduce((sum, entry) => sum + entry.grossCents, 0) === paid
        )
      }),
    )
  })
})

describe('whatever the lines are', () => {
  const amount = fc.integer({ min: -1_000_000_00, max: 1_000_000_00 })
  const rate: fc.Arbitrary<VatRate> = fc.constantFrom(...vatRates)
  const lines = fc.array(fc.record({ netCents: amount, vatRate: rate }), { maxLength: 40 })

  it('the net is the sum of the lines, always', () => {
    fc.assert(
      fc.property(lines, (given) => {
        const totals = totalsFor(rules, given, standard)

        expect(totals.netCents).toBe(given.reduce((sum, one) => sum + one.netCents, 0))
      }),
    )
  })

  it('net plus tax is gross, always', () => {
    fc.assert(
      fc.property(lines, (given) => {
        const totals = totalsFor(rules, given, standard)

        expect(totals.netCents + totals.taxCents).toBe(totals.grossCents)
      }),
    )
  })

  it('the rate blocks add up to the whole, always', () => {
    fc.assert(
      fc.property(lines, (given) => {
        const totals = totalsFor(rules, given, standard)
        const fromBlocks = totals.byRate.reduce((sum, entry) => sum + entry.netCents, 0)

        expect(fromBlocks).toBe(totals.netCents)
        expect(totals.byRate.reduce((sum, entry) => sum + entry.taxCents, 0)).toBe(totals.taxCents)
      }),
    )
  })

  /**
   * The one that matters for a cancellation: negating every line has to negate
   * the whole document, to the cent. If rounding drifted anywhere, a credit
   * note would not cancel the invoice it corrects and the difference would sit
   * in the books forever.
   */
  it('a document of the opposite sign cancels it exactly', () => {
    fc.assert(
      fc.property(lines, (given) => {
        const totals = totalsFor(rules, given, standard)
        const mirrored = totalsFor(
          rules,
          given.map((one) => ({ ...one, netCents: -one.netCents })),
          standard,
        )

        // Negating in the test itself produces the minus zero the code no
        // longer produces: 0 becomes -0, and `toBe` compares with `Object.is`.
        // The expectation is therefore normalised the same way as the result,
        // otherwise the test would check the sign of zero instead of the
        // mirroring.
        const negated = (value: number) => (value === 0 ? 0 : -value)

        expect(mirrored.netCents).toBe(negated(totals.netCents))
        expect(mirrored.taxCents).toBe(negated(totals.taxCents))
        expect(mirrored.grossCents).toBe(negated(totals.grossCents))
      }),
    )
  })

  /**
   * The counter check to the normalisation: an amount of nothing never carries
   * a sign. `-0` is equal under `===` and unequal under `Object.is`, so it
   * shows up exactly where it is expensive and nowhere else.
   */
  it('a total of nothing never carries a sign', () => {
    const empty = totalsFor(rules, [line(0), line(0, 'reduced')], standard)

    expect(Object.is(empty.netCents, -0)).toBe(false)
    expect(Object.is(empty.taxCents, -0)).toBe(false)
    expect(Object.is(empty.grossCents, -0)).toBe(false)
    expect(Object.is(lineNetCents({ quantityMilli: -0, unitPriceCents: 100 }), -0)).toBe(false)
  })

  it('a line total never drifts from quantity times price', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10_000_000, max: 10_000_000 }),
        fc.integer({ min: -100_000_00, max: 100_000_00 }),
        (quantityMilli, unitPriceCents) => {
          const net = lineNetCents({ quantityMilli, unitPriceCents })
          const exact = (quantityMilli * unitPriceCents) / 1000

          expect(Math.abs(net - exact)).toBeLessThanOrEqual(0.5)
        },
      ),
    )
  })
})

/**
 * The day of the supply of a recurring invoice whose flat price pays for a
 * maintenance (#1037) comes before its period: the maintenance of 15 June
 * 2020 at 19 per cent, though the period ends in the time of 16.
 */
describe('the totals of a document that names the day of its supply (#1037)', () => {
  const document = {
    documentDate: '2026-11-26' as IsoDate,
    serviceFrom: '2020-07-01' as IsoDate,
    serviceUntil: '2020-07-31' as IsoDate,
    taxTreatment: 'standard' as TaxTreatment,
  }
  const lines = [{ netCents: 10_000, vatRate: 'standard' as VatRate }]

  it('take the rate of that day', () => {
    expect(
      totalsFor(shippedRules, lines, { ...document, supplyOn: '2020-06-15' as IsoDate }).taxCents,
    ).toBe(1_900)
  })

  it('take the rate of the end of the period without one', () => {
    expect(totalsFor(shippedRules, lines, { ...document, supplyOn: null }).taxCents).toBe(1_600)
  })
})

describe('correctionTotals (#1250)', () => {
  const document = {
    documentDate: '2026-09-18' as IsoDate,
    serviceFrom: '2026-09-01' as IsoDate,
    serviceUntil: null,
    taxTreatment: 'standard' as TaxTreatment,
  }
  const back = (netCents: number, left: { netCents: number; taxCents: number }) =>
    correctionTotals(
      shippedRules,
      totalsFor(shippedRules, [{ netCents, vatRate: 'standard' }], document),
      [{ rate: 'standard', ...left }],
      '2026-09-01' as IsoDate,
    )

  it('takes back what is left of the tax, never a cent more, over two halves', () => {
    // 6,18 € at 19 per cent, 1,17 € tax. On its own each half rounds to 0,59 €.
    expect(
      totalsFor(shippedRules, [{ netCents: -309, vatRate: 'standard' }], document).taxCents,
    ).toBe(-59)

    const first = back(-309, { netCents: 618, taxCents: 117 })
    const second = back(-309, { netCents: 309, taxCents: 117 + (first.byRate[0]?.taxCents ?? 0) })

    // The first leaves the tax on 3,09 €, 0,59 €; the second takes back those.
    expect([first.taxCents, second.taxCents]).toEqual([-58, -59])
    expect(first.taxCents + second.taxCents).toBe(-117)
    expect(second.grossCents).toBe(-368)
  })

  it('lies no more than half a euro off its net times its rate, however far earlier ones drifted', () => {
    // 100,00 € and 19,00 € tax, of which 600 corrections of 0,01 € each took
    // back no tax: 94,00 € net and 19,00 € tax left, the tax on 93,99 € is
    // 17,86 €. One cent of net takes back 0,50 €, not 1,14 €.
    expect(back(-1, { netCents: 9_400, taxCents: 1_900 }).taxCents).toBe(-50)
  })

  it('adds no tax even where the tax left were below nought', () => {
    expect(back(-100, { netCents: 1_000, taxCents: -1 }).taxCents).toBe(0)
  })

  it('leaves the tax to the lines where what is left lies more than half a euro off', () => {
    // 70,00 € net and 9,00 € tax left; the lines of a correction of all of
    // it reckon 13,30 €. 9,00 € would lie 4,30 € off, outside BR-CO-17: the
    // lines' 13,30 € stand, and issuing refuses them as more than is left.
    expect(back(-7_000, { netCents: 7_000, taxCents: 900 }).taxCents).toBe(-1_330)
    // Within half a euro, no more than is left: 13,20 € left on 70,00 €.
    expect(back(-7_000, { netCents: 7_000, taxCents: 1_320 }).taxCents).toBe(-1_320)
  })

  it('takes back no tax, rather than give some, where less is left than the net left carries', () => {
    // 9,00 € net and 1,70 € tax left, as twenty corrections of 0,05 € each
    // rounded by themselves left it; the tax on 8,99 € is 1,71 €.
    const totals = back(-1, { netCents: 900, taxCents: 170 })

    expect([totals.taxCents, totals.grossCents]).toEqual([0, -1])
  })

  it('leaves the tax as the lines reckon it where the rate is not left or would go below nought', () => {
    expect(back(-309, { netCents: 200, taxCents: 38 }).taxCents).toBe(-59)
    expect(
      correctionTotals(
        shippedRules,
        totalsFor(shippedRules, [{ netCents: -309, vatRate: 'standard' }], document),
        [{ rate: 'reduced', netCents: 618, taxCents: 43 }],
        '2026-09-01' as IsoDate,
      ).taxCents,
    ).toBe(-59)
  })

  it('holds the tax left at the tax on the net left, for any steps', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.array(fc.integer({ min: 1, max: 100 }), { minLength: 1, maxLength: 6 }),
        (net, parts) => {
          const tax = totalsFor(
            shippedRules,
            [{ netCents: net, vatRate: 'standard' }],
            document,
          ).taxCents
          let left = { netCents: net, taxCents: tax }
          const whole = parts.reduce((sum, part) => sum + part, 0)
          let taken = 0

          parts.forEach((part, index) => {
            const step = index === parts.length - 1 ? net - taken : Math.floor((net * part) / whole)

            taken += step

            const totals = back(-step, left)

            left = { netCents: left.netCents - step, taxCents: left.taxCents + totals.taxCents }

            expect(left.taxCents).toBe(
              totalsFor(shippedRules, [{ netCents: left.netCents, vatRate: 'standard' }], document)
                .taxCents,
            )
          })

          expect(left).toEqual({ netCents: 0, taxCents: 0 })
        },
      ),
    )
  })
})

describe('deductedPart with a cash discount granted (#1226)', () => {
  const amount = (netCents: number, taxCents: number) => ({
    netCents,
    taxCents,
    grossCents: netCents + taxCents,
    byRate: [
      {
        rate: 'standard' as const,
        basisPoints: 1_900,
        netCents,
        taxCents,
        grossCents: netCents + taxCents,
      },
    ],
  })

  it('takes off what came in and the discount beside it, rate by rate', () => {
    const billed = amount(100_000, 19_000)
    const deduction = {
      number: 'AR-2026-0001',
      taxTreatment: 'standard' as TaxTreatment,
      billed,
      received: amount(98_000, 18_620),
      discounted: amount(2_000, 380),
    }

    expect(deductedPart(deduction)).toEqual(billed)
    // Without a discount, what came in; without anything recorded, what was billed.
    expect(deductedPart({ ...deduction, discounted: null })).toEqual(amount(98_000, 18_620))
    expect(deductedPart({ ...deduction, received: null })).toEqual(billed)
  })

  it('adds two amounts by rate, a rate only one has kept as it is', () => {
    const reduced = {
      netCents: 1_000,
      taxCents: 70,
      grossCents: 1_070,
      byRate: [
        {
          rate: 'reduced' as const,
          basisPoints: 700,
          netCents: 1_000,
          taxCents: 70,
          grossCents: 1_070,
        },
      ],
    }

    expect(addedAmounts(amount(100, 19), reduced)).toEqual({
      netCents: 1_100,
      taxCents: 89,
      grossCents: 1_189,
      byRate: [reduced.byRate[0], amount(100, 19).byRate[0]],
    })
  })
})
