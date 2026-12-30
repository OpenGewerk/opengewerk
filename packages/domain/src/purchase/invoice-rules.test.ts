import { describe, expect, it } from 'vitest'

import { invoiceFindings, rateOf } from './invoice-rules.js'
import {
  centsOfAmount,
  decimalOf,
  type InvoiceParty,
  type ReceivedInvoice,
} from './received-invoice.js'

const party: InvoiceParty = {
  name: 'Elektro-Großhandel Müller',
  tradingName: null,
  vatId: 'DE123456789',
  taxNumber: null,
  registration: null,
  identifier: null,
  street: 'Industriestraße 5',
  addition: null,
  postalCode: '68169',
  city: 'Mannheim',
  country: 'DE',
  contactName: 'Jana Öztürk',
  phone: '0621 1234-0',
  email: 'rechnung@grosshandel.example',
  electronicAddress: null,
}

const line = {
  number: '1',
  name: 'NYM-J 3x1,5',
  description: null,
  sellerArticle: null,
  standardArticle: null,
  note: null,
  quantity: '250',
  unit: 'MTR',
  unitPrice: '0.40',
  priceBase: null,
  netCents: 10_000,
  category: 'S',
  rate: '19',
} as const

const tax = {
  category: 'S',
  rate: '19.00',
  taxableCents: 10_000,
  taxCents: 1_900,
  exemption: null,
} as const

/** An XRechnung with one line that holds together. */
const whole: ReceivedInvoice = {
  syntax: 'ubl',
  specification: 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
  number: 'RG-1',
  type: '380',
  issuedOn: '2026-12-01',
  dueOn: '2026-12-31',
  deliveredOn: null,
  periodFrom: null,
  periodUntil: null,
  currency: 'EUR',
  buyerReference: 'Auftrag 42',
  orderReference: null,
  notes: [],
  precedes: [],
  seller: party,
  representativeVatId: null,
  buyer: { ...party, name: 'Nordwind Elektro', vatId: 'DE987654321' },
  lines: [line],
  allowances: [],
  taxes: [tax],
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
  payments: [
    { means: '58', iban: 'DE02120300000000202051', accountName: null, bic: null, reference: null },
  ],
  paymentTerms: null,
  attachments: [],
  unread: [],
}

const rules = (change: Partial<ReceivedInvoice>) =>
  invoiceFindings({ ...whole, ...change }).map((finding) => finding.rule)
const texts = (change: Partial<ReceivedInvoice>) =>
  invoiceFindings({ ...whole, ...change }).map((finding) => finding.text)
const totals = (change: Partial<ReceivedInvoice['totals']>) => ({ ...whole.totals, ...change })

describe('an amount as a file writes it', () => {
  it('is a number of cents with a point and up to two places that say something', () => {
    expect(
      ['12.50', '12.5', '12', '-3', '+3.01', '12.500', '0.00', '-0.00', ' 7.10 '].map(
        centsOfAmount,
      ),
    ).toEqual([1_250, 1_250, 1_200, -300, 301, 1_250, 0, 0, 710])
    expect(
      ['12,50', '1e3', '12.505', '', '--3', '1 000', 'NaN', '99999999999999'].map(centsOfAmount),
    ).toEqual(Array.from({ length: 8 }, () => null))
  })

  it('may begin or end with its point, as XML Schema lets a number', () => {
    expect([centsOfAmount('.05'), centsOfAmount('5.'), centsOfAmount('-.5')]).toEqual([5, 500, -50])
    expect([centsOfAmount('.'), centsOfAmount('-'), centsOfAmount('')]).toEqual([null, null, null])
  })

  it('is a rate, a quantity or a price with every place it has', () => {
    expect(['19', '19.00', '0.12345', '.5', '7.', '-3.2'].map(decimalOf)).toEqual([
      '19',
      '19.00',
      '0.12345',
      '0.5',
      '7',
      '-3.2',
    ])
    expect(
      ['19,00', 'viel', '1.234,56', '1e3', '.', '', '0'.repeat(200_000)].map(decimalOf),
    ).toEqual(Array.from({ length: 7 }, () => null))
  })

  it('is a rate with or without places', () => {
    expect(['19', '19.00', '7.5', '0019', '-19', '1900', '19 %', '', null].map(rateOf)).toEqual([
      19,
      19,
      7.5,
      19,
      -19,
      1_900,
      null,
      null,
      null,
    ])
  })
})

describe('the rules of EN 16931', () => {
  it('find nothing in an invoice that holds together', () => {
    expect(invoiceFindings(whole)).toEqual([])
  })

  it('name what has to be there and is not', () => {
    expect(
      rules({
        specification: null,
        number: null,
        issuedOn: null,
        type: null,
        currency: null,
        seller: { ...party, name: null, vatId: null, country: null },
        buyer: { ...party, name: null, country: null },
        dueOn: null,
      }),
    ).toEqual([
      'BR-01',
      'BR-02',
      'BR-03',
      'BR-04',
      'BR-05',
      'BR-06',
      'BR-07',
      'BR-09',
      'BR-11',
      'BR-CO-26',
    ])
    expect(
      rules({
        totals: totals({ linesCents: null, netCents: null, grossCents: null, payableCents: null }),
      }),
    ).toEqual(['BR-12', 'BR-13', 'BR-14', 'BR-15'])
    expect(rules({ lines: [], taxes: [] })).toEqual(['BR-16', 'BR-CO-10', 'BR-CO-14', 'BR-CO-18'])
  })

  it('name a value that cannot be read once, and not as missing', () => {
    expect(
      invoiceFindings({
        ...whole,
        dueOn: null,
        totals: totals({ payableCents: null }),
        unread: [
          { term: 'BT-9', value: '31.12.2026' },
          { term: 'BT-115', value: '119,00' },
        ],
      }),
    ).toEqual([
      { rule: 'BT-9', text: 'Das Fälligkeitsdatum ist nicht lesbar: „31.12.2026“.' },
      { rule: 'BT-115', text: 'Der Zahlbetrag ist nicht lesbar: „119,00“.' },
    ])
  })

  it('name a value that is missing beside one of its kind that cannot be read', () => {
    const without = { ...line, quantity: null, unitPrice: null }

    expect(
      rules({
        lines: [
          { ...without, netCents: 4_000 },
          { ...without, number: '2', netCents: 6_000 },
        ],
        unread: [
          { term: 'BT-129', value: 'viel', place: 0 },
          { term: 'BT-146', value: '0,40', place: 1 },
        ],
      }),
    ).toEqual(['BT-129', 'BT-146', 'BR-26', 'BR-22'])
    expect(
      rules({
        taxes: [tax, { ...tax, rate: null, taxableCents: 0, taxCents: 0 }],
        unread: [{ term: 'BT-119', value: '19,00', place: 0 }],
      }),
    ).toEqual(['BT-119', 'BR-48'])
  })

  it('keep a text of the file short wherever they repeat it', () => {
    const currency = 'X'.repeat(100_000)
    const findings = texts({
      currency,
      number: null,
      totals: totals({ payableCents: 1 }),
      taxes: [{ ...tax, taxCents: 1 }],
    })

    expect(findings.length).toBeGreaterThan(2)
    expect(Math.max(...findings.map((text) => text.length))).toBeLessThan(250)
  })

  it('name what is missing at a line by its number, or its place', () => {
    const empty = { ...line, name: null, quantity: null, unit: null, unitPrice: null }

    expect(
      texts({
        lines: [
          { ...line, netCents: 4_000 },
          { ...empty, number: null, netCents: 6_000 },
        ],
      }),
    ).toEqual([
      'Position 2 hat keine Nummer.',
      'Position 2 hat keine Menge.',
      'Position 2 hat keine Einheit.',
      'Position 2 sagt nicht, was geliefert oder geleistet wurde.',
      'Position 2 hat keinen Einzelpreis.',
    ])
    expect(rules({ lines: [{ ...line, unitPrice: '-0.40' }] })).toEqual(['BR-27'])
    expect(rules({ lines: [{ ...line, unitPrice: '-0.00' }] })).toEqual([])
  })

  it('add the invoice up, each total from the ones before it', () => {
    expect(
      texts({ totals: totals({ linesCents: 9_999, netCents: 9_999, grossCents: 11_899 }) }),
    ).toEqual([
      'Die Summe der Positionen ist mit 99,99 Euro angegeben, rechnerisch sind es 100,00 Euro.',
      'Der Zahlbetrag ist mit 119,00 Euro angegeben, rechnerisch sind es 118,99 Euro.',
    ])
    expect(
      rules({ totals: totals({ netCents: 9_000, grossCents: 10_900, payableCents: 10_900 }) }),
    ).toEqual(['BR-CO-13'])
    expect(
      rules({ totals: totals({ taxCents: 1_901, grossCents: 11_901, payableCents: 11_901 }) }),
    ).toEqual(['BR-CO-14'])
    expect(rules({ totals: totals({ grossCents: 11_950, payableCents: 11_950 }) })).toEqual([
      'BR-CO-15',
    ])
    expect(rules({ totals: totals({ prepaidCents: 5_000 }) })).toEqual(['BR-CO-16'])
    expect(rules({ totals: totals({ prepaidCents: 5_000, payableCents: 6_900 }) })).toEqual([])
    expect(rules({ totals: totals({ roundingCents: 5, payableCents: 11_905 }) })).toEqual([])
  })

  it('ask for the sum of the tax where its breakdown has one', () => {
    const without = { taxCents: null, grossCents: 10_000, payableCents: 10_000 }

    expect(texts({ totals: totals(without) })).toEqual([
      'Die Summe der Umsatzsteuer fehlt, rechnerisch sind es 19,00 Euro.',
    ])
    // Nothing is charged, and a file may leave a sum of nothing out.
    expect(
      rules({
        lines: [{ ...line, category: 'E', rate: '0' }],
        taxes: [{ ...tax, category: 'E', rate: '0', taxCents: 0, exemption: '§ 4 UStG' }],
        totals: totals(without),
      }),
    ).toEqual([])
    expect(
      rules({
        totals: totals(without),
        unread: [{ term: 'BT-110', value: '19,00' }],
      }),
    ).toEqual(['BT-110'])
  })

  it('add up allowances and charges, also where their total is left out', () => {
    const discount = {
      charge: false,
      amountCents: 1_000,
      reason: 'Rabatt',
      category: 'S',
      rate: '19',
    }
    const freight = {
      charge: true,
      amountCents: 1_500,
      reason: 'Fracht',
      category: 'S',
      rate: '19',
    }
    const adjusted = {
      allowances: [discount, freight],
      taxes: [{ ...tax, taxableCents: 10_500, taxCents: 1_995 }],
      totals: totals({
        allowancesCents: 1_000,
        chargesCents: 1_500,
        netCents: 10_500,
        taxCents: 1_995,
        grossCents: 12_495,
        payableCents: 12_495,
      }),
    }

    expect(rules(adjusted)).toEqual([])
    expect(rules({ ...adjusted, totals: { ...adjusted.totals, allowancesCents: null } })).toEqual([
      'BR-CO-11',
      'BR-CO-13',
    ])
    expect(rules({ ...adjusted, allowances: [discount, { ...freight, reason: null }] })).toEqual([
      'BR-38',
    ])
  })

  it('work the tax out of its rate, and leave a euro for how it was rounded', () => {
    const at = (taxCents: number) => ({
      taxes: [{ ...tax, taxCents }],
      totals: totals({
        taxCents,
        grossCents: 10_000 + taxCents,
        payableCents: 10_000 + taxCents,
      }),
    })

    expect(rules(at(1_999))).toEqual([])
    expect(texts(at(700))).toEqual([
      'Der Steuersatz 19 % ergibt auf 100,00 Euro eine Steuer von 19,00 Euro, angegeben sind 7,00 Euro.',
    ])
  })

  it.each([
    ['ubl', 'S', '19', 1_999, []],
    ['ubl', 'S', '19', 2_000, ['BR-CO-17']],
    ['cii', 'S', '19', 1_999, []],
    // Allowed by the rule for every rate, and not by the one for this.
    ['cii', 'S', '19', 2_000, ['BR-S-09']],
    ['cii', 'S', '19', 1_800, ['BR-S-09']],
    ['cii', 'S', '19', 2_001, ['BR-CO-17']],
    ['cii', 'L', '7', 800, []],
    ['cii', 'L', '7', 801, ['BR-CO-17']],
    ['cii', 'L', '0', 49, []],
    ['cii', 'L', '0', 50, ['BR-CO-17']],
    ['cii', 'L', '0', -50, []],
    ['cii', 'L', '0', -51, ['BR-CO-17']],
    ['ubl', 'L', '0', -50, []],
    ['cii', 'L', '0', 100, ['BR-CO-17']],
    ['ubl', 'L', '0', 50, ['BR-CO-17']],
  ] as const)(
    'stop at a whole euro as the standard does: %s, %s at %s percent, %s cents',
    (syntax, category, rate, taxCents, expected) => {
      expect(
        rules({
          syntax,
          lines: [{ ...line, category, rate }],
          taxes: [{ ...tax, category, rate, taxCents }],
          totals: totals({
            taxCents,
            grossCents: 10_000 + taxCents,
            payableCents: 10_000 + taxCents,
          }),
        }),
      ).toEqual(expected)
    },
  )

  it('hold the sum of each rate against the lines taxed at it', () => {
    const reduced = { ...line, number: '2', rate: '7', netCents: 5_000 }

    expect(
      texts({
        lines: [{ ...line, netCents: 5_000 }, reduced],
        taxes: [tax],
      }),
    ).toEqual([
      'In der Aufstellung der Umsatzsteuer fehlt der Satz 7 %.',
      'Der Steuersatz 19 % rechnet mit 100,00 Euro, die Positionen dazu ergeben 50,00 Euro.',
    ])
  })

  it('hold what is not taxed to the cent, where a rate has a euro to itself', () => {
    const free = { ...line, category: 'E', rate: '0' }
    const row = { ...tax, category: 'E', rate: '0', taxCents: 0, exemption: '§ 4 UStG' }
    const sums = totals({ taxCents: 0, grossCents: 10_000, payableCents: 10_000 })

    expect(rules({ lines: [free], taxes: [row], totals: sums })).toEqual([])
    expect(
      rules({ lines: [free], taxes: [{ ...row, taxableCents: 10_001 }], totals: sums }),
    ).toEqual(['BR-E-08'])
    expect(rules({ taxes: [{ ...tax, taxableCents: 10_099 }] })).toEqual([])
    expect(rules({ taxes: [{ ...tax, taxableCents: 10_100 }] })).toEqual(['BR-S-08'])
  })

  it('ask for a row in the breakdown for every way to be taxed, and for one without a rate', () => {
    const row = { ...tax, category: 'Z', rate: '0', taxableCents: 5_000, taxCents: 0 }
    const mixed = {
      lines: [
        { ...line, netCents: 5_000 },
        { ...line, number: '2', netCents: 5_000, category: 'Z', rate: '0' },
      ],
      totals: totals({ taxCents: 950, grossCents: 10_950, payableCents: 10_950 }),
    }
    const standard = { ...tax, taxableCents: 5_000, taxCents: 950 }

    expect(rules({ ...mixed, taxes: [standard, row] })).toEqual([])
    expect(texts({ ...mixed, taxes: [standard] })).toEqual([
      'In der Aufstellung der Umsatzsteuer fehlt die Zeile „Nullsatz“.',
    ])
    expect(
      rules({
        ...mixed,
        taxes: [standard, { ...row, taxableCents: 2_000 }, { ...row, taxableCents: 3_000 }],
      }),
    ).toContain('BR-Z-01')
    // Two rates of the same tax are two rows.
    expect(
      rules({
        lines: [
          { ...line, netCents: 5_000 },
          { ...line, number: '2', netCents: 5_000, rate: '7' },
        ],
        taxes: [standard, { ...standard, rate: '7', taxCents: 350 }],
        totals: totals({ taxCents: 1_300, grossCents: 11_300, payableCents: 11_300 }),
      }),
    ).toEqual([])
  })

  it('ask for one row in the breakdown for each rate', () => {
    const lines = [
      { ...line, netCents: 5_000 },
      { ...line, number: '2', netCents: 5_000, rate: '7' },
    ]
    const at19 = { ...tax, taxableCents: 5_000, taxCents: 950 }

    expect(
      texts({
        lines,
        taxes: [at19],
        totals: totals({ taxCents: 950, grossCents: 10_950, payableCents: 10_950 }),
      }),
    ).toEqual(['In der Aufstellung der Umsatzsteuer fehlt der Satz 7 %.'])
    // Without its rate a row may be the one for it, and says so itself.
    expect(
      texts({
        lines,
        taxes: [at19, { ...at19, rate: null, taxCents: 350 }],
        totals: totals({ taxCents: 1_300, grossCents: 11_300, payableCents: 11_300 }),
      }).join(' '),
    ).not.toContain('fehlt der Satz')
    expect(
      texts({
        lines,
        taxes: [
          { ...at19, rate: null },
          { ...at19, rate: null, taxCents: 350 },
        ],
        totals: totals({ taxCents: 1_300, grossCents: 11_300, payableCents: 11_300 }),
      }).join(' '),
    ).not.toContain('mehrere Zeilen')
    expect(
      texts({
        taxes: [tax, { ...tax, rate: '19' }],
        totals: totals({ taxCents: 3_800, grossCents: 13_800, payableCents: 13_800 }),
      }),
    ).toContain('Die Aufstellung der Umsatzsteuer hat mehrere Zeilen zu 19 %, erlaubt ist eine.')
  })

  it('take no rate below nothing, and name the rule of the islands as the standard does', () => {
    expect(
      texts({
        lines: [{ ...line, rate: '-19' }],
        taxes: [{ ...tax, rate: '-19', taxCents: -1_900 }],
        totals: totals({ taxCents: -1_900, grossCents: 8_100, payableCents: 8_100 }),
      }),
    ).toEqual([
      'Position 1 hat den normalen Steuersatz und nennt dafür keinen über 0 %.',
      'Der Steuersatz -19 % ist kleiner als 0 %.',
    ])

    for (const [category, family] of [
      ['L', 'IG'],
      ['M', 'IP'],
    ] as const) {
      expect(
        rules({
          lines: [{ ...line, category, rate: '7' }],
          taxes: [{ ...tax, category, rate: '7', taxableCents: 5_000, taxCents: 350 }],
          totals: totals({ taxCents: 350, grossCents: 10_350, payableCents: 10_350 }),
        }),
      ).toContain(`BR-${family}-08`)
    }
  })

  it('ask for a reason and both numbers where the customer owes the tax', () => {
    const reverse = {
      lines: [{ ...line, category: 'AE', rate: '0' }],
      taxes: [{ ...tax, category: 'AE', rate: '0', taxCents: 0, exemption: '§ 13b UStG' }],
      totals: totals({ taxCents: 0, grossCents: 10_000, payableCents: 10_000 }),
    }

    expect(rules(reverse)).toEqual([])
    expect(
      rules({ ...reverse, taxes: reverse.taxes.map((each) => ({ ...each, exemption: null })) }),
    ).toEqual(['BR-AE-10'])
    expect(rules({ ...reverse, buyer: { ...whole.buyer, vatId: null } })).toEqual(['BR-AE-02'])
    expect(rules({ ...reverse, seller: { ...party, vatId: null, taxNumber: '38/1' } })).toEqual([
      'BR-CO-26',
    ])
    expect(rules({ taxes: [{ ...tax, exemption: 'steuerfrei' }] })).toEqual(['BR-S-10'])
    expect(rules({ taxes: [tax, { ...tax, category: 'X' }] })).toContain('BR-CL-18')
  })

  it('ask for an account with a transfer', () => {
    expect(
      rules({ payments: whole.payments.map((payment) => ({ ...payment, iban: null })) }),
    ).toEqual(['BR-61'])
    expect(
      rules({
        payments: whole.payments.map((payment) => ({ ...payment, means: '10', iban: null })),
      }),
    ).toEqual([])
  })
})

describe('the rules of XRechnung', () => {
  const bare: Partial<ReceivedInvoice> = {
    buyerReference: null,
    payments: [],
    seller: { ...party, contactName: null, phone: null, email: null, city: null, postalCode: null },
    buyer: { ...whole.buyer, city: null, postalCode: null },
  }

  it('ask for more than the standard, of an XRechnung only', () => {
    expect(rules(bare)).toEqual([
      'BR-DE-1',
      'BR-DE-2',
      'BR-DE-3',
      'BR-DE-4',
      'BR-DE-8',
      'BR-DE-9',
      'BR-DE-15',
    ])
    expect(rules({ ...bare, specification: 'urn:cen.eu:en16931:2017' })).toEqual([])
    expect(rules({ seller: { ...party, phone: null } })).toEqual(['BR-DE-6'])
  })

  it('say nothing about a sum whose values cannot be read', () => {
    const unread = (term: string, place?: number) => [
      { term, value: '10,00', ...(place === undefined ? {} : { place }) },
    ]
    const allowance = {
      charge: false,
      amountCents: 1_000,
      reason: 'Rabatt',
      category: 'S',
      rate: '19',
    }

    // The sum of the allowances stands there and is illegible: it is not nothing.
    expect(
      rules({
        allowances: [allowance],
        taxes: [{ ...tax, taxableCents: 9_000, taxCents: 1_710 }],
        totals: totals({
          netCents: 9_000,
          taxCents: 1_710,
          grossCents: 10_710,
          payableCents: 10_710,
        }),
        unread: unread('BT-107'),
      }),
    ).toEqual(['BT-107'])
    expect(
      rules({
        allowances: [{ ...allowance, amountCents: null }],
        taxes: [{ ...tax, taxableCents: 9_000, taxCents: 1_710 }],
        totals: totals({
          allowancesCents: 1_000,
          netCents: 9_000,
          taxCents: 1_710,
          grossCents: 10_710,
          payableCents: 10_710,
        }),
        unread: unread('BT-92', 0),
      }),
    ).toEqual(['BT-92'])
  })

  it('ask a line at the standard rate for its rate', () => {
    expect(texts({ lines: [{ ...line, rate: null }] })).toContain(
      'Position 1 hat den normalen Steuersatz und nennt dafür keinen über 0 %.',
    )
  })

  it('name an illegible rate, quantity and price once, and not as missing', () => {
    expect(
      texts({
        lines: [{ ...line, quantity: null, unitPrice: null, rate: null }],
        taxes: [{ ...tax, rate: null, taxCents: 50_000 }],
        totals: totals({ taxCents: 50_000, grossCents: 60_000, payableCents: 60_000 }),
        unread: [
          { term: 'BT-129', value: 'viel', place: 0 },
          { term: 'BT-146', value: '0,40', place: 0 },
          { term: 'BT-152', value: '19,00', place: 0 },
          { term: 'BT-119', value: '19,00', place: 0 },
        ],
      }),
    ).toEqual([
      'Die Menge einer Position ist nicht lesbar: „viel“.',
      'Der Einzelpreis einer Position ist nicht lesbar: „0,40“.',
      'Der Steuersatz einer Position ist nicht lesbar: „19,00“.',
      'Ein Steuersatz ist nicht lesbar: „19,00“.',
    ])
  })

  it('ask an XRechnung for its contact, whatever address it takes e-invoices at', () => {
    const address = { electronicAddress: 'rechnung@grosshandel.example' }

    expect(rules({ seller: { ...party, ...address, email: null } })).toEqual(['BR-DE-7'])
    expect(
      rules({ seller: { ...party, ...address, email: null, phone: null, contactName: null } }),
    ).toEqual(['BR-DE-2'])
  })

  it('ask for a tax number only where the invoice charges or exempts, or somebody answers for the tax', () => {
    const seller = { ...party, vatId: null, registration: 'HRB 1' }
    const notTaxable = {
      lines: [{ ...line, category: 'O', rate: null }],
      taxes: [{ ...tax, category: 'O', rate: null, taxCents: 0, exemption: 'nicht steuerbar' }],
      totals: totals({ taxCents: 0, grossCents: 10_000, payableCents: 10_000 }),
    }

    expect(rules({ seller })).toEqual(['BR-DE-16'])
    expect(rules({ seller, representativeVatId: 'DE111111111' })).toEqual([])
    expect(rules({ seller, ...notTaxable })).toEqual([])
  })

  it('take no name every object has for a kind of tax', () => {
    expect(
      rules({
        lines: [{ ...line, category: 'constructor' }],
        taxes: [{ ...tax, category: 'constructor' }],
      }),
      // Once at the position and once in the breakdown.
    ).toEqual(['BR-CL-18', 'BR-CL-18'])
  })

  it('keep a sentence short, whatever the file writes into it', () => {
    const long = '7'.repeat(1_000_000)

    for (const text of texts({
      lines: [{ ...line, number: long, name: null }],
      taxes: [tax, { ...tax, category: long }],
      unread: [{ term: 'BT-9', value: long }],
    })) {
      expect(text.length).toBeLessThan(250)
    }
  })

  it('look at each line once for the sums of all rates, however many there are', () => {
    let looks = 0
    const counted = {
      ...line,
      get rate() {
        looks += 1

        return '19'
      },
    }

    rules({
      lines: Array.from({ length: 100 }, () => counted),
      taxes: Array.from({ length: 100 }, (_, at) => ({ ...tax, rate: String(at) })),
    })
    // Line by line for every rate, thousands of both would take minutes.
    expect(looks).toBeLessThanOrEqual(200)
  })
})
