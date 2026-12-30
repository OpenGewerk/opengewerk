import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import { euerPositions } from '../chart/chart.js'
import { journalEntryProblem, type JournalLine } from '../journal/journal.js'
import type { IncomingPosition } from '../purchase/incoming-invoice.js'
import type { BilledAmount } from '../rules/invoice.js'
import {
  bookedMovements,
  incomeFormOf,
  incomeSections,
  incomeStatementOf,
  incomeYearOf,
  vatDueInJanuary,
  paidMovements,
  receivedMovements,
} from './income-statement.js'

/** The profit as receipts less expenses (#341), by the form of 2026. */

const form = incomeFormOf(2026)

if (form === null) {
  throw new Error('The form of 2026 is on board.')
}

const day = '2026-11-20' as IsoDate
const line = (account: string, side: 'debit' | 'credit', amountCents: number): JournalLine => ({
  account,
  side,
  amountCents,
  taxKey: null,
})
const part = (account: string, netCents: number, taxCents: number): IncomingPosition => ({
  account,
  tax: taxCents === 0 ? 'reverse_charge' : 'standard',
  netCents,
  taxCents,
  jobId: null,
})

describe('the form of a year', () => {
  it('has one line for every position of the chart, and each field once', () => {
    const placed = form.lines.flatMap((each) => [
      ...each.positions,
      ...(each.nondeductible?.positions ?? []),
    ])
    const fields = form.lines.flatMap((each) => [
      `${each.section === 'income' ? 'income' : 'expense'} ${each.field}`,
      ...(each.nondeductible === undefined ? [] : [`expense ${each.nondeductible.field}`]),
    ])

    expect([...placed].sort()).toEqual([...euerPositions].sort())
    expect(new Set(fields).size).toBe(fields.length)
    expect(form.lines.map((each) => each.line)).toEqual(
      [...form.lines].map((each) => each.line).sort((left, right) => left - right),
    )
    expect(new Set(form.lines.map((each) => each.section))).toEqual(
      new Set(incomeSections.map(({ key }) => key)),
    )
    expect(incomeFormOf(2025)).toBeNull()
  })
})

describe('what came in', () => {
  const split: BilledAmount = {
    netCents: 150_000,
    taxCents: 19_000,
    grossCents: 169_000,
    byRate: [
      { rate: 'standard', netCents: 100_000, taxCents: 19_000, grossCents: 119_000 },
      { rate: 'zero', netCents: 50_000, taxCents: 0, grossCents: 50_000 },
    ] as unknown as BilledAmount['byRate'],
  }

  it('is turnover with its tax apart, and what has none in the line of the 0 %', () => {
    expect(receivedMovements(split, 'standard', 1)).toEqual([
      { place: 'taxable_revenue', account: null, cents: 100_000 },
      { place: 'tax_free_revenue', account: null, cents: 50_000 },
      { place: 'vat_received', account: null, cents: 19_000 },
    ])
    // Back again, it takes the same off.
    expect(receivedMovements(split, 'standard', -1)).toEqual([
      { place: 'taxable_revenue', account: null, cents: -100_000 },
      { place: 'tax_free_revenue', account: null, cents: -50_000 },
      { place: 'vat_received', account: null, cents: -19_000 },
    ])
  })

  it('is one gross amount of a small business, and tax free under section 13b', () => {
    const plain: BilledAmount = { netCents: 80_000, taxCents: 0, grossCents: 80_000, byRate: [] }

    expect(receivedMovements(plain, 'small_business', 1)).toEqual([
      { place: 'small_business_revenue', account: null, cents: 80_000 },
    ])
    expect(receivedMovements(plain, 'reverse_charge', 1)).toEqual([
      { place: 'tax_free_revenue', account: null, cents: 80_000 },
    ])
  })
})

describe('what went to a supplier', () => {
  const invoice = {
    positions: [part('3400', 100_000, 19_000), part('4930', 10_000, 1_900)],
    creditNote: false,
    deducts: true,
    deductsImport: true,
  }

  it('counts by the part of the invoice it paid, so that two payments make it whole', () => {
    const first = { beforeCents: 0, amountCents: 33_333, paidOn: day }
    const second = { beforeCents: 33_333, amountCents: 130_900 - 33_333, paidOn: day }
    const sums = (['goods', 'work_supplies', 'input_tax'] as const).map((place) =>
      [...paidMovements('skr03', invoice, first), ...paidMovements('skr03', invoice, second)]
        .filter((each) => each.place === place)
        .reduce((sum, each) => sum + each.cents, 0),
    )

    expect(sums).toEqual([100_000, 10_000, 20_900])
    // Each half of it pays half of every part.
    const halves = [
      { beforeCents: 0, amountCents: 65_450, paidOn: day },
      { beforeCents: 65_450, amountCents: 65_450, paidOn: day },
    ]
    for (const half of halves) {
      expect(
        (['goods', 'work_supplies', 'input_tax'] as const).map((place) =>
          paidMovements('skr03', invoice, half)
            .filter((each) => each.place === place)
            .reduce((sum, each) => sum + each.cents, 0),
        ),
      ).toEqual([50_000, 5_000, 10_450])
    }
    expect(paidMovements('skr03', invoice, first).reduce((sum, each) => sum + each.cents, 0)).toBe(
      33_333,
    )
  })

  it('holds the tax in the cost without a deduction, and none of section 13b', () => {
    const all = { beforeCents: 0, amountCents: 130_900, paidOn: day }

    expect(paidMovements('skr03', { ...invoice, deducts: false }, all)).toEqual([
      { place: 'goods', account: '3400', cents: 119_000 },
      { place: 'work_supplies', account: '4930', cents: 11_900 },
    ])
    expect(
      paidMovements(
        'skr03',
        { ...invoice, positions: [part('3120', 50_000, 0)] },
        { beforeCents: 0, amountCents: 50_000, paidOn: day },
      ),
    ).toEqual([{ place: 'external_services', account: '3120', cents: 50_000 }])
  })

  it('counts the tax on imports as input tax by itself, and as cost without a deduction (#1473)', () => {
    const customs = {
      ...invoice,
      positions: [
        part('3400', 1_000, 190),
        { ...part('3100', 0, 20_000), tax: 'import' },
      ] as readonly IncomingPosition[],
    }
    const all = { beforeCents: 0, amountCents: 21_190, paidOn: day }
    const tax = { place: 'input_tax', account: null, cents: 20_000 }

    expect(paidMovements('skr03', { ...customs, deducts: false }, all)).toEqual([
      { place: 'goods', account: '3400', cents: 1_190 },
      tax,
    ])
    expect(paidMovements('skr03', { ...customs, deductsImport: false }, all)).toEqual([
      { place: 'goods', account: '3400', cents: 1_000 },
      { place: 'input_tax', account: null, cents: 190 },
      { place: 'external_services', account: '3100', cents: 20_000 },
    ])
  })

  it('comes back with a credit note, and is no cost where it bought an asset', () => {
    expect(
      paidMovements(
        'skr03',
        { ...invoice, positions: [part('3400', 10_000, 1_900)], creditNote: true },
        { beforeCents: 0, amountCents: 11_900, paidOn: day },
      ),
    ).toEqual([
      { place: 'goods', account: '3400', cents: -10_000 },
      { place: 'input_tax', account: null, cents: -1_900 },
    ])
    // A machine: its price comes in with the depreciation, its input tax now.
    expect(
      paidMovements(
        'skr03',
        { ...invoice, positions: [part('0210', 500_000, 95_000)] },
        { beforeCents: 0, amountCents: 595_000, paidOn: day },
      ),
    ).toEqual([{ place: 'input_tax', account: null, cents: 95_000 }])
  })

  it('counts material for the store and what was paid ahead with the payment', () => {
    const all = { beforeCents: 0, amountCents: 119_000, paidOn: day }

    for (const [chart, account] of [
      ['skr03', '3970'],
      ['skr03', '3980'],
      ['skr03', '1518'],
      ['skr04', '1000'],
      ['skr04', '1140'],
      ['skr04', '1186'],
    ] as const) {
      expect(
        paidMovements(chart, { ...invoice, positions: [part(account, 100_000, 19_000)] }, all),
        `${chart} ${account}`,
      ).toEqual([
        { place: 'goods', account, cents: 100_000 },
        { place: 'input_tax', account: null, cents: 19_000 },
      ])
    }

    // The invoice that follows takes the advance off again, and only the rest counts.
    expect(
      incomeStatementOf(
        form,
        paidMovements(
          'skr03',
          { ...invoice, positions: [part('3400', 100_000, 19_000), part('1518', -40_000, -7_600)] },
          { beforeCents: 0, amountCents: 71_400, paidOn: day },
        ),
      ).lines.map((each) => [each.line, each.cents]),
    ).toEqual([
      [29, 60_000],
      [58, 11_400],
    ])
  })

  it('says what was paid for and has no line, and is silent on what is written off', () => {
    const paid = (chart: 'skr03' | 'skr04', account: string) =>
      paidMovements(
        chart,
        { ...invoice, positions: [part(account, 100_000, 0)] },
        { beforeCents: 0, amountCents: 100_000, paidOn: day },
      )

    for (const [chart, account] of [
      ['skr03', '0980'],
      ['skr03', '1519'],
      ['skr04', '1900'],
      ['skr04', '1040'],
    ] as const) {
      expect(paid(chart, account), `${chart} ${account}`).toEqual([
        { place: null, account, cents: 100_000 },
      ])
    }

    for (const [chart, account] of [
      ['skr03', '0210'],
      ['skr03', '0599'],
      ['skr04', '0440'],
      ['skr04', '0999'],
    ] as const) {
      expect(paid(chart, account), `${chart} ${account}`).toEqual([])
    }
  })
})

describe('the statement', () => {
  it('adds up what was booked, with the tax to and from the tax office apart', () => {
    const statement = incomeStatementOf(form, [
      ...bookedMovements(
        'skr03',
        [line('4830', 'debit', 30_000), line('0210', 'credit', 30_000)],
        day,
      ),
      ...bookedMovements(
        'skr03',
        [line('1780', 'debit', 25_000), line('1200', 'credit', 25_000)],
        day,
      ),
      ...bookedMovements(
        'skr03',
        [line('1200', 'debit', 9_000), line('1780', 'credit', 9_000)],
        day,
      ),
      ...bookedMovements(
        'skr03',
        [line('1800', 'debit', 70_000), line('1200', 'credit', 70_000)],
        day,
      ),
      ...bookedMovements(
        'skr03',
        [line('1000', 'debit', 4_000), line('1890', 'credit', 4_000)],
        day,
      ),
    ])

    expect(statement.lines.map((each) => [each.line, each.field, each.cents])).toEqual([
      [18, '141', 9_000],
      [34, '130', 30_000],
      [59, '186', 25_000],
    ])
    expect(statement).toMatchObject({
      incomeCents: 9_000,
      expenseCents: 55_000,
      profitCents: -46_000,
      withdrawalsCents: 70_000,
      contributionsCents: 4_000,
      outside: [],
    })
  })

  it('comes to the same with an inventory at the end of the year, and names what waits', () => {
    for (const [chart, stock, change] of [
      ['skr03', '3970', '3960'],
      ['skr03', '3980', '3950'],
      ['skr04', '1000', '5885'],
      ['skr04', '1140', '5880'],
      // Written off, it is still what was paid for it.
      ['skr03', '3970', '4892'],
      ['skr04', '1140', '6278'],
    ] as const) {
      const { profitCents, outside } = incomeStatementOf(
        form,
        bookedMovements(chart, [line(stock, 'debit', 8_000), line(change, 'credit', 8_000)], day),
      )

      expect([profitCents, outside], `${chart} ${stock}`).toEqual([0, []])
    }

    for (const [chart, account, bank] of [
      ['skr03', '0980', '1200'],
      ['skr04', '1900', '1800'],
    ] as const) {
      const booked = [line(account, 'debit', 12_000), line(bank, 'credit', 12_000)]

      expect(
        incomeStatementOf(form, bookedMovements(chart, booked, day)).outside,
        `${chart} ${account}`,
      ).toEqual([{ account, cents: 12_000 }])
    }

    for (const [chart, account, bank] of [
      ['skr03', '0990', '1200'],
      ['skr04', '3900', '1800'],
    ] as const) {
      const booked = [line(bank, 'debit', 12_000), line(account, 'credit', 12_000)]

      expect(
        incomeStatementOf(form, bookedMovements(chart, booked, day)).outside,
        `${chart} ${account}`,
      ).toEqual([{ account, cents: -12_000 }])
    }

    // Deferred taxes and the like are for a balance sheet and no money at all.
    expect(
      incomeStatementOf(
        form,
        bookedMovements(
          'skr03',
          [line('0989', 'debit', 12_000), line('0983', 'credit', 12_000)],
          day,
        ),
      ).outside,
    ).toEqual([])
  })

  it('counts tax moved between two accounts of the tax office not at all, and tax set off in both lines', () => {
    const claim = [line('1545', 'debit', 9_000), line('1789', 'credit', 9_000)]
    const refund = [line('1200', 'debit', 9_000), line('1545', 'credit', 9_000)]
    const linesOf = (...entries: (readonly JournalLine[])[]) =>
      incomeStatementOf(
        form,
        entries.flatMap((lines) => bookedMovements('skr03', lines, day)),
      ).lines.map((each) => [each.line, each.cents])

    expect(linesOf(claim)).toEqual([])
    expect(linesOf(claim, refund)).toEqual([[18, 9_000]])
    expect(linesOf([line('1789', 'debit', 9_000), line('1797', 'credit', 9_000)])).toEqual([])
    // A claim that pays a debt, wholly or with money beside it.
    expect(linesOf([line('1780', 'debit', 9_000), line('1545', 'credit', 9_000)])).toEqual([
      [18, 9_000],
      [59, 9_000],
    ])
    expect(
      linesOf([
        line('1780', 'debit', 25_000),
        line('1545', 'credit', 9_000),
        line('1200', 'credit', 16_000),
      ]),
    ).toEqual([
      [18, 9_000],
      [59, 25_000],
    ])
  })

  it('keeps a payment and a refund of one booking apart, and leaves out what was only moved in it', () => {
    const linesOf = (chart: 'skr03' | 'skr04', ...lines: readonly JournalLine[]) =>
      incomeStatementOf(form, bookedMovements(chart, lines, day)).lines.map((each) => [
        each.line,
        each.cents,
      ])

    for (const [chart, vat, bank, moved] of [
      ['skr03', '1780', '1200', '1789'],
      ['skr04', '3820', '1800', '3840'],
    ] as const) {
      const paid = [line(vat, 'debit', 25_000), line(bank, 'credit', 25_000)]
      const back = [line(bank, 'debit', 9_000), line(vat, 'credit', 9_000)]

      expect(linesOf(chart, ...paid, ...back), chart).toEqual([
        [18, 9_000],
        [59, 25_000],
      ])
      // Moved to the account it is paid from, in the same booking.
      expect(
        linesOf(chart, line(moved, 'debit', 25_000), line(vat, 'credit', 25_000), ...paid),
        chart,
      ).toEqual([[59, 25_000]])
      // The same with the difference alone paid.
      expect(
        linesOf(
          chart,
          line(vat, 'debit', 25_000),
          line(vat, 'credit', 9_000),
          line(bank, 'credit', 16_000),
        ),
        chart,
      ).toEqual([
        [18, 9_000],
        [59, 25_000],
      ])
      // On two accounts of the tax office, with the money for each.
      expect(
        linesOf(
          chart,
          line(vat, 'debit', 25_000),
          line(bank, 'credit', 25_000),
          line(bank, 'debit', 9_000),
          line(moved, 'credit', 9_000),
        ),
        chart,
      ).toEqual([
        [18, 9_000],
        [59, 25_000],
      ])
      // Money that has nothing to do with the tax beside it, though as much: the owner puts some in.
      expect(
        linesOf(
          chart,
          line(moved, 'debit', 9_000),
          line(vat, 'credit', 9_000),
          line(bank, 'debit', 9_000),
          line(chart === 'skr03' ? '1890' : '2180', 'credit', 9_000),
        ).filter(([number]) => number === 18 || number === 59),
        chart,
      ).toEqual([])
      // And with another amount.
      expect(
        linesOf(
          chart,
          line(moved, 'debit', 25_000),
          line(vat, 'credit', 25_000),
          line(bank, 'debit', 9_000),
          line(chart === 'skr03' ? '1890' : '2180', 'credit', 9_000),
        ).filter(([number]) => number === 18 || number === 59),
        chart,
      ).toEqual([])
      // Other amounts on both sides are no money.
      expect(
        linesOf(
          chart,
          line(moved, 'debit', 9_000),
          line(vat, 'credit', 9_000),
          line(chart === 'skr03' ? '0210' : '0440', 'debit', 9_000),
          line(chart === 'skr03' ? '0210' : '0440', 'credit', 9_000),
        ),
        chart,
      ).toEqual([])
    }
  })

  it('counts tax given back in its own line, whatever account it waited on', () => {
    for (const [chart, account, bank] of [
      ['skr03', '1545', '1200'],
      ['skr04', '1420', '1800'],
    ] as const) {
      expect(
        incomeStatementOf(
          form,
          bookedMovements(chart, [line(bank, 'debit', 9_000), line(account, 'credit', 9_000)], day),
        ).lines.map((each) => [each.line, each.cents]),
        `${chart} ${account}`,
      ).toEqual([[18, 9_000]])
    }
  })

  it('has the reserves of the tax law in the lines the form keeps for them', () => {
    const booked = [line('2342', 'debit', 5_000), line('2727', 'credit', 3_000)]

    expect(
      incomeStatementOf(form, bookedMovements('skr03', booked, day)).lines.map((each) => [
        each.line,
        each.field,
        each.cents,
      ]),
    ).toEqual([
      [22, '124', 3_000],
      [60, '190', 5_000],
    ])
  })

  it('holds the interest of a small business in its one line, and of others among the tax free', () => {
    const booked = [line('1200', 'debit', 600), line('2650', 'credit', 600)]
    const linesOf = (small: boolean) =>
      incomeStatementOf(form, bookedMovements('skr03', booked, day, small)).lines.map((each) => [
        each.line,
        each.cents,
      ])

    expect(linesOf(true)).toEqual([[12, 600]])
    expect(linesOf(false)).toEqual([[16, 600]])
  })

  it('counts every private account, what was put in apart from what was taken out', () => {
    const of = (chart: 'skr03' | 'skr04', booked: readonly JournalLine[]) => {
      const { withdrawalsCents, contributionsCents, lines } = incomeStatementOf(
        form,
        bookedMovements(chart, booked, day),
      )

      return [withdrawalsCents, contributionsCents, lines.length]
    }

    // 1810 and 2150 hold the taxes of the owner himself.
    expect(
      of('skr03', [
        line('1800', 'debit', 500),
        line('1810', 'debit', 3_000),
        line('1891', 'credit', 700),
      ]),
    ).toEqual([3_500, 700, 0])
    expect(
      of('skr04', [
        line('2100', 'debit', 500),
        line('2150', 'debit', 3_000),
        line('2181', 'credit', 700),
      ]),
    ).toEqual([3_500, 700, 0])
  })

  it('shows what lessens no profit beside the rest, and the way to work taken off', () => {
    const booked = [
      line('4650', 'debit', 7_000),
      line('4654', 'debit', 3_000),
      line('4320', 'debit', 50_000),
      line('4530', 'debit', 20_000),
      line('4678', 'debit', 1_500),
      line('4680', 'credit', 4_000),
      // Donations and taxes on income have no line at all.
      line('2380', 'debit', 10_000),
    ]
    const statement = incomeStatementOf(form, bookedMovements('skr03', booked, day))

    expect(statement.lines.map((each) => [each.line, each.cents, each.nondeductibleCents])).toEqual(
      [
        [64, 7_000, 3_000],
        [68, 0, 50_000],
        [71, 20_000, 0],
        [73, 4_000, 0],
        [74, 1_500, 0],
      ],
    )
    expect(statement.expenseCents).toBe(7_000 + 20_000 - 4_000 + 1_500)
    expect(statement.outside).toEqual([{ account: '2380', cents: 10_000 }])
  })

  it('counts the tax of the first ten days of a year with the year before, and nothing else', () => {
    expect(incomeYearOf('vat_paid', '2027-01-10' as IsoDate, true)).toBe(2026)
    expect(incomeYearOf('vat_refunded', '2027-01-02' as IsoDate, true)).toBe(2026)
    expect(incomeYearOf('vat_paid', '2027-01-11' as IsoDate, true)).toBe(2027)
    expect(incomeYearOf('goods', '2027-01-02' as IsoDate, true)).toBe(2027)
    // The last quarter with the extension is due in February: paid early, it stays where it is.
    expect(incomeYearOf('vat_paid', '2027-01-05' as IsoDate, false)).toBe(2027)
    expect(
      (
        [
          [null, false],
          [1, false],
          [1, true],
          [3, false],
          [3, true],
          [0, false],
        ] as const
      ).map(([months, extended]) => vatDueInJanuary(months, extended)),
    ).toEqual([true, true, true, true, false, false])
  })
})

describe('a booking by hand', () => {
  const problem = (...lines: JournalLine[]) => problemOn(day, ...lines)
  const problemOn = (on: IsoDate, ...lines: JournalLine[]) =>
    journalEntryProblem(
      'skr03',
      { kind: 'manual', bookedOn: on, documentDate: on, text: 'Abschreibung', lines },
      new Set([
        ...['4830', '0210', '4120', '4930', '8200', '1774', '1785', '1789', '2660'],
        ...['1545', '1572', '1577', '1584', '1588'],
      ]),
    )

  it('takes what has no document, and stays off what is kept elsewhere or carries tax', () => {
    expect(problem(line('4830', 'debit', 100), line('0210', 'credit', 100))).toBeNull()
    expect(problem(line('1780', 'debit', 100), line('1200', 'credit', 100))).toBeNull()
    expect(problem(line('1789', 'debit', 100), line('1200', 'credit', 100))).toBeNull()
    expect(problem(line('1200', 'debit', 100), line('2650', 'credit', 100))).toBeNull()
    expect(problem(line('1200', 'debit', 100), line('1545', 'credit', 100))).toBeNull()
    // An own account has no answer before the edition of its chart, and says so.
    expect(
      problemOn('2025-12-31' as IsoDate, line('4120', 'debit', 100), line('1200', 'credit', 100)),
    ).toContain('erst ab 2026')

    for (const [account, word] of [
      ['1000', 'Kassenbuch'],
      ['1400', 'Forderungen'],
      ['1600', 'Verbindlichkeiten'],
      ['8400', 'Umsatzsteuer'],
      ['1576', 'Umsatzsteuer'],
      ['1776', 'Umsatzsteuer'],
      ['1766', 'Umsatzsteuer'],
      ['3400', 'Umsatzsteuer'],
      // Own accounts without an automatic: revenue that needs a tax key, and tax of an acquisition.
      ['8200', 'Umsatzsteuer'],
      ['1774', 'Umsatzsteuer'],
      ['1785', 'Umsatzsteuer'],
      // Input tax that has no line in the statement stays off as well.
      ['1572', 'Umsatzsteuer'],
      ['1577', 'Umsatzsteuer'],
      ['1584', 'Umsatzsteuer'],
      ['1588', 'Umsatzsteuer'],
    ] as const) {
      expect(problem(line(account, 'debit', 100), line('1200', 'credit', 100)), account).toContain(
        word,
      )
    }
  })
})
