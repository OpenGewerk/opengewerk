import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  discountBeside,
  discountOnDay,
  discountsOfTerms,
  discountWithin,
  incomingDiscountCovered,
  incomingDiscountSteps,
  incomingInvoiceProblem,
  type IncomingInvoiceValues,
  type IncomingPosition,
  incomingRatesOn,
  incomingTaxDay,
  incomingTaxLabel,
  missingParticulars,
  openOfIncoming,
  particularsOf,
  positionProblem,
  suggestionOf,
} from './incoming-invoice.js'
import type { InvoiceParty, ReceivedInvoice } from './received-invoice.js'

const today = '2026-10-20'
const rates = { standard: 1900, reduced: 700 }

const position: IncomingPosition = {
  account: '3400',
  tax: 'standard',
  netCents: 10_000,
  taxCents: 1_900,
  jobId: null,
}

const values: IncomingInvoiceValues = {
  supplierId: 's-1',
  number: 'R-4711',
  creditNote: false,
  issuedOn: '2026-10-02',
  suppliedOn: '2026-10-01',
  receivedOn: '2026-10-05',
  dueOn: '2026-11-01',
  discounts: [{ until: '2026-10-12', hundredths: 200, baseCents: null }],
  positions: [position],
}

const problem = (change: Partial<IncomingInvoiceValues>) =>
  incomingInvoiceProblem({ ...values, ...change }, today, rates)

describe('an incoming invoice', () => {
  it('is kept with what it asks for', () => {
    expect(problem({})).toBeNull()
    expect(problem({ suppliedOn: null, dueOn: null, discounts: [] })).toBeNull()
  })

  it.each([
    [{ number: '  ' }, /Rechnungsnummer fehlt/],
    [{ number: '1'.repeat(61) }, /höchstens 60 Zeichen/],
    [{ number: 'R\u0007' }, /Steuerzeichen/],
    [{ issuedOn: '2026-02-30' }, /Rechnungsdatum fehlt/],
    [{ issuedOn: '2026-10-21', receivedOn: '2026-10-21' }, /Zukunft/],
    [{ receivedOn: '2026-10-21' }, /Eingang.*Zukunft|Zukunft.*Eingang/],
    [{ receivedOn: '2026-10-01' }, /nicht vor dem Tag/],
    [{ dueOn: '2026-10-01' }, /Fällig/],
    [{ suppliedOn: '2026-13-01' }, /Kalenders/],
    [{ positions: [] }, /mindestens einen Betrag/],
    [
      { discounts: [{ until: '2026-10-12', hundredths: 200, baseCents: 0 }] },
      /höchstens auf den ganzen/,
    ],
    [
      { discounts: [{ until: '2026-10-12', hundredths: 200, baseCents: 11_901 }] },
      /höchstens auf den ganzen/,
    ],
    [{ positions: [{ ...position, netCents: 0, taxCents: 0 }] }, /größer als null/],
    [{ positions: [{ ...position, netCents: 10.5 }] }, /größer als null/],
    [{ positions: [{ ...position, taxCents: -1 }] }, /ab null/],
    [{ positions: [{ ...position, taxCents: 700 }] }, /passt nicht zum Satz/],
    [{ positions: [{ ...position, tax: 'reverse_charge' }] }, /keine Umsatzsteuer aus/],
    [{ positions: [{ ...position, tax: 'eu_standard' }] }, /gehört diese Auswahl nicht dazu/],
    [{ positions: [{ ...position, tax: 'eu_zero' }] }, /Nullsteuersatz weist/],
    [{ positions: [{ ...position, tax: 'none' }] }, /steht auch keine/],
    [{ positions: [{ ...position, tax: 'import' }] }, /gehört kein Nettobetrag/],
    [{ positions: [{ ...position, tax: 'import', netCents: 0, taxCents: 0 }] }, /größer als null/],
    [
      {
        positions: [position, { ...position, tax: 'import', netCents: 0 }],
        discounts: [{ until: '2026-10-12', hundredths: 200, baseCents: null }],
      },
      /kein Skonto/,
    ],
    [{ discounts: [{ until: '2026-10-01', hundredths: 200, baseCents: null }] }, /Skontofrist/],
    [
      { discounts: [{ until: '2026-10-12', hundredths: 1_001, baseCents: null }] },
      /höchstens bei 10 Prozent/,
    ],
  ] as const)('is refused with %j', (change, said) => {
    expect(problem(change as Partial<IncomingInvoiceValues>)).toMatch(said)
  })

  it('takes the tax on imports alone, whatever it comes to (#1473)', () => {
    const tax = { ...position, tax: 'import', netCents: 0, taxCents: 12_345 } as const

    expect(problem({ positions: [tax], discounts: [] })).toBeNull()
    expect(problem({ positions: [position, tax], discounts: [] })).toBeNull()
  })

  it('takes the cents a supplier rounds line by line', () => {
    expect(problem({ positions: [{ ...position, taxCents: 1_897 }] })).toBeNull()
  })

  it('is open for what was not paid and not taken off', () => {
    expect(openOfIncoming(11_900, [{ amountCents: 5_000, discountCents: 100 }])).toBe(6_800)
  })
})

describe('an e-invoice that does not say its tax', () => {
  it('leaves the amount to whoever enters it, instead of taking none for it', () => {
    const { positions, notes } = suggestionOf(
      { ...received, taxes: received.taxes.map((tax) => ({ ...tax, taxCents: null })) },
      rates,
    )

    expect(positions).toEqual([{ tax: 'standard', netCents: 10_000, taxCents: null }])
    expect(notes).toEqual([expect.stringContaining('keine Umsatzsteuer')])
  })
})

describe('the rates of an invoice', () => {
  it('are those of the day of its supply, not those of today', () => {
    expect(incomingRatesOn('2026-10-05')).toEqual({ standard: 1900, reduced: 700 })
    expect(incomingRatesOn('2020-09-30')).toEqual({ standard: 1600, reduced: 500 })
    expect(incomingRatesOn('1950-01-01')).toBeNull()

    // Supplied in the last days of the lower rates, and billed after them.
    const late = incomingTaxDay({ issuedOn: '2021-01-05', suppliedOn: '2020-12-31' })

    expect(incomingRatesOn(late)).toEqual({ standard: 1600, reduced: 500 })
    expect(incomingTaxDay({ issuedOn: '2021-01-05', suppliedOn: null })).toBe('2021-01-05')
  })

  it('are in the words of the tax, which names them without a figure where no day is known', () => {
    expect(incomingTaxLabel('standard', incomingRatesOn('2026-10-05'))).toBe('19 %')
    expect(incomingTaxLabel('standard', incomingRatesOn('2020-09-30'))).toBe('16 %')
    expect(incomingTaxLabel('reduced', incomingRatesOn('2020-09-30'))).toBe('5 %')
    expect(incomingTaxLabel('standard', null)).toBe('Regelsatz')
  })
})

describe('the account of a part', () => {
  const day = '2026-10-05'
  const refused = (account: string, tax: IncomingPosition['tax'], own: readonly string[] = []) =>
    positionProblem('skr03', { account, tax }, new Set(own), day)

  it('is one the business keeps, for an expense or for something it goes on using', () => {
    expect(refused('3400', 'standard')).toBeNull()
    expect(refused('4970', 'none')).toBeNull()
    expect(refused('4530', 'standard', ['4530'])).toBeNull()
    expect(refused('0420', 'standard', ['0420'])).toBeNull()
    expect(refused('4530', 'standard')).toMatch(/führt dieser Betrieb nicht/)
    expect(refused('8400', 'standard')).toMatch(/sondern auf ein Aufwandskonto/)
  })

  it('is none of those OpenGewerk books itself', () => {
    for (const account of ['1000', '1200', '1360', '1400', '1571', '1574', '1576', '1577']) {
      expect(refused(account, 'standard'), account).not.toBeNull()
    }
  })

  it.each([
    ['skr03', ['1210', '1410', '1575'], '0420', '4530'],
    ['skr04', ['1810', '1210', '1405', '1461'], '0620', '6530'],
  ] as const)('filters own accounts by category in %s', (chart, blocked, equipment, expense) => {
    const own = new Set<string>([...blocked, equipment, expense])
    for (const account of blocked) {
      expect(positionProblem(chart, { account, tax: 'standard' }, own, day), account).not.toBeNull()
    }
    for (const account of [equipment, expense]) {
      expect(positionProblem(chart, { account, tax: 'standard' }, own, day), account).toBeNull()
    }
  })

  it('is no money, no claim and no input tax on an account of the business either', () => {
    for (const account of ['1210', '1370', '1410', '1505', '1530', '1575', '1590']) {
      expect(refused(account, 'standard', [account]), account).not.toBeNull()
    }

    // What it goes on using, what belongs to a later year, what it paid ahead and its stocks.
    for (const account of ['0027', '0599', '0980', '0989', '1510', '1519', '3970', '3989']) {
      expect(refused(account, 'standard', [account]), account).toBeNull()
    }

    const four = (account: string) =>
      positionProblem('skr04', { account, tax: 'standard' }, new Set([account]), day)

    for (const account of ['1210', '1400', '1406', '1460', '1600', '1810', '1890']) {
      expect(four(account), account).not.toBeNull()
    }

    for (const account of ['0135', '0999', '1000', '1180', '1199', '1900', '1949']) {
      expect(four(account), account).toBeNull()
    }
  })

  it('reckons no other tax by itself than the part has', () => {
    expect(refused('3400', 'reduced')).toMatch(/rechnet seine Steuer selbst/)
    expect(refused('3400', 'none')).toMatch(/rechnet seine Steuer selbst/)
    expect(refused('3120', 'reverse_charge')).toBeNull()
    expect(refused('3120', 'standard')).toMatch(/rechnet seine Steuer selbst/)
    expect(refused('3100', 'reverse_charge')).toBeNull()
    expect(refused('3425', 'eu_standard')).toBeNull()
    expect(refused('3420', 'eu_reduced')).toBeNull()
    expect(refused('3123', 'eu_service')).toBeNull()
    // At the zero rate no account reckons a tax: one for goods from the EU would book 19 %.
    expect(refused('3100', 'eu_zero')).toBeNull()
    expect(refused('3425', 'eu_zero')).toMatch(/rechnet seine Steuer selbst/)
    expect(refused('3100', 'import')).toBeNull()
    expect(refused('3400', 'import')).toMatch(/rechnet seine Steuer selbst/)
    expect(refused('3120', 'eu_service')).toMatch(/rechnet seine Steuer selbst/)
    expect(refused('3123', 'reverse_charge')).toMatch(/rechnet seine Steuer selbst/)
    // Both accounts for goods from the EU reckon one kind of tax, each at its own rate.
    expect(refused('3420', 'eu_standard')).toMatch(/rechnet seine Steuer selbst/)
    expect(refused('3425', 'eu_reduced')).toMatch(/rechnet seine Steuer selbst/)
    expect(refused('3425', 'standard')).toMatch(/rechnet seine Steuer selbst/)
    // An own account within the numbers for the other rate.
    expect(refused('3421', 'eu_standard', ['3421'])).toMatch(/rechnet seine Steuer selbst/)
    expect(refused('3421', 'eu_reduced', ['3421'])).toBeNull()
  })
})

describe('the discount of a supplier', () => {
  const discounts = [
    { until: '2026-10-24', hundredths: 200, baseCents: null },
    { until: '2026-10-09', hundredths: 300, baseCents: null },
  ]
  const steps = incomingDiscountSteps({ discounts, grossCents: 119_000 }, () => false)

  it('is the highest one still open on the day, and lasts over a weekend', () => {
    expect(discountOnDay(steps, '2026-10-09')).toMatchObject({ hundredths: 300, cents: 3_570 })
    expect(discountOnDay(steps, '2026-10-10')).toMatchObject({ hundredths: 200, cents: 2_380 })
    // The 24th of October 2026 is a Saturday.
    expect(discountOnDay(steps, '2026-10-26')).toMatchObject({
      hundredths: 200,
      lastDay: '2026-10-26',
    })
    expect(discountOnDay(steps, '2026-10-27')).toBeNull()
  })

  it('is reckoned on the amount the supplier names for it', () => {
    const [step] = incomingDiscountSteps(
      {
        discounts: [{ until: '2026-10-09', hundredths: 200, baseCents: 1_000 }],
        grossCents: 11_900,
      },
      () => false,
    )

    expect(step?.cents).toBe(20)
  })

  // 1.190 euros, with 3 % until the 12th and 2 % until the 26th.
  const grossCents = 119_000
  const three = { cents: 3_570, lastDay: '2026-10-12' }
  const two = { cents: 2_380, lastDay: '2026-10-26' }
  const paid = (amountCents: number, discountCents: number, paidOn = '2026-10-20') => ({
    paidOn,
    amountCents,
    discountCents,
  })
  const of = (
    payments: readonly ReturnType<typeof paid>[],
    steps: readonly (typeof three)[] = [two],
  ) => ({ grossCents, steps, payments })

  it('goes with a payment of a part by its share, so that two take one between them', () => {
    expect(discountBeside(of([]), '2026-10-20', 116_620)).toBe(2_380)
    expect(discountWithin(of([]), '2026-10-20', 119_000)).toBe(2_380)
    // 500 euros of it bring 10,20 of the 23,80 along.
    expect(discountBeside(of([]), '2026-10-20', 50_000)).toBe(1_020)
    expect(discountWithin(of([]), '2026-10-20', 51_020)).toBe(1_020)

    const rest = 119_000 - 51_020

    expect(discountWithin(of([paid(50_000, 1_020)]), '2026-10-21', rest)).toBe(1_360)
    expect(discountBeside(of([paid(50_000, 1_020)]), '2026-10-21', rest - 1_360)).toBe(1_360)
  })

  it('brings with the rest what a payment in time left out, and nothing for one too late', () => {
    expect(discountWithin(of([paid(50_000, 0)]), '2026-10-21', 69_000)).toBe(2_380)
    expect(discountBeside(of([paid(50_000, 0)]), '2026-10-21', 69_000 - 2_380)).toBe(2_380)
    // Paid after the last day, those 500 euros earn none of it.
    expect(discountWithin(of([paid(50_000, 0, '2026-10-27')]), '2026-10-21', 69_000)).toBe(1_380)
    expect(discountWithin(of([]), '2026-10-27', 119_000)).toBe(0)
    // Of 1.180 euros the 23,80 were left out: the 10 euros left take no more than 10 of them.
    expect(discountWithin(of([paid(118_000, 0)]), '2026-10-21', 1_000)).toBe(1_000)
    // Where more came off before than was earned, nothing is left, and never less.
    expect(discountWithin(of([paid(50_000, 3_000)]), '2026-10-21', 1_000)).toBe(0)
    expect(discountBeside(of([paid(50_000, 3_000)]), '2026-10-21', 1_000)).toBe(0)
  })

  it('is earned by the payments that are left once one is taken back, or not', () => {
    // The rest took what the first payment had left out; without the first it took too much.
    expect(incomingDiscountCovered(of([paid(50_000, 0), paid(66_620, 2_380)]))).toBe(true)
    expect(incomingDiscountCovered(of([paid(66_620, 2_380)]))).toBe(false)
    // Each with its own share, either may go.
    expect(incomingDiscountCovered(of([paid(50_000, 1_020)]))).toBe(true)
    expect(incomingDiscountCovered(of([paid(66_620, 1_360)]))).toBe(true)
    expect(incomingDiscountCovered(of([]))).toBe(true)
  })

  it('goes by the discount of the day of each payment, whichever was entered first', () => {
    // 500 euros with 3 % on the 12th take nothing of the 2 % of the rest.
    const first = paid(50_000, 1_546, '2026-10-12')
    const rest = 119_000 - 51_546

    expect(discountBeside(of([], [three, two]), '2026-10-12', 50_000)).toBe(1_546)
    expect(discountWithin(of([first], [three, two]), '2026-10-20', rest)).toBe(1_349)
    expect(discountBeside(of([first], [three, two]), '2026-10-20', rest - 1_349)).toBe(1_349)

    // Entered the other way round, no share comes off twice.
    const entered = [paid(100_000, 0, '2026-10-10'), paid(1_000, 3_020, '2026-10-20')]

    // 30,00 + 0,80 + 4,49 earned, less the 30,20 that came off.
    expect(discountWithin(of(entered, [three, two]), '2026-10-12', 14_980)).toBe(510)
  })

  it('is let through as it is worked out, for any payments, and never comes to more than one', () => {
    const days = ['2026-10-10', '2026-10-12', '2026-10-20', '2026-10-26', '2026-10-30'] as const

    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 50_000_000 }),
        fc.integer({ min: 1, max: 1_000 }),
        fc.integer({ min: 0, max: 1_000 }),
        fc.array(
          fc.record({
            percent: fc.integer({ min: 1, max: 100 }),
            taking: fc.boolean(),
            paidOn: fc.constantFrom(...days),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        (gross, high, low, parts) => {
          const cents = (hundredths: number) => Math.round((gross * hundredths) / 10_000)
          const steps = [
            { cents: cents(Math.max(high, low)), lastDay: '2026-10-12' },
            { cents: cents(Math.min(high, low)), lastDay: '2026-10-26' },
          ] as const
          const payments: ReturnType<typeof paid>[] = []

          for (const { percent, taking, paidOn } of parts) {
            const invoice = { grossCents: gross, steps, payments }
            const open = openOfIncoming(gross, payments)
            const most = discountWithin(invoice, paidOn, open)
            const amountCents = Math.round(((open - most) * percent) / 100)

            // Nothing comes off a rest but the rest.
            expect(most).toBeLessThanOrEqual(open)

            if (amountCents <= 0) {
              continue
            }

            const beside = taking
              ? Math.min(discountBeside(invoice, paidOn, amountCents), open - amountCents)
              : 0

            expect(beside).toBeLessThanOrEqual(
              discountWithin(invoice, paidOn, amountCents + beside),
            )
            payments.push(paid(amountCents, beside, paidOn))
          }

          expect(openOfIncoming(gross, payments)).toBeGreaterThanOrEqual(0)
          // Together no more than the higher one, and no more than each earned.
          expect(payments.reduce((sum, each) => sum + each.discountCents, 0)).toBeLessThanOrEqual(
            steps[0].cents,
          )
        },
      ),
      { numRuns: 1_000 },
    )
  })

  it('is read out of the terms of an XRechnung', () => {
    expect(
      discountsOfTerms(
        '#SKONTO#TAGE=10#PROZENT=3.00#\n#SKONTO#TAGE=14#PROZENT=2.00#BASISBETRAG=10.00#\nZahlbar in 30 Tagen',
        '2026-10-02',
      ),
    ).toEqual([
      { until: '2026-10-12', hundredths: 300, baseCents: null },
      { until: '2026-10-16', hundredths: 200, baseCents: 1_000 },
    ])
    // A discount on nothing, or on an amount taken back, is none.
    expect(
      discountsOfTerms('#SKONTO#TAGE=14#PROZENT=2.00#BASISBETRAG=-10.00#', '2026-10-02'),
    ).toEqual([])
    expect(discountsOfTerms('Zahlbar sofort', '2026-10-02')).toEqual([])
    expect(discountsOfTerms('#SKONTO#TAGE=10#PROZENT=99.00#', '2026-10-02')).toEqual([])
    expect(discountsOfTerms('#SKONTO#TAGE=10#PROZENT=3.00#', null)).toEqual([])
  })
})

const party: InvoiceParty = {
  name: 'Elektro Großhandel Süd GmbH',
  tradingName: null,
  vatId: 'DE123456789',
  taxNumber: null,
  registration: null,
  identifier: null,
  street: 'Industriestraße 4',
  addition: null,
  postalCode: '68535',
  city: 'Edingen',
  country: 'DE',
  contactName: null,
  phone: null,
  email: null,
  electronicAddress: null,
}

const received: ReceivedInvoice = {
  syntax: 'cii',
  specification: null,
  number: 'R-4711',
  type: '380',
  issuedOn: '2026-10-02',
  dueOn: '2026-11-01',
  deliveredOn: '2026-10-01',
  periodFrom: null,
  periodUntil: null,
  currency: 'EUR',
  buyerReference: null,
  orderReference: null,
  notes: [],
  precedes: [],
  seller: party,
  representativeVatId: null,
  buyer: { ...party, name: 'Elektro Kohm GmbH', vatId: null },
  lines: [
    {
      number: '1',
      name: 'NYM-J 3x1,5',
      description: null,
      sellerArticle: null,
      standardArticle: null,
      note: null,
      quantity: '100',
      unit: 'MTR',
      unitPrice: '1.00',
      priceBase: null,
      netCents: 10_000,
      category: 'S',
      rate: '19',
    },
  ],
  allowances: [],
  taxes: [{ category: 'S', rate: '19.00', taxableCents: 10_000, taxCents: 1_900, exemption: null }],
  totals: {
    linesCents: 10_000,
    allowancesCents: null,
    chargesCents: null,
    netCents: 10_000,
    taxCents: 1_900,
    grossCents: 11_900,
    prepaidCents: null,
    roundingCents: null,
    payableCents: 11_900,
  },
  payments: [],
  paymentTerms: '#SKONTO#TAGE=10#PROZENT=2.00#',
  attachments: [],
  unread: [],
}

describe('what an e-invoice brings along', () => {
  it('fills the form: number, days, discount and a part for each rate', () => {
    expect(suggestionOf(received, rates)).toMatchObject({
      number: 'R-4711',
      creditNote: false,
      issuedOn: '2026-10-02',
      suppliedOn: '2026-10-01',
      dueOn: '2026-11-01',
      discounts: [{ until: '2026-10-12', hundredths: 200, baseCents: null }],
      positions: [{ tax: 'standard', netCents: 10_000, taxCents: 1_900 }],
      notes: [],
    })
    expect(
      suggestionOf(
        {
          ...received,
          taxes: [
            ...received.taxes,
            { category: 'S', rate: '7', taxableCents: 2_000, taxCents: 140, exemption: null },
          ],
          totals: { ...received.totals, grossCents: 14_040, payableCents: 14_040 },
        },
        rates,
      ).positions,
    ).toEqual([
      { tax: 'standard', netCents: 10_000, taxCents: 1_900 },
      { tax: 'reduced', netCents: 2_000, taxCents: 140 },
    ])
  })

  it('knows section 13b, an invoice without tax and a credit note', () => {
    const of = (category: string, change: Partial<ReceivedInvoice> = {}) =>
      suggestionOf(
        {
          ...received,
          taxes: [{ category, rate: '0', taxableCents: 10_000, taxCents: 0, exemption: 'x' }],
          totals: { ...received.totals, grossCents: 10_000 },
          ...change,
        },
        rates,
      )

    expect(of('AE').positions).toEqual([{ tax: 'reverse_charge', netCents: 10_000, taxCents: 0 }])
    // Software from Ireland: a service from the EU has a line of its own in the return.
    const abroad = of('AE', { seller: { ...received.seller, country: 'IE' } })

    expect(abroad.positions).toEqual([{ tax: 'eu_service', netCents: 10_000, taxCents: 0 }])
    // Work at a building here is no such service, which the file does not tell.
    const building = expect.stringMatching(
      /Geht es um Arbeiten an einem Gebäude oder Grundstück in Deutschland, bitte „§ 13b UStG“ wählen/,
    )

    expect(abroad.notes).toContainEqual(building)
    expect(of('AE').notes).not.toContainEqual(building)
    expect(of('E').positions).toEqual([{ tax: 'none', netCents: 10_000, taxCents: 0 }])
    expect(of('E', { type: '381' }).creditNote).toBe(true)
  })

  it.each([
    [{ currency: 'CHF' }, /CHF/],
    [
      { taxes: [{ category: 'S', rate: '16', taxableCents: 1, taxCents: 0, exemption: null }] },
      /weder der allgemeine/,
    ],
    [
      { taxes: [{ category: 'S', rate: '19', taxableCents: -1, taxCents: 0, exemption: null }] },
      /nicht über null/,
    ],
    [
      { totals: { ...received.totals, grossCents: 12_000, payableCents: 12_000 } },
      /ergibt nicht den Betrag/,
    ],
    [
      { totals: { ...received.totals, prepaidCents: 5_000, payableCents: 6_900 } },
      /über 119,00\u00a0€, zu zahlen sind laut Rechnung noch 69,00\u00a0€/,
    ],
  ] as const)('says what keeps its values from being taken as they are: %j', (change, said) => {
    const { notes } = suggestionOf({ ...received, ...(change as Partial<ReceivedInvoice>) }, rates)

    expect(notes.some((note) => said.test(note))).toBe(true)
  })

  it('leaves the amounts of another currency to whoever enters them in euros', () => {
    const onAmounts = [7, 10, 14].map(
      (days) => `#SKONTO#TAGE=${String(days)}#PROZENT=1.00#BASISBETRAG=50.00#\n`,
    )
    const terms = `${onAmounts.join('')}#SKONTO#TAGE=21#PROZENT=2.00#\n`
    const inEuros = suggestionOf({ ...received, paymentTerms: terms }, rates)
    const inFrancs = suggestionOf({ ...received, paymentTerms: terms, currency: 'CHF' }, rates)

    expect(inEuros.positions.length).toBeGreaterThan(0)
    // As many as the form has places for, the first of them.
    expect(inEuros.discounts.map((each) => each.hundredths)).toEqual([100, 100, 100])
    expect(new Set(inEuros.discounts.map((each) => each.until)).size).toBe(3)
    expect(inFrancs.positions).toEqual(
      inEuros.positions.map(({ tax }) => ({ tax, netCents: null, taxCents: null })),
    )
    // A share is one in any currency, an amount it is of is not.
    expect(inFrancs.discounts.map((each) => each.hundredths)).toEqual([200])
  })

  it('names what is paid already in the currency of the invoice, whatever it says that is', () => {
    const { notes } = suggestionOf(
      {
        ...received,
        currency: 'Franken',
        totals: { ...received.totals, prepaidCents: 5_000, payableCents: 6_900 },
      },
      rates,
    )

    expect(notes.at(-1)).toContain('über 119,00\u00a0Franken, zu zahlen')
  })

  it('proposes the usual rate for goods from another country of the EU, and says whose tax it is', () => {
    const { positions, notes } = suggestionOf(
      {
        ...received,
        taxes: [{ category: 'K', rate: '0', taxableCents: 10_000, taxCents: 0, exemption: 'x' }],
        totals: { ...received.totals, taxCents: 0, grossCents: 10_000, payableCents: 10_000 },
      },
      rates,
    )

    expect(positions).toEqual([{ tax: 'eu_standard', netCents: 10_000, taxCents: 0 }])
    expect(notes).toEqual([expect.stringMatching(/Erwerbsteuer \(§ 1a UStG\) schuldet ihr selbst/)])
  })
})

describe('the particulars of an invoice (section 14 (4) UStG)', () => {
  it('are read off an e-invoice', () => {
    expect(missingParticulars(particularsOf(received), 30_000, [position])).toEqual([])
    expect(
      missingParticulars(
        particularsOf({
          ...received,
          deliveredOn: null,
          seller: { ...party, vatId: null },
        }),
        30_000,
        [position],
      ),
    ).toEqual(['tax_number', 'supplied_on'])
    // A name and a town are no address, and a rate without its tax shows none.
    expect(
      missingParticulars(
        particularsOf({
          ...received,
          seller: { ...party, postalCode: null, street: null },
          buyer: { ...party, street: null },
          taxes: received.taxes.map((tax) => ({ ...tax, taxCents: null })),
        }),
        30_000,
        [position],
      ),
    ).toEqual(['seller', 'rates'])
  })

  it('are fewer on an invoice up to 250 euros, but not under section 13b', () => {
    const shown = new Set(['seller', 'issued_on', 'supply', 'rates'] as const)

    expect(missingParticulars(shown, 25_000, [position])).toEqual([])
    expect(missingParticulars(shown, 25_001, [position])).toEqual([
      'buyer',
      'tax_number',
      'number',
      'supplied_on',
    ])
    expect(missingParticulars(shown, 25_000, [{ tax: 'reverse_charge' }])).toHaveLength(4)
    expect(missingParticulars(shown, 25_000, [{ tax: 'eu_standard' }])).toHaveLength(4)
    expect(missingParticulars(shown, 25_000, [{ tax: 'eu_zero' }])).toHaveLength(4)
  })

  it('are asked of no notice of the customs office, but of a carrier who bills his work with it (#1473)', () => {
    const none = new Set<never>()

    expect(missingParticulars(none, 90_000, [{ tax: 'import' }, { tax: 'none' }])).toEqual([])
    expect(missingParticulars(none, 90_000, [{ tax: 'none' }])).toHaveLength(8)
    expect(missingParticulars(none, 90_000, [{ tax: 'import' }, position])).toHaveLength(8)
  })
})
