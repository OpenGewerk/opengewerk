import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import {
  bankProposals,
  type BankTransaction,
  isWholeName,
  mostPaidAtOnce,
  namesNumber,
  type OpenPayable,
  type OpenReceivable,
  type RecordedOnBank,
  sameName,
} from './bank.js'

/** The proposals for a transaction of a bank account (#333), with the reason for each. */

const day = (on: string) => on as IsoDate
const receivable = (number: string, openCents: number, change: Partial<OpenReceivable> = {}) => ({
  documentId: `d-${number}`,
  number,
  customerId: 'c-berg',
  customerName: 'Familie Berg',
  openCents,
  discount: null,
  ...change,
})
const payable = (number: string, openCents: number, change: Partial<OpenPayable> = {}) => ({
  invoiceId: `i-${number}`,
  number,
  supplierId: 's-1',
  supplierName: 'Elektro-Großhandel Müller GmbH & Co. KG',
  creditNote: false,
  openCents,
  discountOn: () => 0,
  ...change,
})
const recorded = (id: string, change: Partial<RecordedOnBank> = {}): RecordedOnBank => ({
  kind: 'payment',
  id,
  on: day('2026-11-17'),
  amountCents: 10_000,
  label: 'Familie Berg',
  partner: 'c-berg',
  partnerName: 'Familie Berg',
  numbers: [],
  ...change,
})
const nothing = {
  receivables: [],
  payables: [],
  recorded: [],
  everyNumber: [],
  cash: [],
  rules: [],
  transitAccount: '1360',
}
const came = (
  amountCents: number,
  purpose: string,
  name: string | null = null,
): BankTransaction => ({
  bookedOn: day('2026-11-20'),
  amountCents,
  purpose,
  name,
})

describe('a number in the text of a bank', () => {
  it('is found across its breaks, and is not the part of a longer one', () => {
    for (const text of [
      'RE-2026-0042',
      'Rechnung RE 2026 0042 vom 03.11.',
      'RECHNUNGRE-2026-0042DANKE',
      'RE-2026-0\n042',
      're20260042',
    ]) {
      expect([text, namesNumber(text, 'RE-2026-0042')]).toEqual([text, true])
    }

    expect(namesNumber('RE-2026-00421', 'RE-2026-0042')).toBe(false)
    expect(namesNumber('RE-2026-0042', 'RE-2026-004')).toBe(false)
    // The bank breaks its lines on either side of the hyphen.
    for (const longer of ['RE-2026-0042-1', 'RE-2026-0042- 1', 'RE-2026-0042\n-1']) {
      expect([longer, namesNumber(longer, 'RE-2026-0042')]).toEqual([longer, false])
    }

    expect(namesNumber('RE-2026-0042 20.11.2026', 'RE-2026-0042')).toBe(true)
    expect(namesNumber('RE-2026-0042 - 20.11.2026', 'RE-2026-0042')).toBe(true)
    // With a space on both sides it is a dash, and three signs are no break of a line.
    expect(namesNumber('RE-2026-0042 - 4711', 'RE-2026-0042')).toBe(true)
    expect(namesNumber('RE-2026, 0042', 'RE-2026-0042')).toBe(true)
    expect(namesNumber('RE-2026 / 0042', 'RE-2026-0042')).toBe(false)
    // A day or a discount behind a hyphen is no part of a number.
    for (const text of [
      'RE-2026-0042- 20.11.2026',
      'RE-2026-0042-3.11.',
      'RE-2026-0042 -3% Skonto',
      'RE-2026-0042-2,5 %',
    ]) {
      expect([text, namesNumber(text, 'RE-2026-0042')]).toEqual([text, true])
    }

    expect(namesNumber('RE-2026-0042-1.500', 'RE-2026-0042')).toBe(false)
    // It may stand there a second time, by itself, also inside the first.
    expect(namesNumber('RE-2026-0042-1 und RE-2026-0042', 'RE-2026-0042')).toBe(true)
    expect(namesNumber('1 111-1', '111-1')).toBe(true)
    // Neither is another one that is looked for, as a whole.
    expect(namesNumber('10042- 10043', '10042')).toBe(false)
    expect(namesNumber('10042- 10043', '10042', ['10043'])).toBe(true)
    expect(namesNumber('10042- 100431', '10042', ['10043'])).toBe(false)
    // The one behind the hyphen goes on itself, and is another number then.
    expect(namesNumber('10042-10043-1', '10042', ['10043'])).toBe(false)
    expect(namesNumber('10042-10043-10044', '10042', ['10043'])).toBe(false)
    expect(namesNumber('10042-10043-10044', '10042', ['10043', '10044'])).toBe(true)
    expect(namesNumber('10042-10043-20.11.', '10042', ['10043'])).toBe(true)
    expect(namesNumber('10042-10043-1', '10042', ['10043', '10043-1'])).toBe(true)
    expect(namesNumber('Kundennr 9912345', '12345')).toBe(false)
    expect(namesNumber('Beleg 12345.', '12345')).toBe(true)
    // Three digits are in half the texts.
    expect(namesNumber('Miete 123', '123')).toBe(false)
  })
})

describe('a name', () => {
  it('is the same whatever stands around it, and never an empty one', () => {
    expect(sameName('BERG, THOMAS UND SABINE', 'Familie Berg')).toBe(true)
    expect(sameName('Elektro-Grosshandel Mueller', 'Elektro-Großhandel Müller GmbH')).toBe(true)
    expect(sameName('ELEKTRO-GROSSHANDEL MÜLLER GMBH', 'Elektro-Großhandel Müller GmbH')).toBe(true)
    expect(sameName('Müller GmbH & Co. KG', 'Elektro Müller GmbH')).toBe(true)
    expect(sameName('Bergmann', 'Familie Berg')).toBe(false)
    expect(sameName(null, 'Familie Berg')).toBe(false)
    expect(sameName('GmbH', 'GmbH & Co. KG')).toBe(false)
  })
})

describe('the whole name of somebody', () => {
  it('is theirs in any order of its words, with capitals and without umlauts', () => {
    for (const [bank, name] of [
      ['Thomas Berg', 'Thomas Berg'],
      ['BERG, THOMAS', 'Thomas Berg'],
      ['Joerg Gross', 'Jörg Groß'],
      ['MUELLER GMBH & CO. KG', 'Müller GmbH & Co KG'],
      ['Familie Berg', 'Familie Berg'],
    ] as const) {
      expect(isWholeName(bank, name), bank).toBe(true)
    }
  })

  it('is not theirs with a word more, a word less or only its first letter', () => {
    for (const [bank, name] of [
      ['Dr. Martin Berg', 'Familie Berg'],
      ['Autohaus Berg GmbH', 'Familie Berg'],
      ['Berg GmbH', 'Familie Berg'],
      ['Thomas und Sabine Berg', 'Thomas Berg'],
      ['M. Berg', 'Thomas Berg'],
      ['T. Berg', 'Thomas Berg'],
      ['Berg', 'Thomas Berg'],
      ['Thomas Berg', 'Familie Berg'],
      ['', 'Thomas Berg'],
      [null, 'Thomas Berg'],
      ['...', '&'],
    ] as const) {
      expect(isWholeName(bank, name), String(bank)).toBe(false)
    }
  })
})

describe('money that came in', () => {
  it('goes to the invoice its text names, with the amount right, less the discount, or not', () => {
    const open = [
      receivable('RE-2026-0042', 119_000, {
        discount: { amountCents: 2_380, lastDay: day('2026-11-20') },
      }),
      receivable('RE-2026-0043', 119_000, { customerId: 'c-nord', customerName: 'Nordblick GmbH' }),
    ]
    const proposed = (amount: number, on = '2026-11-20') =>
      bankProposals(
        { ...came(amount, 'RE-2026-0042'), bookedOn: day(on) },
        { ...nothing, receivables: open },
      )

    expect(proposed(119_000)).toEqual([
      {
        kind: 'receivables',
        customerId: 'c-berg',
        customerName: 'Familie Berg',
        shares: [
          {
            documentId: 'd-RE-2026-0042',
            number: 'RE-2026-0042',
            openCents: 119_000,
            amountCents: 119_000,
            discountCents: 0,
          },
        ],
        restCents: 0,
        reason: 'Rechnung RE-2026-0042 im Verwendungszweck, der Betrag stimmt',
        exact: true,
      },
    ])
    expect(proposed(116_620)).toMatchObject([
      {
        shares: [{ amountCents: 116_620, discountCents: 2_380 }],
        reason: 'Rechnung RE-2026-0042 im Verwendungszweck, der Betrag stimmt abzüglich Skonto',
        exact: true,
      },
    ])
    // A day late there is no discount any more, and it is a part of the amount.
    expect(proposed(116_620, '2026-11-21')).toMatchObject([
      { shares: [{ amountCents: 116_620, discountCents: 0 }], exact: false },
    ])
    expect(proposed(120_000)).toMatchObject([{ restCents: 1_000, exact: false }])
  })

  it('goes to the invoices of a reminder and to its fee by the number of the reminder (#1466)', () => {
    const remindedBy = ['MA-2026-0007']
    const open = [
      receivable('RE-2026-0042', 119_000, { remindedBy }),
      receivable('RE-2026-0043', 23_800, { remindedBy }),
      // Of the same customer, and nobody reminded them of it.
      receivable('RE-2026-0050', 5_000),
      receivable('MA-2026-0007', 1_250, { reminder: true }),
    ]
    const proposed = (amount: number, purpose = 'Mahnung MA-2026-0007') =>
      bankProposals(came(amount, purpose), { ...nothing, receivables: open })
    const sharesOf = (amount: number, purpose?: string) =>
      proposed(amount, purpose).map((each) =>
        each.kind === 'receivables'
          ? {
              shares: each.shares.map(({ number, amountCents }) => [number, amountCents]),
              reason: each.reason,
              exact: each.exact,
              rest: each.restCents,
            }
          : each,
      )

    // All it asks for: the invoices, and the fee and the interest on top.
    expect(sharesOf(144_050)).toEqual([
      {
        shares: [
          ['RE-2026-0042', 119_000],
          ['RE-2026-0043', 23_800],
          ['MA-2026-0007', 1_250],
        ],
        reason: 'Mahnung MA-2026-0007 im Verwendungszweck, der Betrag stimmt',
        exact: true,
        rest: 0,
      },
    ])
    // Without the fee, which many leave out.
    expect(sharesOf(142_800)).toEqual([
      {
        shares: [
          ['RE-2026-0042', 119_000],
          ['RE-2026-0043', 23_800],
        ],
        reason:
          'Mahnung MA-2026-0007 im Verwendungszweck, der Betrag stimmt ohne Gebühr und Zinsen',
        exact: true,
        rest: 0,
      },
    ])
    // The fee alone, sent after the rest.
    expect(sharesOf(1_250)).toEqual([
      {
        shares: [['MA-2026-0007', 1_250]],
        reason: 'Mahnung MA-2026-0007 im Verwendungszweck, der Betrag stimmt',
        exact: true,
        rest: 0,
      },
    ])
    // One of the two, named beside the reminder.
    expect(sharesOf(25_050, 'MA-2026-0007 RE-2026-0043')).toEqual([
      {
        shares: [
          ['RE-2026-0043', 23_800],
          ['MA-2026-0007', 1_250],
        ],
        reason:
          'Mahnung MA-2026-0007 und Rechnung RE-2026-0043 im Verwendungszweck, der Betrag stimmt',
        exact: true,
        rest: 0,
      },
    ])
    // And one paid by its own number has nothing to do with the other.
    expect(sharesOf(23_800, 'RE-2026-0043')).toMatchObject([
      { shares: [['RE-2026-0043', 23_800]], exact: true },
    ])
    // Less than all of it goes on the invoices first, and asks for a look.
    expect(sharesOf(120_000)).toMatchObject([
      {
        shares: [
          ['RE-2026-0042', 119_000],
          ['RE-2026-0043', 1_000],
        ],
        exact: false,
        rest: 0,
      },
    ])
  })

  it('goes to the invoices of a reminder that asks for nothing on top, or whose fee is paid', () => {
    const open = [
      receivable('RE-2026-0042', 119_000, { remindedBy: ['MA-2026-0007', 'MA-2026-0011'] }),
    ]

    for (const number of ['MA-2026-0007', 'MA-2026-0011']) {
      expect(
        bankProposals(came(119_000, `Mahnung ${number}`), { ...nothing, receivables: open }),
      ).toMatchObject([
        {
          shares: [{ number: 'RE-2026-0042' }],
          reason: `Mahnung ${number} im Verwendungszweck, der Betrag stimmt`,
          exact: true,
        },
      ])
    }
  })

  it('goes to the invoice named beside a reminder before the others it asks for', () => {
    const remindedBy = ['MA-2026-0007']
    const receivables = [
      receivable('RE-2026-0041', 50_000, { remindedBy }),
      receivable('RE-2026-0042', 11_900, { remindedBy }),
      receivable('MA-2026-0007', 550, { reminder: true }),
    ]
    const told = (amount: number, open = receivables) =>
      bankProposals(came(amount, 'Rechnung RE-2026-0042 Mahnung MA-2026-0007'), {
        ...nothing,
        receivables: open,
      }).map((proposal) =>
        proposal.kind === 'receivables'
          ? [
              proposal.shares.map((share) => [share.number, share.amountCents]),
              proposal.exact,
              proposal.reason.split(', ').at(-1),
            ]
          : [],
      )

    expect(told(11_900)).toEqual([
      [[['RE-2026-0042', 11_900]], true, 'der Betrag stimmt ohne Gebühr und Zinsen'],
    ])
    expect(told(11_900, receivables.slice(0, 2))).toEqual([
      [[['RE-2026-0042', 11_900]], true, 'der Betrag stimmt'],
    ])
    // Less than it, and more: it goes first either way.
    expect(told(5_000)).toEqual([[[['RE-2026-0042', 5_000]], false, 'es ist weniger als offen']])
    expect(told(20_000)).toEqual([
      [
        [
          ['RE-2026-0042', 11_900],
          ['RE-2026-0041', 8_100],
        ],
        false,
        'es ist weniger als offen',
      ],
    ])
  })

  it('takes the number of a reminder for none of the invoices of a batch', () => {
    const remindedBy = ['MA-2026-0007']
    const exactOf = (purpose: string, known: Partial<Parameters<typeof bankProposals>[1]>) =>
      bankProposals(came(61_900, `Sammelbuchung: ${purpose}`), { ...nothing, ...known }).map(
        ({ kind, exact }) => [kind, exact],
      )
    const booked = (...numbers: readonly string[]) => ({
      recorded: [
        recorded('p-1', { amountCents: 61_900, on: day('2026-11-20'), numbers, remindedBy }),
      ],
    })
    const open = {
      receivables: [
        receivable('RE-2026-0041', 50_000, { remindedBy }),
        receivable('RE-2026-0042', 11_900, { remindedBy }),
      ],
    }

    // Both invoices named are all of it, reminded or not.
    expect(exactOf('RE-2026-0041; RE-2026-0042', booked('RE-2026-0041', 'RE-2026-0042'))).toEqual([
      ['recorded', true],
    ])
    expect(exactOf('RE-2026-0041; RE-2026-0042', open)).toEqual([['receivables', true]])
    // One of them beside its reminder is not, nor is the reminder alone.
    expect(exactOf('RE-2026-0042; MA-2026-0007', booked('RE-2026-0042'))).toEqual([
      ['recorded', false],
    ])
    for (const purpose of ['MA-2026-0007; Danke', 'RE-2026-0042; MA-2026-0007']) {
      expect(exactOf(purpose, open)).toEqual([['receivables', false]])
    }
  })

  it('takes the fee of a reminder for no second invoice of a batch', () => {
    const purpose = 'Sammelbuchung: RE-2026-0042; MA-2026-0007'
    const told = (known: Partial<Parameters<typeof bankProposals>[1]>, text = purpose) =>
      bankProposals(came(10_500, text), { ...nothing, ...known }).map(({ exact }) => exact)
    const open = [
      receivable('RE-2026-0042', 10_000, { remindedBy: ['MA-2026-0007'] }),
      receivable('MA-2026-0007', 500, { reminder: true }),
    ]
    const both = [
      recorded('p-1', { amountCents: 10_000, numbers: ['RE-2026-0042'] }),
      recorded('p-2', { amountCents: 500, numbers: ['MA-2026-0007'] }),
    ]
    const everyNumber = [
      { number: 'MA-2026-0007', own: true, partner: 'c-berg', kind: 'reminder' as const },
    ]

    expect(told({ receivables: open })).toEqual([false])
    expect(told({ recorded: both, everyNumber })).toEqual([false])
    // A supplier may number an invoice as the business does a reminder.
    expect(
      bankProposals(came(-10_550, 'Sammelbuchung: MA-2026-0007 RG-2026-0041'), {
        ...nothing,
        recorded: [
          ['p-3', -10_000, 'MA-2026-0007'] as const,
          ['p-4', -550, 'RG-2026-0041'] as const,
        ].map(([id, amountCents, number]) =>
          recorded(id, {
            kind: 'incoming_payment',
            amountCents,
            partner: 's-1',
            numbers: [number],
          }),
        ),
        everyNumber,
      }).map(({ kind, exact }) => [kind, exact]),
    ).toEqual([['recorded', true]])
    // By themselves they are all of it.
    expect(told({ receivables: open }, 'RE-2026-0042 MA-2026-0007')).toEqual([true])
    expect(told({ recorded: both, everyNumber }, 'RE-2026-0042 MA-2026-0007')).toEqual([true])
  })

  it('asks for a look where the fee of a reminder is as much as one of its invoices', () => {
    const remindedBy = ['MA-2026-0007']
    const told = (...invoiceCents: readonly number[]) =>
      bankProposals(came(10_500, 'RE-2026-0041 MA-2026-0007'), {
        ...nothing,
        receivables: [
          receivable('RE-2026-0041', 10_000, { remindedBy }),
          ...invoiceCents.map((cents, at) =>
            receivable(`RE-2026-005${String(at)}`, cents, { remindedBy }),
          ),
          receivable('MA-2026-0007', 500, { reminder: true }),
        ],
      }).map((proposal) => [
        proposal.kind === 'receivables' && proposal.shares.map((share) => share.number),
        proposal.exact,
        proposal.reason.split(', ').at(-1),
      ])

    // What it names goes first: the invoice, and the reminder for its fee.
    expect(told(500)).toEqual([
      [['RE-2026-0041', 'MA-2026-0007'], false, 'der Betrag passt mehrfach'],
    ])
    expect(told(600)).toEqual([[['RE-2026-0041', 'MA-2026-0007'], true, 'der Betrag stimmt']])
    // Also where the reminder asks for more than these.
    expect(told(500, 700)).toEqual([
      [['RE-2026-0041', 'MA-2026-0007'], false, 'der Betrag passt mehrfach'],
    ])
  })

  it('is not certain of an invoice of the reminder where the bank names one that is paid', () => {
    const remindedBy = ['MA-2026-0007']
    const told = (purpose: string) =>
      bankProposals(came(119_000, purpose), {
        ...nothing,
        recorded: [
          recorded('p-1', {
            amountCents: 119_000,
            on: day('2026-11-20'),
            numbers: ['RE-2026-0042'],
            remindedBy,
          }),
        ],
        receivables: [receivable('RE-2026-0043', 119_000, { remindedBy })],
      }).map(({ kind, exact, reason }) => [kind, exact, reason.split(', ').slice(-2).join(', ')])

    expect(told('RE-2026-0042 MA-2026-0007')).toEqual([
      ['recorded', true, 'Schon gebucht, Betrag und Tag passen'],
      ['receivables', false, 'aber die Bank nennt eine andere Rechnung, bitte prüfen'],
    ])
    // With both of them named it may be the open one.
    expect(told('RE-2026-0042 RE-2026-0043 MA-2026-0007')).toContainEqual([
      'receivables',
      true,
      expect.stringContaining('der Betrag stimmt'),
    ])
  })

  it('knows an invoice beside the reminder whose payment has its transaction already', () => {
    const remindedBy = ['MA-2026-0007']
    const told = (
      amount: number,
      kind: 'invoice' | 'reminder' | undefined,
      purpose = 'RE-2026-0042 MA-2026-0007',
    ) =>
      bankProposals(came(amount, purpose), {
        ...nothing,
        receivables: [
          receivable('RE-2026-0043', 10_000, { remindedBy }),
          receivable('MA-2026-0007', 500, { reminder: true }),
        ],
        everyNumber: [
          {
            number: 'RE-2026-0042',
            own: true,
            partner: 'c-berg',
            ...(kind !== undefined && { kind }),
          },
        ],
      }).map((proposal) => [
        proposal.kind === 'receivables' && proposal.shares.map((share) => share.number),
        proposal.exact,
      ])

    expect(told(10_000, 'invoice')).toEqual([[['RE-2026-0043'], false]])
    expect(told(10_500, 'invoice')).toEqual([[['RE-2026-0043', 'MA-2026-0007'], false]])
    // The fee is of the reminder all the same, and an open one named with it is that one.
    expect(told(500, 'invoice')).toEqual([[['MA-2026-0007'], true]])
    expect(told(10_000, 'invoice', 'RE-2026-0042 RE-2026-0043 MA-2026-0007')).toEqual([
      [['RE-2026-0043'], true],
    ])
    // An order or another reminder is no invoice that was meant instead.
    expect(told(10_000, undefined)).toEqual([[['RE-2026-0043'], true]])
    expect(told(10_000, 'reminder')).toEqual([[['RE-2026-0043'], true]])
  })

  it('goes to the invoices of a reminder before its fee, in whatever order they come', () => {
    const remindedBy = ['MA-2026-0007']
    const receivables = [
      receivable('MA-2026-0007', 1_250, { reminder: true }),
      receivable('RE-2026-0041', 119_000, { remindedBy }),
      receivable('RE-2026-0042', 23_800, { remindedBy }),
    ]

    expect(bankProposals(came(120_000, 'MA-2026-0007'), { ...nothing, receivables })).toMatchObject(
      [
        {
          shares: [
            { number: 'RE-2026-0041', amountCents: 119_000 },
            { number: 'RE-2026-0042', amountCents: 1_000 },
          ],
        },
      ],
    )
  })

  it('goes to what a reminder asks for that is as much, where it names no invoice', () => {
    const remindedBy = ['MA-2026-0007']
    const told = (
      amount: number,
      cents: readonly number[],
      feeCents = 0,
      purpose = 'MA-2026-0007',
      discount: OpenReceivable['discount'] = null,
    ) =>
      bankProposals(came(amount, purpose), {
        ...nothing,
        receivables: [
          ...cents.map((each, at) =>
            receivable(`RE-2026-010${String(at + 1)}`, each, { remindedBy, discount }),
          ),
          ...(feeCents > 0 ? [receivable('MA-2026-0007', feeCents, { reminder: true })] : []),
        ],
      }).map((proposal) => [
        proposal.kind === 'receivables' && proposal.shares.map((share) => share.number),
        proposal.exact,
        proposal.reason.split(', ').at(-1),
      ])

    expect(told(11_900, [20_000, 11_900, 5_000])).toEqual([
      [['RE-2026-0102'], true, 'der Betrag stimmt'],
    ])
    expect(told(16_900, [20_000, 11_900, 5_000])).toEqual([
      [['RE-2026-0102', 'RE-2026-0103'], true, 'der Betrag stimmt'],
    ])
    expect(told(12_450, [20_000, 11_900, 5_000], 550)).toEqual([
      [['RE-2026-0102', 'MA-2026-0007'], true, 'der Betrag stimmt'],
    ])
    // Two alike, or two that are together as much as a third: the fewest, with a look.
    expect(told(11_900, [11_900, 11_900])).toEqual([
      [['RE-2026-0101'], false, 'der Betrag passt mehrfach'],
    ])
    expect(told(15_000, [10_000, 5_000, 15_000])).toEqual([
      [['RE-2026-0103'], false, 'der Betrag passt mehrfach'],
    ])
    // Less its discount as well.
    const discount = { amountCents: 200, lastDay: day('2026-12-24') }

    expect(told(9_800, [20_000, 10_000], 0, 'MA-2026-0007', discount)).toEqual([
      [['RE-2026-0102'], true, 'der Betrag stimmt abzüglich Skonto'],
    ])
    // The discount of another one makes no second choice of the same.
    expect(
      bankProposals(came(5_000, 'MA-2026-0007'), {
        ...nothing,
        receivables: [
          receivable('RE-2026-0101', 10_000, { remindedBy, discount }),
          receivable('RE-2026-0102', 5_000, { remindedBy }),
        ],
      }),
    ).toMatchObject([{ shares: [{ number: 'RE-2026-0102' }], exact: true }])
    expect(
      bankProposals(came(14_800, 'MA-2026-0007'), {
        ...nothing,
        receivables: [
          receivable('RE-2026-0101', 10_000, { remindedBy, discount }),
          receivable('RE-2026-0102', 5_000, { remindedBy }),
        ],
      }),
    ).toMatchObject([
      {
        shares: [
          { number: 'RE-2026-0101', openCents: 10_000, amountCents: 9_800, discountCents: 200 },
          { number: 'RE-2026-0102', openCents: 5_000, amountCents: 5_000, discountCents: 0 },
        ],
        restCents: 0,
        exact: true,
      },
    ])
    // One may be paid less its discount, and another one in full.
    expect(told(19_800, [10_000, 10_000], 0, 'MA-2026-0007', discount)).toEqual([
      [['RE-2026-0101', 'RE-2026-0102'], false, 'der Betrag passt mehrfach'],
    ])
    expect(told(14_800, [10_000, 5_000], 0, 'MA-2026-0007', discount)[0]?.[1]).toBe(false)
    expect(
      told(
        59_400,
        Array.from({ length: 6 }, () => 10_000),
        0,
        'MA-2026-0007',
        discount,
      ),
    ).toEqual([
      [
        [1, 2, 3, 4, 5, 6].map((at) => `RE-2026-010${String(at)}`),
        false,
        'der Betrag passt mehrfach',
      ],
    ])
    // So may one of two it names, and what is left over is for a third one.
    const named = (amount: number, ...others: readonly number[]) =>
      bankProposals(came(amount, 'RE-2026-0101 RE-2026-0102 MA-2026-0007'), {
        ...nothing,
        receivables: [
          receivable('RE-2026-0101', 10_000, { remindedBy, discount }),
          receivable('RE-2026-0102', 10_000, { remindedBy, discount }),
          ...others.map((cents, at) =>
            receivable(`RE-2026-01${String(at + 10)}`, cents, { remindedBy }),
          ),
        ],
      }).map((proposal) => [
        proposal.kind === 'receivables' && proposal.shares.map((share) => share.amountCents),
        proposal.exact,
      ])

    expect(named(20_000, 200)).toEqual([[[10_000, 10_000], false]])
    expect(named(20_000, 300)).toEqual([[[10_000, 10_000], true]])
    expect(named(20_000, ...Array.from({ length: 11 }, () => 7))).toEqual([
      [[10_000, 10_000], false],
    ])
    // By themselves they are paid in full, or both less their discounts.
    expect(named(19_600)).toEqual([[[9_800, 9_800], true]])
    expect(named(19_800)).toEqual([[[10_000, 9_800], false]])
    expect(
      bankProposals(came(19_800, 'RE-2026-0101 RE-2026-0102'), {
        ...nothing,
        receivables: [
          receivable('RE-2026-0101', 10_000, { discount }),
          receivable('RE-2026-0102', 10_000, { discount: { ...discount, amountCents: 300 } }),
        ],
      }),
    ).toMatchObject([{ exact: false, restCents: 0 }])
    // All of so many less the discounts may be some of them as well.
    expect(
      bankProposals(came(11_100, 'MA-2026-0007'), {
        ...nothing,
        receivables: [
          ...Array.from({ length: 12 }, (_, at) =>
            receivable(`RE-2026-02${String(at + 10)}`, 100, { remindedBy }),
          ),
          receivable('RE-2026-0230', 10_000, {
            remindedBy,
            discount: { ...discount, amountCents: 100 },
          }),
        ],
      }),
    ).toMatchObject([{ exact: false }])
    // One with nothing left but its discount takes no money.
    expect(told(9_800, [200, 10_000], 0, 'MA-2026-0007', discount)).toEqual([
      [['RE-2026-0102'], true, 'der Betrag stimmt abzüglich Skonto'],
    ])
    // All of it is all of it, however many there are.
    expect(
      told(
        1_300,
        Array.from({ length: 13 }, () => 100),
      )[0]?.[1],
    ).toBe(true)
    // Of so many nobody knows whether it is the only one.
    expect(told(9, [9, ...Array.from({ length: 12 }, () => 100)])).toEqual([
      [['RE-2026-0101'], false, 'der Betrag passt mehrfach'],
    ])
    // An invoice less its discount beside the one it names, which is less its own as well.
    expect(
      told(19_600, [10_000, 10_000, 30_000], 0, 'RE-2026-0101 MA-2026-0007', discount)[0],
    ).toEqual([['RE-2026-0101', 'RE-2026-0102'], true, 'der Betrag stimmt abzüglich Skonto'])
    // An invoice it names goes before another one that is as much.
    expect(told(11_900, [20_000, 11_900], 0, 'RE-2026-0101 MA-2026-0007')).toEqual([
      [['RE-2026-0101'], false, 'es ist weniger als offen'],
    ])
  })

  it('takes the number of a reminder for no invoice where its fee is paid', () => {
    const remindedBy = ['MA-2026-0007']
    const paid = (id: string, amountCents: number, numbers: readonly string[]) =>
      recorded(id, {
        amountCents,
        on: day('2026-11-20'),
        numbers,
        remindedBy: numbers.some((number) => number.startsWith('RE')) ? remindedBy : [],
      })
    const invoice = paid('p-1', 10_000, ['RE-2026-0041'])
    const fee = paid('p-2', 550, ['MA-2026-0007'])
    const told = (
      amount: number,
      purpose: string,
      payments: readonly RecordedOnBank[],
      open: readonly OpenReceivable[] = [],
    ) =>
      bankProposals(came(amount, purpose), {
        ...nothing,
        recorded: payments,
        receivables: open,
      }).map((proposal) => [
        proposal.kind === 'recorded' ? proposal.recorded.ids : proposal.kind,
        proposal.exact,
      ])
    const other = receivable('RE-2026-0042', 10_000, { remindedBy })

    // What is booked goes first, whether the fee is or not.
    for (const payments of [[invoice], [invoice, fee]]) {
      expect(told(10_000, 'MA-2026-0007', payments, [other])).toEqual([
        [['p-1'], false],
        ['receivables', true],
      ])
    }

    expect(
      told(10_000, 'MA-2026-0007', [
        invoice,
        paid('p-3', 20_550, ['RE-2026-0042', 'MA-2026-0007']),
      ])[0],
    ).toEqual([['p-1'], true])
    // The fee is known by the number of its reminder, also beside an invoice.
    expect(told(550, 'RE-2026-0041 MA-2026-0007', [invoice, fee])[0]).toEqual([['p-2'], true])
    // Nor is another reminder an invoice, whose fee is open, or is paid beside its open invoice.
    for (const [payments, open] of [
      [[invoice], receivable('MA-2026-0008', 700, { reminder: true })],
      [
        [invoice, paid('p-7', 700, ['MA-2026-0008'])],
        receivable('RE-2026-0043', 30_000, { remindedBy: ['MA-2026-0008'] }),
      ],
    ] as const) {
      expect(told(10_000, 'MA-2026-0007 MA-2026-0008', payments, [open])[0]).toEqual([
        ['p-1'],
        true,
      ])
    }

    // Where an invoice as large is open, it may be that one.
    expect(
      told(550, 'MA-2026-0007', [fee], [receivable('RE-2026-0042', 550, { remindedBy })])[0],
    ).toEqual([['p-2'], false])
    // Two fees are as good as two invoices that are together as much.
    expect(
      told(500, 'MA-2026-0007', [
        paid('p-10', 200, ['MA-2026-0007']),
        paid('p-11', 300, ['MA-2026-0007']),
        paid('p-12', 100, ['RE-2026-0041']),
        paid('p-13', 400, ['RE-2026-0042']),
      ]),
    ).toEqual([
      [['p-10', 'p-11'], false],
      [['p-12', 'p-13'], false],
    ])

    // With the fee in it, it may be another open one of the same amount.
    expect(
      told(
        10_550,
        'MA-2026-0007',
        [paid('p-4', 10_550, ['RE-2026-0041', 'MA-2026-0007'])],
        [receivable('RE-2026-0042', 10_550, { remindedBy })],
      )[0],
    ).toEqual([['p-4'], false])
    // Beside the invoices the bank names it is one of the payments that are together this amount.
    expect(
      told(20_550, 'RE-2026-0041 RE-2026-0043 MA-2026-0007', [
        invoice,
        paid('p-5', 10_000, ['RE-2026-0042']),
        paid('p-8', 10_000, ['RE-2026-0043']),
        fee,
      ]),
    ).toEqual([[['p-1', 'p-8', 'p-2'], true]])
    // As much as its fee may be a payment of another invoice of the reminder.
    expect(
      told(10_550, 'RE-2026-0041 MA-2026-0007', [
        invoice,
        fee,
        paid('p-9', 550, ['RE-2026-0042']),
      ]).toSorted(),
    ).toEqual([
      [['p-1', 'p-2'], false],
      [['p-1', 'p-9'], false],
    ])
    // Also where many others are paid: what is more than the fee takes no place, and of
    // more than are put together in every way nobody knows.
    const many = (amountCents: number) =>
      Array.from({ length: 13 }, (_, at) =>
        paid(`p-${String(at + 20)}`, amountCents, [`RE-2026-01${String(at + 10)}`]),
      )
    const beside = (...payments: readonly RecordedOnBank[]) =>
      told(10_550, 'RE-2026-0041 MA-2026-0007', [invoice, fee, ...payments])

    expect(beside(...many(600))).toEqual([[['p-1', 'p-2'], true]])
    expect(beside(...many(600), paid('p-9', 550, ['RE-2026-0042'])).toSorted()).toEqual([
      [['p-1', 'p-2'], false],
      [['p-1', 'p-9'], false],
    ])
    expect(beside(...many(540))).toEqual([[['p-1', 'p-2'], false]])
    // Nor where it names the reminder only.
    expect(
      told(10_550, 'MA-2026-0007', [invoice, paid('p-9', 550, ['RE-2026-0042']), ...many(7)]),
    ).toEqual([[['p-1', 'p-9'], false]])
    expect(
      told(10_550, 'MA-2026-0007', [invoice, paid('p-9', 550, ['RE-2026-0042']), ...many(11_000)]),
    ).toEqual([[['p-1', 'p-9'], true]])
    // Two of them are as good, however many larger ones stand between them.
    for (const purpose of ['MA-2026-0007', 'RE-2026-0041 MA-2026-0007']) {
      expect(
        told(10_550, purpose, [
          invoice,
          paid('p-9', 550, ['RE-2026-0042']),
          ...many(20_000),
          paid('p-10', 550, ['RE-2026-0043']),
        ]).toSorted(),
      ).toEqual([
        [['p-1', 'p-10'], false],
        [['p-1', 'p-9'], false],
      ])
    }
    // Of more ways than are shown none is certain, also the only one of the day.
    expect(
      told(1_000, 'MA-2026-0007', [
        { ...paid('p-40', 999, ['RE-2026-0140']), on: day('2026-11-20') },
        { ...paid('p-41', 1, ['RE-2026-0141']), on: day('2026-11-20') },
        ...Array.from({ length: 4 }, (_, at) => ({
          ...paid(`p-${String(at + 50)}`, 500, [`RE-2026-01${String(at + 50)}`]),
          on: day('2026-11-19'),
        })),
      ]).map(([, exact]) => exact),
    ).toEqual([false, false, false, false, false])
    // Nor is a single one beside so many that the one that fits is not looked at.
    const single = (count: number, purpose = 'MA-2026-0007') =>
      told(1_000, purpose, [
        paid('p-80', 1_000, ['RE-2026-0180']),
        ...many(600).slice(0, count),
        paid('p-81', 399, ['RE-2026-0181']),
      ])

    expect(single(12)).toEqual([[['p-80'], false]])
    expect(single(11)).toEqual([[['p-80'], true]])
    expect(single(12, 'RE-2026-0180 MA-2026-0007')).toEqual([[['p-80'], true]])
    // Nor is a single one of that day, beside the ways that are not shown.
    for (const others of [4, 5]) {
      expect(
        told(1_200, 'MA-2026-0007', [
          { ...paid('p-60', 1_200, ['RE-2026-0160']), on: day('2026-11-20') },
          { ...paid('p-61', 1_199, ['RE-2026-0161']), on: day('2026-11-20') },
          { ...paid('p-62', 1, ['RE-2026-0162']), on: day('2026-11-20') },
          ...Array.from({ length: others }, (_, at) => ({
            ...paid(`p-${String(at + 70)}`, 400, [`RE-2026-01${String(at + 70)}`]),
            on: day('2026-11-19'),
          })),
        ]).some(([, exact]) => exact),
      ).toBe(false)
    }
    // Also where the invoice and the fee are one payment, and the other one is open.
    for (const openCents of [550, 560]) {
      expect(
        told(
          10_550,
          'RE-2026-0041 MA-2026-0007',
          [
            {
              ...paid('p-4', 10_550, ['RE-2026-0041', 'MA-2026-0007']),
              shares: [10_000, 550],
            },
          ],
          [receivable('RE-2026-0042', openCents, { remindedBy })],
        )[0],
      ).toEqual([['p-4'], openCents !== 550])
    }
    // And with one on account it goes behind the invoices the reminder asks for.
    expect(
      told(20_000, 'MA-2026-0007', [
        invoice,
        paid('p-5', 10_000, ['RE-2026-0042']),
        fee,
        paid('p-6', 19_450, []),
      ]),
    ).toEqual([
      [['p-1', 'p-5'], false],
      [['p-2', 'p-6'], false],
    ])
  })

  /** What is told of some payments of one reminder, and of what it asks for that is open. */
  const remindedOf = (
    amountCents: number,
    purpose: string,
    payments: readonly (readonly [id: string, amountCents: number, on?: string])[],
    open: readonly (readonly [invoice: string, openCents: number])[] = [],
  ) => {
    const remindedBy = ['MA-2026-0007']

    return bankProposals(came(amountCents, purpose), {
      ...nothing,
      recorded: payments.map(([id, cents, on = '2026-11-20']) =>
        recorded(id, {
          amountCents: cents,
          on: day(on),
          numbers: [`RE-2026-00${id}`],
          remindedBy,
        }),
      ),
      receivables: open.map(([invoice, cents]) => receivable(invoice, cents, { remindedBy })),
    }).map((proposal) => [
      proposal.kind === 'recorded'
        ? proposal.recorded.ids
        : proposal.kind === 'receivables'
          ? proposal.shares.map((share) => share.number)
          : [],
      proposal.exact,
    ])
  }

  it('takes a payment for no invoice the bank names beside the reminder, whatever is open of it', () => {
    // A part of the other one, more than it, and one that is settled long ago.
    for (const cents of [20_000, 5_000]) {
      expect(
        remindedOf(
          10_000,
          'RE-2026-0042 MA-2026-0007',
          [['41', 10_000]],
          [['RE-2026-0042', cents]],
        ),
      ).toEqual([
        [['RE-2026-0042'], false],
        [['41'], false],
      ])
    }

    expect(
      remindedOf(10_000, 'RE-2026-0042 MA-2026-0007', [
        ['41', 10_000],
        ['42', 30_000, '2026-10-01'],
      ]),
    ).toEqual([[['41'], false]])
    // The number of the fee is no invoice it could be for instead.
    expect(
      bankProposals(came(10_000, 'MA-2026-0007'), {
        ...nothing,
        recorded: [
          recorded('41', {
            on: day('2026-11-20'),
            numbers: ['RE-1'],
            remindedBy: ['MA-2026-0007'],
          }),
        ],
        receivables: [receivable('MA-2026-0007', 550, { reminder: true })],
      })[0],
    ).toMatchObject({ kind: 'recorded', exact: true })
  })

  it('puts the payments together whose invoices the bank names beside their reminder', () => {
    const three = [
      ['41', 10_000],
      ['42', 10_000],
      ['43', 10_000],
    ] as const
    const both = 'RE-2026-0041 RE-2026-0043 MA-2026-0007'

    expect(remindedOf(20_000, both, three)).toEqual([[['41', '43'], true]])
    // All three are what the reminder asks for, and no named one is missing.
    expect(remindedOf(30_000, both, three)).toEqual([[['41', '42', '43'], true]])
    // Here one is: the two that are as much are not what the bank says.
    expect(
      remindedOf(20_000, both, [
        ['41', 10_000],
        ['42', 10_000],
        ['43', 15_000],
      ]),
    ).toEqual([[['41', '42'], false]])
    // Named itself goes first where there are more than are put together in every way,
    // and as one of the others may be as much, it asks for a look.
    expect(
      remindedOf(10_000, 'RE-2026-0098 RE-2026-0099 MA-2026-0007', [
        ['10', 1_000],
        ...Array.from({ length: 12 }, (_, at) => [String(at + 11), 7_000] as const),
        ['98', 4_000, '2026-11-18'],
        ['99', 5_000, '2026-11-18'],
      ])[0],
    ).toEqual([['10', '98', '99'], false])
    // Of more ways than are shown those with the one it names.
    expect(
      remindedOf(20_000, 'RE-2026-0041 MA-2026-0007', [
        ['41', 10_000, '2026-11-18'],
        ...Array.from({ length: 6 }, (_, at) => [String(at + 42), 10_000] as const),
      ]).map(([ids]) => Array.isArray(ids) && ids.includes('41')),
    ).toEqual([true, true, true, true, true])
  })

  it('puts the payments together that the reminder is for before any others', () => {
    const paid = (id: string, amountCents: number, isReminded: boolean, on = '2026-11-20') =>
      recorded(id, {
        amountCents,
        on: day(on),
        numbers: [`RE-2026-00${id}`],
        remindedBy: isReminded ? ['MA-2026-0007'] : [],
      })
    const told = (amount: number, purpose: string, payments: readonly RecordedOnBank[]) =>
      bankProposals(came(amount, purpose), { ...nothing, recorded: payments }).map((proposal) => [
        proposal.kind === 'recorded' && proposal.recorded.ids,
        proposal.exact,
      ])

    expect(
      told(20_000, 'MA-2026-0007', [
        paid('41', 10_000, true),
        paid('42', 10_000, true),
        paid('43', 10_000, false),
      ]),
    ).toEqual([[['41', '42'], true]])
    // Also beside one named itself, and before more others than are looked at.
    expect(
      told(9_000, 'RE-2026-0098 MA-2026-0007', [
        ...Array.from({ length: 12 }, (_, at) => paid(String(at + 10), 7_000, false)),
        paid('98', 4_000, true, '2026-11-18'),
        paid('99', 5_000, true, '2026-11-17'),
      ])[0],
    ).toEqual([['98', '99'], true])
  })

  it('asks for a look where one of several payments may be an open invoice of the reminder', () => {
    const two = [
      ['41', 50_000],
      ['42', 69_000],
    ] as const
    const told = (purpose: string, openCents: number) =>
      remindedOf(119_000, purpose, two, [['RE-2026-0043', openCents]])[0]

    expect(told('MA-2026-0007', 69_000)).toEqual([['41', '42'], false])
    expect(told('MA-2026-0007', 68_000)).toEqual([['41', '42'], true])
    // Also where two that are open are together as much as one of them.
    expect(
      remindedOf(119_000, 'MA-2026-0007', two, [
        ['RE-2026-0043', 20_000],
        ['RE-2026-0044', 49_000],
      ])[0],
    ).toEqual([['41', '42'], false])
    // Its fee and its discount count with it.
    const discount = { amountCents: 1_000, lastDay: day('2026-12-24') }
    const booked = two.map(([id, amountCents]) =>
      recorded(id, {
        amountCents,
        on: day('2026-11-20'),
        numbers: [`RE-2026-00${id}`],
        remindedBy: ['MA-2026-0007'],
      }),
    )
    const beside = (...receivables: readonly OpenReceivable[]) =>
      bankProposals(came(119_000, 'MA-2026-0007'), { ...nothing, recorded: booked, receivables })[0]
        ?.exact
    const remindedBy = ['MA-2026-0007']
    // One payment for both of them is as good as two, and what is on account counts.
    const atOnce = (openCents: number, shares: readonly number[], purpose = 'MA-2026-0007') =>
      bankProposals(came(119_000, purpose), {
        ...nothing,
        recorded: [
          recorded('p-1', {
            amountCents: 119_000,
            on: day('2026-11-20'),
            numbers: ['RE-2026-0041', 'RE-2026-0042'],
            remindedBy,
            shares,
          }),
        ],
        receivables: [receivable('RE-2026-0043', openCents, { remindedBy })],
      })[0]?.exact

    expect(atOnce(69_000, [50_000, 69_000])).toBe(false)
    expect(atOnce(68_000, [50_000, 69_000])).toBe(true)
    expect(atOnce(9_000, [50_000, 60_000])).toBe(false)
    // Of one the bank names only the other share may be for what is open.
    expect(atOnce(69_000, [50_000, 69_000], 'RE-2026-0041 MA-2026-0007')).toBe(false)
    expect(atOnce(50_000, [50_000, 69_000], 'RE-2026-0041 MA-2026-0007')).toBe(true)
    expect(atOnce(9_000, [50_000, 60_000], 'RE-2026-0041 MA-2026-0007')).toBe(false)
    expect(atOnce(9_000, [50_000, 60_000], 'RE-2026-0041 RE-2026-0042 MA-2026-0007')).toBe(false)
    expect(atOnce(8_000, [50_000, 60_000], 'RE-2026-0041 RE-2026-0042 MA-2026-0007')).toBe(true)
    expect(atOnce(69_000, [50_000, 69_000], 'RE-2026-0041')).toBe(true)
    expect(beside(receivable('RE-2026-0043', 70_000, { remindedBy }))).toBe(true)
    expect(beside(receivable('RE-2026-0043', 70_000, { remindedBy, discount }))).toBe(false)
    expect(
      beside(
        receivable('RE-2026-0043', 68_500, { remindedBy }),
        receivable('MA-2026-0007', 500, { reminder: true }),
      ),
    ).toBe(false)
    expect(
      beside(
        receivable('RE-2026-0043', 68_500, { remindedBy }),
        receivable('MA-2026-0008', 500, { reminder: true }),
      ),
    ).toBe(true)
    // The rest of an invoice that is paid in part, as large as that part and another payment.
    expect(
      remindedOf(
        15_000,
        'RE-2026-0042 MA-2026-0007',
        [
          ['41', 10_000],
          ['42', 5_000],
        ],
        [['RE-2026-0042', 15_000]],
      ),
    ).toEqual([
      [['41', '42'], false],
      [['RE-2026-0042'], true],
    ])
    // Two prices of each are twice as many ways.
    expect(
      beside(
        ...Array.from({ length: 7 }, (_, at) =>
          receivable(`RE-2026-01${String(at + 10)}`, 7, {
            remindedBy,
            discount: { ...discount, amountCents: 1 },
          }),
        ),
      ),
    ).toBe(false)
    // But not both prices of one invoice together.
    expect(
      bankProposals(came(19_800, 'MA-2026-0007'), {
        ...nothing,
        recorded: [recorded('41', { ...booked[0], amountCents: 19_800 })],
        receivables: [
          receivable('RE-2026-0043', 10_000, {
            remindedBy,
            discount: { ...discount, amountCents: 200 },
          }),
        ],
      })[0]?.exact,
    ).toBe(true)
    // Of more than are put together in every way nobody knows.
    expect(
      remindedOf(
        119_000,
        'MA-2026-0007',
        two,
        Array.from({ length: 13 }, (_, at) => [`RE-2026-01${String(at + 10)}`, 7] as const),
      )[0],
    ).toEqual([['41', '42'], false])
    // All of a day, however many, are it where nothing else is open.
    expect(
      remindedOf(
        13_000,
        'MA-2026-0007',
        Array.from({ length: 13 }, (_, at) => [String(at + 10), 1_000] as const),
      )[0]?.[1],
    ).toBe(true)
    expect(
      remindedOf(
        13_000,
        'MA-2026-0007',
        Array.from({ length: 13 }, (_, at) => [String(at + 10), 1_000] as const),
        [['RE-2026-0043', 7]],
      )[0]?.[1],
    ).toBe(false)
    // The one named is paid, and what is open may be instead of the other.
    expect(told('RE-2026-0041 MA-2026-0007', 69_000)).toEqual([['41', '42'], false])
    expect(told('RE-2026-0042 MA-2026-0007', 69_000)).toEqual([['41', '42'], true])
    expect(told('RE-2026-0041 RE-2026-0042 MA-2026-0007', 119_000)).toEqual([['41', '42'], true])
  })

  it('knows a payment by its own invoice before another one of the same reminder', () => {
    const paid = (id: string, invoice: string) =>
      recorded(id, {
        amountCents: 119_000,
        on: day('2026-11-20'),
        numbers: [invoice],
        remindedBy: ['MA-2026-0007'],
      })
    const known = {
      ...nothing,
      recorded: [paid('p-1', 'RE-2026-0041'), paid('p-2', 'RE-2026-0042')],
    }
    const told = (purpose: string) =>
      bankProposals(came(119_000, purpose), known).map((proposal) => [
        proposal.kind === 'recorded' && proposal.recorded.ids,
        proposal.exact,
      ])

    expect(told('RE-2026-0042 MA-2026-0007')).toEqual([
      [['p-2'], true],
      [['p-1'], false],
    ])
    // By the reminder alone it may be either.
    expect(told('MA-2026-0007')).toEqual([
      [['p-1'], false],
      [['p-2'], false],
    ])
    // But not one whose invoice it does not ask for.
    known.recorded[0] = { ...paid('p-1', 'RE-2026-0041'), remindedBy: [] }
    expect(told('MA-2026-0007')).toEqual([
      [['p-2'], true],
      [['p-1'], false],
    ])
  })

  it('asks for a look where the reminder has another open invoice like the one that is paid', () => {
    const reminders = ['MA-2026-0007']
    const booked = recorded('p-1', {
      amountCents: 119_000,
      on: day('2026-11-20'),
      numbers: ['RE-2026-0042'],
      remindedBy: reminders,
    })
    const told = (purpose: string, openCents: number | null) =>
      bankProposals(came(119_000, purpose), {
        ...nothing,
        recorded: [booked],
        receivables:
          openCents === null
            ? []
            : [receivable('RE-2026-0043', openCents, { remindedBy: reminders })],
      }).map(({ kind, exact, reason }) => [kind, exact, reason])
    const booking = 'Schon gebucht, Betrag und Tag passen'
    const like = `${booking}, aber zur Mahnung ist noch eine passende Rechnung offen, bitte prüfen`

    // Both may be it, and a click on the first one books nothing twice.
    expect(told('Mahnung MA-2026-0007', 119_000)).toEqual([
      ['recorded', false, like],
      ['receivables', true, 'Mahnung MA-2026-0007 im Verwendungszweck, der Betrag stimmt'],
    ])
    // So may an open one with the fee of the reminder.
    expect(
      bankProposals(came(119_000, 'MA-2026-0007'), {
        ...nothing,
        recorded: [booked],
        receivables: [
          receivable('RE-2026-0043', 118_500, { remindedBy: reminders }),
          receivable('MA-2026-0007', 500, { reminder: true }),
        ],
      })[0],
    ).toMatchObject({ kind: 'recorded', exact: false })
    // The bank says which of the two it is.
    expect(told('MA-2026-0007 RE-2026-0042', 119_000)[0]).toEqual(['recorded', true, booking])
    expect(told('MA-2026-0007 RE-2026-0043', 119_000)).toEqual([
      [
        'receivables',
        true,
        'Mahnung MA-2026-0007 und Rechnung RE-2026-0043 im Verwendungszweck, der Betrag stimmt',
      ],
      ['recorded', false, 'Schon gebucht für eine andere Rechnung, bitte prüfen'],
    ])
    // Another amount is another invoice, and with nothing open it can only be that booking.
    expect(told('Mahnung MA-2026-0007', 23_800)[0]).toEqual(['recorded', true, booking])
    expect(told('Mahnung MA-2026-0007', null)).toEqual([['recorded', true, booking]])
    // Nor is one alike in question that the reminder does not ask for.
    expect(
      bankProposals(came(119_000, 'Mahnung MA-2026-0007', 'Familie Berg'), {
        ...nothing,
        recorded: [booked],
        receivables: [receivable('RE-2026-0045', 119_000)],
      })[0],
    ).toMatchObject({ kind: 'recorded', exact: true })

    // Paid in two parts, each for an invoice of another reminder.
    const part = (id: string, amountCents: number, invoice: string, reminder: string) =>
      recorded(id, {
        amountCents,
        on: day('2026-11-20'),
        numbers: [invoice],
        remindedBy: [reminder],
      })

    expect(
      bankProposals(came(119_000, 'Mahnungen MA-2026-0007 und MA-2026-0008'), {
        ...nothing,
        recorded: [
          part('p-1', 50_000, 'RE-2026-0042', 'MA-2026-0007'),
          part('p-2', 69_000, 'RE-2026-0044', 'MA-2026-0008'),
        ],
        receivables: [receivable('RE-2026-0043', 119_000, { remindedBy: reminders })],
      })[0],
    ).toMatchObject({ kind: 'recorded', exact: false })
  })

  it('takes a number a supplier has as well for that of a reminder only with a look', () => {
    const known = {
      ...nothing,
      receivables: [receivable('RE-2026-0042', 119_000, { remindedBy: ['MA-2026-0007'] })],
      payables: [payable('MA-2026-0007', 119_000, { creditNote: true })],
    }

    expect(bankProposals(came(119_000, 'MA-2026-0007'), known)).toMatchObject([
      { kind: 'receivables', exact: false },
      { kind: 'payables', exact: false },
    ])
  })

  it('leaves nothing over to one of the payers of a batch', () => {
    const known = { ...nothing, receivables: [receivable('RE-2026-0042', 11_900)] }
    const text = 'RE-2026-0042; RE-2026-0043'

    expect(bankProposals(came(49_850, text), known)).toMatchObject([{ restCents: 37_950 }])
    expect(bankProposals(came(49_850, `Sammelbuchung: ${text}`), known)).toEqual([])
    // Nor all of it to one whose invoice would take it, of a customer or of a supplier.
    expect(
      bankProposals(came(49_850, `Sammelbuchung: ${text}`), {
        ...nothing,
        receivables: [receivable('RE-2026-0042', 119_000)],
      }),
    ).toEqual([])
    expect(
      bankProposals(came(-49_850, 'Sammelbuchung: RG-88123; RG-9'), {
        ...nothing,
        payables: [payable('RG-88123', 119_000)],
      }),
    ).toEqual([])
  })

  it('pays several invoices at once, in their order where it is too little', () => {
    const open = [receivable('RE-2026-0042', 10_000), receivable('RE-2026-0044', 20_000)]
    const purpose = 'RE-2026-0042 + RE-2026-0044'

    expect(bankProposals(came(30_000, purpose), { ...nothing, receivables: open })).toMatchObject([
      {
        shares: [
          { documentId: 'd-RE-2026-0042', amountCents: 10_000 },
          { documentId: 'd-RE-2026-0044', amountCents: 20_000 },
        ],
        exact: true,
      },
    ])
    expect(bankProposals(came(15_000, purpose), { ...nothing, receivables: open })).toMatchObject([
      {
        shares: [
          { documentId: 'd-RE-2026-0042', amountCents: 10_000 },
          { documentId: 'd-RE-2026-0044', amountCents: 5_000 },
        ],
        exact: false,
      },
    ])
  })

  it('does not take the number of a supplier for the shorter one of a customer, or the other way round', () => {
    const sure = (
      transaction: BankTransaction,
      known: Partial<Parameters<typeof bankProposals>[1]>,
    ) => bankProposals(transaction, { ...nothing, ...known }).filter((each) => each.exact)

    // Alone, "-B" may be a word of the payer.
    expect(
      sure(came(10_000, 'RE-7001-B'), { receivables: [receivable('RE-7001', 10_000)] }),
    ).toHaveLength(1)
    expect(
      sure(came(10_000, 'RE-7001-B'), {
        receivables: [receivable('RE-7001', 10_000)],
        payables: [payable('RE-7001-B', 4_000, { creditNote: true })],
      }),
    ).toEqual([])
    expect(
      sure(came(-10_000, 'RE-7001-B'), {
        payables: [payable('RE-7001', 10_000)],
        receivables: [receivable('RE-7001-B', 4_000)],
      }),
    ).toEqual([])
    // Paid already, it is as little the shorter one.
    expect(
      sure(came(10_000, 'RE-7001-B'), {
        receivables: [receivable('RE-7001', 10_000)],
        recorded: [recorded('p-1', { amountCents: 4_000, numbers: ['RE-7001-B'] })],
      }),
    ).toEqual([])
  })

  it('takes a word before the number of a supplier for a word, whatever the business numbers itself', () => {
    const numbersIn = (
      transaction: BankTransaction,
      known: Partial<Parameters<typeof bankProposals>[1]>,
    ) =>
      bankProposals(transaction, { ...nothing, ...known })
        .filter((each) => each.exact)
        .map((each) =>
          each.kind === 'payables'
            ? each.payments.map((payment) => payment.number)
            : each.kind === 'receivables'
              ? each.shares.map((share) => share.number)
              : each.kind,
        )
    const theirs = [payable('2026-0042', 6_000), payable('2026-0043', 4_000)]
    const both = came(-10_000, 'RE 2026-0042, RE 2026-0043')

    // Open, or paid already.
    for (const known of [
      { receivables: [receivable('RE-2026-0042', 7_000)] },
      { recorded: [recorded('p-1', { amountCents: 7_000, numbers: ['RE-2026-0042'] })] },
    ]) {
      expect(numbersIn(both, { ...known, payables: theirs })).toEqual([['2026-0042', '2026-0043']])
    }

    // And the other way round.
    expect(
      numbersIn(came(10_000, 'RE 2026-0042, RE 2026-0043'), {
        receivables: [receivable('2026-0042', 6_000), receivable('2026-0043', 4_000)],
        payables: [payable('RE-2026-0042', 7_000)],
      }),
    ).toEqual([['2026-0042', '2026-0043']])

    // What was paid to them by hand is known by its number as well.
    const byHand = recorded('p-2', {
      kind: 'incoming_payment',
      amountCents: -6_000,
      partner: 's-1',
      partnerName: 'Elektro-Großhandel Müller GmbH & Co. KG',
      numbers: ['2026-0042'],
    })

    expect(
      numbersIn(came(-6_000, 'RE 2026-0042', 'EGM'), {
        recorded: [byHand],
        receivables: [receivable('RE-2026-0042', 7_000)],
      }),
    ).toEqual(['recorded'])

    // Two suppliers, and one of them numbers with the word: it is that one's.
    expect(
      numbersIn(came(-6_000, 'RE 2026-0042'), {
        payables: [payable('2026-0042', 6_000)],
        recorded: [{ ...byHand, amountCents: -7_000, numbers: ['RE-2026-0042'] }],
      }),
    ).toEqual([])

    // A part of a word is none.
    expect(
      numbersIn(came(-6_000, 'RA-1234'), {
        payables: [payable('A-1234', 6_000)],
        receivables: [receivable('RA-1234', 7_000)],
      }),
    ).toEqual([])

    // Nor are digits before it a word.
    expect(
      numbersIn(came(-6_000, 'RE 1-2026-0042'), {
        payables: [payable('2026-0042', 6_000)],
        receivables: [receivable('RE-1-2026-0042', 7_000)],
      }),
    ).toEqual([])
  })

  it('finds a number that has more than two others between its signs itself, as it is written', () => {
    const found = (text: string, ...payables: readonly OpenPayable[]) =>
      bankProposals(came(-10_000, text), { ...nothing, payables }).map((each) => [
        each.kind === 'payables' ? each.payments.map((payment) => payment.number) : each.kind,
        each.exact,
      ])

    for (const [shorter, longer] of [
      ['RG-88123', 'RG-88123 / 2'],
      ['2026-0042', '2026-0042 - 1'],
      // Typed in with one space too many, which no bank writes.
      ['RG-88123', 'RG-88123  /  2'],
    ] as const) {
      const text = `Rechnung ${longer.replaceAll('  ', ' ')} vom 20.11.`

      for (const openCents of [10_000, 50_000]) {
        expect(
          found(text, payable(shorter, openCents), payable(longer, 10_000)),
          `${longer}, ${String(openCents)}`,
        ).toEqual([[[longer], true]])
      }

      // The shorter one alone in the text is not the longer.
      expect(
        found(`Rechnung ${shorter}`, payable(shorter, 10_000), payable(longer, 10_000)),
      ).toEqual([[[shorter], true]])
    }

    // Nor does the name of the payer begin with its last letter.
    expect(
      bankProposals(came(-10_000, 'RG-88123', 'Berg Haustechnik'), {
        ...nothing,
        payables: [payable('RG-88123', 10_000), payable('RG-88123-B', 10_000)],
      }).map((each) => [
        each.kind === 'payables' ? each.payments.map((payment) => payment.number) : each.kind,
        each.exact,
      ]),
    ).toEqual([[['RG-88123'], true]])

    expect(namesNumber('RG-88123 / 2', 'RG-88123 / 2')).toBe(true)
    // With others between than it has there, it is not that number.
    expect(namesNumber('RG-88123 + 2', 'RG-88123 / 2')).toBe(false)
    expect(namesNumber('RG / 88123 / 2', 'RG-88123 / 2')).toBe(false)
    // Behind a hyphen it stands by itself as any other.
    expect(namesNumber('10042-2026 / 7', '10042', ['2026 / 7'])).toBe(true)
    expect(namesNumber('10042-2026 / 7', '10042')).toBe(false)
    // Whichever of two with the same letters comes first, and only the one that is written so.
    for (const alike of [
      ['2026 / 7', '2026-7'],
      ['2026-7', '2026 / 7'],
    ]) {
      expect(
        found(
          '10042-2026 / 7',
          payable('10042', 4_000),
          ...alike.map((each) => payable(each, 6_000)),
        )[0],
      ).toEqual([['10042', '2026 / 7'], true])
    }
  })

  it('is sure of a number two have only where the name or the amount tells which', () => {
    const paid = recorded('p-1', {
      kind: 'incoming_payment',
      amountCents: -10_000,
      partner: 's-1',
      partnerName: 'Elektro-Großhandel Müller GmbH & Co. KG',
      numbers: ['RG-1234'],
    })
    const other = (openCents: number) =>
      payable('RG-1234', openCents, {
        invoiceId: 'i-other',
        supplierId: 's-2',
        supplierName: 'Solar Nord AG',
      })
    const sure = (name: string | null, known: Partial<Parameters<typeof bankProposals>[1]>) =>
      bankProposals(came(-10_000, 'Rechnung RG-1234', name), { ...nothing, ...known }).map(
        (each) => [each.kind, each.exact],
      )

    // One paid by hand, the other open with the same amount.
    const both = { recorded: [paid], payables: [other(10_000)] }

    expect(sure(null, both)).toEqual([
      ['payables', false],
      ['recorded', false],
    ])
    expect(sure('Elektro-Großhandel Müller', both)).toEqual([
      ['recorded', true],
      ['payables', false],
    ])
    expect(sure('Solar Nord AG', both)).toEqual([
      ['payables', true],
      ['recorded', false],
    ])

    // With another amount the other one is it only by name.
    const more = { recorded: [paid], payables: [other(50_000)] }

    expect(sure(null, more)[0]).toEqual(['recorded', true])
    expect(sure('Solar Nord AG', more)).toEqual([
      ['payables', false],
      ['recorded', false],
    ])
    // Booked with another amount: it counts where the bank names its partner.
    const before = {
      recorded: [{ ...paid, amountCents: -50_000 }],
      payables: [other(10_000)],
    }

    expect(sure(null, before)).toEqual([['payables', true]])
    expect(sure('Elektro-Großhandel Müller', before)).toEqual([['payables', false]])
    // The same number, whatever each of them writes between its digits.
    expect(
      sure(null, {
        payables: [payable('RG-1234', 10_000), { ...other(10_000), number: 'RG-12-34' }],
      }),
    ).toEqual([
      ['payables', false],
      ['payables', false],
    ])
    // Two open ones are each put to it, and neither for certain.
    expect(
      bankProposals(came(-10_000, 'Rechnung RG-1234'), {
        ...nothing,
        payables: [payable('RG-1234', 10_000), other(10_000)],
      }),
    ).toMatchObject([
      { payments: [{ invoiceId: 'i-RG-1234' }], exact: false },
      { payments: [{ invoiceId: 'i-other' }], exact: false },
    ])
    // And one of the business itself, which nobody is paid for.
    expect(
      sure(null, {
        payables: [payable('RG-1234', 10_000)],
        receivables: [receivable('RG-1234', 10_000)],
        recorded: [recorded('p-2', { numbers: ['RG-1234'] })],
      }),
    ).toEqual([['payables', true]])
  })

  it('takes what stands behind a hyphen for another number only where it is of the same side', () => {
    const sure = (known: Partial<Parameters<typeof bankProposals>[1]>) =>
      bankProposals(came(10_000, 'RE-2026-0050-1017'), { ...nothing, ...known }).some(
        (each) => each.kind === 'receivables' && each.exact,
      )

    expect(
      sure({ receivables: [receivable('RE-2026-0050', 6_000), receivable('1017', 4_000)] }),
    ).toBe(true)
    // The number of a supplier, by chance.
    expect(
      sure({
        receivables: [receivable('RE-2026-0050', 10_000)],
        payables: [payable('1017', 4_000)],
      }),
    ).toBe(false)
  })

  it('looks behind a hyphen also where the longer number stands there', () => {
    const named = (text: string, known: Partial<Parameters<typeof bankProposals>[1]>) =>
      bankProposals(came(10_000, text), { ...nothing, ...known }).flatMap((each) =>
        each.kind === 'receivables' && each.reason.includes('Verwendungszweck')
          ? each.shares.map((share) => share.number)
          : [],
      )
    const both = { receivables: [receivable('10042', 10_000), receivable('100431', 20_000)] }

    expect(named('10042-100431', both)).toEqual(['10042'])
    // The longer one goes on, and is another number then: neither is named.
    expect(named('10042-100431-1', both)).toEqual([])
    // The number of a supplier, by chance, longer or not.
    for (const number of ['1017', '101788']) {
      const known = {
        receivables: [receivable('10042', 10_000)],
        payables: [payable(number, 10_000, { creditNote: true })],
      }

      expect([number, named(`10042-${number}`, known)]).toEqual([number, []])
      expect([number, named(`10042 ${number}`, known)]).toEqual([number, ['10042']])
    }
  })

  it('tells payments booked already apart by what the bank names of them, and by its name', () => {
    const to = (id: string, partner: string, ...numbers: readonly string[]) =>
      recorded(id, {
        kind: 'incoming_payment',
        amountCents: -10_000,
        partner,
        partnerName: partner,
        numbers,
      })
    const told = (text: string, name: string | null, ...some: readonly RecordedOnBank[]) =>
      bankProposals(came(-10_000, text, name), { ...nothing, recorded: some }).map((each) => [
        each.kind === 'recorded' && each.recorded.ids.join(),
        each.exact,
      ])
    const both = to('p-1', 'Kabel Nord', 'RG-1001', 'RG-1002')
    const second = to('p-2', 'Licht Süd', 'RG-1002')

    // What the other one paid, too, is not named here, and where it is, it tells nobody apart.
    expect(told('RG-1001', null, both, second)[0]).toEqual(['p-1', true])
    expect(told('RG-1002', null, both, second)).toEqual([
      ['p-1', false],
      ['p-2', false],
    ])
    expect(told('RG-1001 RG-1002', null, both, second)).toEqual([
      ['p-1', false],
      ['p-2', false],
    ])

    // The same number at two of them: the name decides, but not between two of the one it fits.
    const same = [to('p-3', 'Kabel Nord', 'RG-1234'), to('p-4', 'Licht Süd', 'RG-1234')]

    expect(told('RG-1234', 'Licht Süd GmbH', ...same)[0]).toEqual(['p-4', true])
    expect(told('RG-1234', null, ...same).filter(([, exact]) => exact)).toEqual([])
    expect(
      told('RG-1234', 'Licht Süd GmbH', ...same, to('p-5', 'Licht Süd', 'RG-1234')).filter(
        ([, exact]) => exact,
      ),
    ).toEqual([])
    // Nor beside one whose own number is of a third as well: the bank names that, too.
    expect(
      bankProposals(came(-10_000, 'RG-1234 RG-1002'), {
        ...nothing,
        payables: [
          payable('RG-1002', 10_000, { supplierId: 's-3', supplierName: 'Dach und Fach AG' }),
        ],
        recorded: [...same.slice(1), to('p-6', 'Kabel Nord', 'RG-1002')],
      }).filter(({ kind, exact }) => kind === 'recorded' && exact),
    ).toEqual([])
    // Nor beside two that are together of all the numbers the bank names.
    expect(
      told(
        'RG-1234 RG-1001',
        'Licht Süd GmbH',
        ...same.slice(1),
        { ...to('p-7', 'Kabel Nord', 'RG-1234'), amountCents: -6_000 },
        { ...to('p-8', 'Kabel Nord', 'RG-1001'), amountCents: -4_000 },
      ),
    ).toEqual([
      ['p-4', false],
      ['p-7,p-8', false],
    ])
    // Nor by a number of its own that is written otherwise than the bank does.
    expect(
      told(
        'RG-88123 / 2 und RG-1001',
        'Kabel Nord GmbH',
        to('p-9', 'Kabel Nord', 'RG-88123/2', 'RG-1001'),
        to('p-10', 'Licht Süd', 'RG-88123 / 2'),
      ),
    ).toEqual([
      ['p-9', false],
      ['p-10', false],
    ])
    // Nor between two that only what stands between their digits tells apart, where it names both.
    expect(
      told(
        'RG-88123 / 2 und RG-88123 + 2',
        'Kabel Nord GmbH',
        to('p-11', 'Kabel Nord', 'RG-88123 / 2'),
        to('p-12', 'Licht Süd', 'RG-88123 + 2'),
      ).filter(([, exact]) => exact),
    ).toEqual([])
    // Small letters and another space make no other number of it.
    expect(
      told(
        'RG-88123 / 2',
        'Kabel Nord GmbH',
        to('p-13', 'Kabel Nord', 'rg-88123 / 2'),
        to('p-14', 'Licht Süd', 'RG-88123  / 2'),
      ).filter(([, exact]) => exact),
    ).toEqual([['p-13', true]])
    // Nor where it names an invoice of each.
    expect(
      told('RG-1234 RG-1001', 'Licht Süd GmbH', ...same.slice(1), both).filter(
        ([, exact]) => exact,
      ),
    ).toEqual([])
  })

  it('takes two suppliers of the same name for two', () => {
    const payables = (second: string) => [
      payable('RG-88123', 10_000),
      payable('RG-88125', 20_000, { supplierId: second }),
    ]
    const together = (second: string) =>
      bankProposals(came(-30_000, 'RG-88123 und RG-88125'), {
        ...nothing,
        payables: payables(second),
      }).some((each) => each.kind === 'payables' && each.payments.length === 2)

    expect([together('s-1'), together('s-2')]).toEqual([true, false])
  })

  it('means the longer of two numbers where one stands inside the other', () => {
    const paid = (cents: number, purpose: string) =>
      bankProposals(came(-cents, purpose), {
        ...nothing,
        payables: [payable('RG-88123', 10_000), payable('RG-88123A', 20_000)],
      }).flatMap((each) =>
        each.kind === 'payables'
          ? each.payments.map(({ number, amountCents }) => [number, amountCents])
          : [],
      )

    expect(paid(20_000, 'Rechnung RG-88123A vom 03.11.')).toEqual([['RG-88123A', 20_000]])
    expect(paid(10_000, 'RG-88123')).toEqual([['RG-88123', 10_000]])
    // Each of them by itself, in any order.
    expect(paid(30_000, 'RG-88123A, RG-88123')).toEqual([
      ['RG-88123', 10_000],
      ['RG-88123A', 20_000],
    ])
    // However the bank breaks it, as long as the two stay together where the shorter one ends.
    for (const text of ['RG88123A', 'RG 88123A', 'RG-88 123A']) {
      expect(paid(20_000, text)).toEqual([['RG-88123A', 20_000]])
    }

    // Also before a word the bank wrote right behind it.
    expect(paid(20_000, 'RG-88123ADANKE')).toEqual([['RG-88123A', 20_000]])

    // Before a day or a discount it is still the longer one.
    for (const text of ['RG-88123A- 20.11.2026', 'RG-88123A-20.11.2026', 'RG-88123A -3% Skonto']) {
      expect(paid(20_000, text)).toEqual([['RG-88123A', 20_000]])
    }

    // Where a third one goes on that is not open, it is neither of the two.
    for (const text of ['RG-88123A-4711', 'RG-88123A -4711', 'RG-88123A- 4711']) {
      expect(
        bankProposals(came(-10_000, text), {
          ...nothing,
          payables: [payable('RG-88123', 10_000), payable('RG-88123A', 20_000)],
        }),
      ).toMatchObject([{ reason: 'Nur der Betrag passt, bitte prüfen', exact: false }])
    }

    // Somebody called A. or the invoice A: the person booking it sees both.
    expect(paid(10_000, 'RG-88123 A. Berg')).toEqual([['RG-88123', 10_000]])
    expect(paid(30_000, 'RG-88123 A')).toHaveLength(2)
    expect(
      bankProposals(came(20_000, 'RE-7001-B'), {
        ...nothing,
        receivables: [receivable('RE-7001', 10_000), receivable('RE-7001-B', 20_000)],
      }),
    ).toMatchObject([{ shares: [{ documentId: 'd-RE-7001-B', amountCents: 20_000 }], exact: true }])
  })

  it('means the longer of two numbers of different suppliers, and both where both stand there', () => {
    const named = (cents: number, purpose: string) =>
      bankProposals(came(-cents, purpose), {
        ...nothing,
        payables: [
          payable('RG-88123', 20_000),
          payable('RG-88123A', 20_000, { supplierId: 's-2', supplierName: 'Kabel Süd' }),
        ],
      }).flatMap((each) => (each.kind === 'payables' ? each.payments : []).map((one) => one.number))

    expect(named(20_000, 'RG-88123A')).toEqual(['RG-88123A'])
    expect(named(20_000, 'RG-88123')).toEqual(['RG-88123'])
    expect(named(20_000, 'RG-88123A und RG-88123').toSorted()).toEqual(['RG-88123', 'RG-88123A'])
    // Also where the shorter one stands in it twice, and only the second time ends before the "A".
    expect(
      bankProposals(came(-20_000, '1234-1234 A'), {
        ...nothing,
        payables: [
          payable('1234', 20_000),
          payable('1234-1234A', 20_000, { supplierId: 's-2', supplierName: 'Kabel Süd' }),
        ],
      })
        .flatMap((each) => (each.kind === 'payables' ? each.payments : []))
        .map((one) => one.number)
        .toSorted(),
    ).toEqual(['1234', '1234-1234A'])
  })

  it('means both of two numbers of digits alone, however the bank breaks the hyphen between', () => {
    for (const text of ['10042-10043', '10042- 10043', '10042 -10043']) {
      expect(
        bankProposals(came(30_000, text), {
          ...nothing,
          receivables: [receivable('10042', 10_000), receivable('10043', 20_000)],
        }),
      ).toMatchObject([
        {
          shares: [
            { documentId: 'd-10042', amountCents: 10_000 },
            { documentId: 'd-10043', amountCents: 20_000 },
          ],
          exact: true,
        },
      ])
    }
  })

  it('takes no number out of the name of a partner for that of an invoice', () => {
    const built = { customerId: 'c-2', customerName: 'Bau 2000 GmbH' }
    const told = (known: Partial<Parameters<typeof bankProposals>[1]>) =>
      bankProposals(came(10_000, 'Danke', 'Bau 2000 GmbH'), { ...nothing, ...known })

    // The one of the name, and not what somebody else has under that number.
    expect(
      told({ receivables: [receivable('2000', 10_000), receivable('2001', 10_000, built)] }),
    ).toMatchObject([{ kind: 'receivables', shares: [{ number: '2001' }] }])
    expect(told({ recorded: [recorded('p-1', { numbers: ['2000'] })] })).toMatchObject([
      { kind: 'recorded', exact: false },
    ])
    // Nor is it the money of who had that invoice: it stands behind the cash.
    expect(
      told({
        recorded: [recorded('p-1')],
        everyNumber: [{ number: '2000', partner: 'c-berg', own: true }],
        cash: [{ id: 'k-1', number: 1, on: day('2026-11-20'), amountCents: 10_000 }],
      }).map((each) => each.kind),
    ).toEqual(['account', 'recorded'])
  })

  it('is not for certain the whole of a batch, which has several parts', () => {
    const told = (transaction: BankTransaction) =>
      bankProposals(transaction, {
        ...nothing,
        receivables: [receivable('RE-2026-0042', 10_000)],
        payables: [payable('RG-88123', 10_000)],
      }).map((each) => [each.kind, each.exact, each.reason])

    expect(told(came(10_000, 'Sammelbuchung: RE-2026-0042; Danke'))).toEqual([
      [
        'receivables',
        false,
        'Rechnung RE-2026-0042 im Verwendungszweck, der Betrag stimmt, aber es ist eine Sammelbuchung, bitte prüfen',
      ],
    ])
    expect(told(came(-10_000, 'Sammelbuchung: RG-88123; Danke'))).toMatchObject([
      ['payables', false, expect.stringContaining('Sammelbuchung') as string],
    ])
    expect(told(came(10_000, 'RE-2026-0042; Danke'))[0]?.slice(0, 2)).toEqual(['receivables', true])
  })

  it('is not for certain what one invoice was paid with, where it is a batch', () => {
    const told = (
      purpose: string,
      change: Partial<RecordedOnBank>,
      name: string | null = null,
    ): (readonly [boolean, string])[] =>
      bankProposals(came(10_000, purpose, name), {
        ...nothing,
        recorded: [recorded('p-1', change)],
      }).map((each) => [each.exact, each.reason])
    const fits = 'Schon gebucht, Betrag und Tag passen'
    const asks = [[false, `${fits}, aber es ist eine Sammelbuchung, bitte prüfen`]]
    const one = { numbers: ['RE-2026-0042'] }

    expect(told('Sammelbuchung: RE-2026-0042; Danke', one)).toEqual(asks)
    // On account, by the name alone.
    expect(told('Sammelbuchung: Danke; Danke', {}, 'Thomas Berg')).toEqual(asks)
    expect(told('RE-2026-0042; Danke', one)).toEqual([[true, fits]])
    // Two parts of one invoice are one all the same.
    expect(
      bankProposals(came(10_000, 'Sammelbuchung: RE-2026-0042; Danke'), {
        ...nothing,
        recorded: [
          recorded('p-1', { ...one, amountCents: 6_000 }),
          recorded('p-2', { ...one, amountCents: 4_000 }),
        ],
      }).map((each) => [each.exact, each.reason]),
    ).toEqual([
      [
        false,
        'Schon gebucht in 2 Buchungen, Betrag und Tag passen, aber es ist eine Sammelbuchung, bitte prüfen',
      ],
    ])
    // It stays before what would book the money anew, and before cash.
    expect(
      bankProposals(came(10_000, 'Sammelbuchung: RE-2026-0042; RE-2026-0043', 'Thomas Berg'), {
        ...nothing,
        receivables: [receivable('RE-2026-0042', 5_000), receivable('RE-2026-0043', 5_000)],
        recorded: [recorded('p-1')],
        cash: [{ id: 'k-1', number: 1, on: day('2026-11-20'), amountCents: 10_000 }],
      }).map((each) => [each.kind, each.exact]),
    ).toEqual([
      ['recorded', false],
      ['receivables', true],
      ['account', true],
    ])
    // Of several invoices paid in one the bank names not each, or none.
    const more = { numbers: ['RE-2026-0042', 'RE-2026-0043'] }

    expect(told('Sammelbuchung: RE-2026-0042; Danke', more)).toEqual(asks)
    expect(told('Sammelbuchung: Danke; Danke', more, 'Thomas Berg')).toEqual(asks)
    expect(
      told('Sammelbuchung: RE-2026-0042; RE-2026-0043', {
        numbers: [...more.numbers, 'RE-2026-0044'],
      }),
    ).toEqual(asks)
    // Several invoices paid in one, and all of it booked by hand, may be the whole.
    expect(told('Sammelbuchung: RE-2026-0042; RE-2026-0043', more)).toEqual([[true, fits]])
    expect(
      told('Sammelbuchung: Danke; Danke', { kind: 'entry', partner: null, partnerName: null }),
    ).toEqual([[true, fits]])
  })

  it('is not one a customer paid whose number stands inside that of a credit note', () => {
    const told = (...suppliers: readonly string[]) =>
      bankProposals(came(10_000, 'RG-88123'), {
        ...nothing,
        payables: suppliers.map((supplierId) =>
          payable('RG-88123', 10_000, { invoiceId: supplierId, supplierId, creditNote: true }),
        ),
        recorded: [recorded('p-1', { numbers: ['88123'] })],
      }).map((each) => [each.kind, each.exact])

    expect(told('s-1')).toEqual([
      ['payables', true],
      ['recorded', false],
    ])
    // Also where two suppliers have a credit note of that number.
    expect(told('s-1', 's-2')).toEqual([
      ['payables', false],
      ['payables', false],
      ['recorded', false],
    ])
    // Without one it is the number of the customer, with a word before it.
    expect(told()).toEqual([['recorded', true]])
  })

  it('stands together with no more others of a supplier than are paid at once', () => {
    const together = (count: number) =>
      bankProposals(came(-10_000 * count, 'Monatsrechnung', 'Elektro-Großhandel Müller'), {
        ...nothing,
        payables: Array.from({ length: count }, (_, index) =>
          payable(`RG-${String(1_000 + index)}`, 10_000),
        ),
      }).map((each) => (each.kind === 'payables' ? each.payments.length : each.kind))

    expect(together(mostPaidAtOnce)).toEqual([mostPaidAtOnce])
    expect(together(mostPaidAtOnce + 1)).toEqual([])
  })

  it('is found at once in a batch that names all that is open', () => {
    const numbers = Array.from({ length: 70 }, (_, index) =>
      index % 2 === 0 ? `RE-2026-${String(1_000 + index)}` : `2026-${String(1_000 + index)}`,
    )
    const [first] = bankProposals(came(700_000, `Sammelbuchung ${numbers.join(' ')}`), {
      ...nothing,
      receivables: numbers.map((number) => receivable(number, 10_000)),
    })

    expect(first).toMatchObject({ kind: 'receivables', exact: true })
    expect(first?.kind === 'receivables' ? first.shares : []).toHaveLength(70)

    // As much as a purpose holds, each behind the hyphen of the one before.
    const chain = Array.from({ length: 200 }, (_, index) => String(1_000 + index))
    const [all] = bankProposals(came(2_000_000, chain.join('-')), {
      ...nothing,
      receivables: chain.map((number) => receivable(number, 10_000)),
    })

    expect(all?.kind === 'receivables' ? all.shares : []).toHaveLength(200)

    // Made to be slow: the same digits in many writings or lengths, and a text that never ends.
    const writings = Array.from(
      { length: 64 },
      (_, index) =>
        `1${[...'111111'].map((sign, place) => ((index >> place) & 1 ? `/${sign}` : sign)).join('')}1`,
    )
    const lengths = Array.from({ length: 57 }, (_, index) => '1'.repeat(4 + index))

    for (const text of [`${'1111-'.repeat(199)}2`, '1'.repeat(1_000), '1 '.repeat(500)]) {
      for (const numbers of [writings, lengths]) {
        bankProposals(came(-700_000, text), {
          ...nothing,
          payables: numbers.map((number) => payable(number, 10_000)),
        })
      }
    }

    // A page has fifty of them and reckons them in one go, while the server answers nobody.
    // It once took thirteen seconds. The limit leaves room for a runner busy with others.
  }, 10_000)

  it('takes all that is open of a name less the discount, too', () => {
    const discount = (amountCents: number) => ({
      discount: { amountCents, lastDay: day('2026-12-31') },
    })
    const open = [
      receivable('RE-2026-0042', 10_000, discount(200)),
      receivable('RE-2026-0043', 20_000, discount(400)),
    ]
    const proposed = (amount: number) =>
      bankProposals(came(amount, 'Danke', 'Thomas Berg'), { ...nothing, receivables: open })

    expect(proposed(29_400)).toMatchObject([
      {
        shares: [
          { amountCents: 9_800, discountCents: 200 },
          { amountCents: 19_600, discountCents: 400 },
        ],
        restCents: 0,
        reason: 'Name passt, der Betrag stimmt mit allem, was offen ist, abzüglich Skonto',
        exact: true,
      },
    ])
    expect(proposed(30_000)).toMatchObject([
      { reason: 'Name passt, der Betrag stimmt mit allem, was offen ist', exact: true },
    ])
    expect(proposed(29_500)).toEqual([])
  })

  it('names no invoice that takes no money, as nothing is left of it but its discount', () => {
    const left = (number: string, openCents: number, amountCents: number) =>
      receivable(number, openCents, { discount: { amountCents, lastDay: day('2026-12-31') } })
    const open = [
      left('RE-2026-0041', 238, 238),
      left('RE-2026-0042', 10_000, 200),
      left('RE-2026-0043', 20_000, 400),
    ]
    const shares = [
      { number: 'RE-2026-0042', amountCents: 9_800, discountCents: 200 },
      { number: 'RE-2026-0043', amountCents: 19_600, discountCents: 400 },
    ]

    for (const purpose of ['Danke', 'RE-2026-0041, RE-2026-0042, RE-2026-0043']) {
      const [proposal] = bankProposals(came(29_400, purpose, 'Thomas Berg'), {
        ...nothing,
        receivables: open,
      })

      expect(proposal).toMatchObject({ shares, restCents: 0, exact: true })
    }
  })

  it('puts nothing on several of one name where they are of two customers', () => {
    const open = [
      receivable('RE-2026-0042', 10_000),
      receivable('RE-2026-0043', 20_000, { customerId: 'c-other', customerName: 'Thomas Berg' }),
    ]

    expect(
      bankProposals(came(30_000, 'Danke', 'Thomas Berg'), { ...nothing, receivables: open }),
    ).toEqual([])
  })

  it('means both of two numbers with the same letters, which nothing tells apart', () => {
    expect(
      bankProposals(came(30_000, 'Rechnung RE1234'), {
        ...nothing,
        receivables: [receivable('RE-1-234', 10_000), receivable('RE-12-34', 20_000)],
      }),
    ).toMatchObject([
      { shares: [{ documentId: 'd-RE-1-234' }, { documentId: 'd-RE-12-34' }], exact: true },
    ])

    // As far as the bank writes what is between them it tells: only that one is meant.
    const wide = ['RG-88123 / 2', 'RG-88123 + 2', 'RG-881232']
    const meant = (purpose: string) =>
      bankProposals(came(-10_000, purpose), {
        ...nothing,
        payables: wide.map((number) => payable(number, 10_000)),
      }).map((each) => [
        each.kind === 'payables' ? each.payments.map(({ number }) => number).join() : each.kind,
        each.exact,
      ])

    for (const number of wide.slice(0, 2)) {
      expect(meant(`Rechnung ${number}`)[0]).toEqual([number, true])
      expect(meant(`Rechnung ${number}`).filter(([, exact]) => exact === true)).toHaveLength(1)
    }

    // Nor is what a shorter one of somebody else stands in, however the others are written.
    for (const longer of [wide.slice(0, 2), wide.slice(0, 2).toReversed()]) {
      expect(
        bankProposals(came(-10_000, 'Rechnung RG-88123 / 2'), {
          ...nothing,
          payables: [
            ...longer.map((number) => payable(number, 10_000)),
            payable('RG-88123', 10_000, { supplierId: 's-2', supplierName: 'Solar Nord AG' }),
          ],
        }),
      ).toMatchObject([{ payments: [{ number: 'RG-88123 / 2' }], exact: true }])
    }

    // And where both are paid together, both.
    expect(
      bankProposals(came(-20_000, 'RG-88123 / 2, RG-88123 + 2'), {
        ...nothing,
        payables: wide.map((number) => payable(number, 10_000)),
      }),
    ).toMatchObject([
      { payments: [{ number: 'RG-88123 / 2' }, { number: 'RG-88123 + 2' }], exact: true },
    ])
  })

  it('goes by the name and the amount without a number, and by the amount alone only once', () => {
    const open = [
      receivable('RE-2026-0042', 10_000),
      receivable('RE-2026-0050', 33_300, { customerId: 'c-nord', customerName: 'Nordblick GmbH' }),
      receivable('RE-2026-0051', 10_000, { customerId: 'c-nord', customerName: 'Nordblick GmbH' }),
    ]
    const proposed = (amount: number, name: string | null) =>
      bankProposals(came(amount, 'Danke', name), { ...nothing, receivables: open })

    expect(proposed(10_000, 'BERG THOMAS')).toMatchObject([
      { customerId: 'c-berg', reason: 'Name passt, der Betrag stimmt', exact: true },
    ])
    expect(proposed(43_300, 'Nordblick GmbH')).toMatchObject([
      {
        customerId: 'c-nord',
        shares: [
          { documentId: 'd-RE-2026-0050', amountCents: 33_300 },
          { documentId: 'd-RE-2026-0051', amountCents: 10_000 },
        ],
      },
    ])
    expect(proposed(33_300, null)).toMatchObject([
      { reason: 'Nur der Betrag passt, bitte prüfen', exact: false },
    ])
    // Two invoices with this amount, and nothing to tell them apart.
    expect(proposed(10_000, null)).toEqual([])
    // Two of the one the bank names, or of two of that name: somebody has to look which.
    for (const customerId of ['c-berg', 'c-son']) {
      const reason = 'Name passt, der Betrag stimmt, beides bei mehreren, bitte prüfen'

      expect(
        bankProposals(came(10_000, 'Danke', 'Thomas Berg'), {
          ...nothing,
          receivables: [...open, receivable('RE-2026-0060', 10_000, { customerId })],
        }),
      ).toMatchObject([
        { customerId: 'c-berg', reason, exact: false },
        { customerId, reason, exact: false },
      ])
    }
    expect(proposed(12_345, 'Berg')).toEqual([])
  })

  it('may be the credit note of a supplier, and never one of their invoices', () => {
    const payables = [payable('RG-88123', 5_000), payable('GS-1004', 5_000, { creditNote: true })]

    expect(bankProposals(came(5_000, 'RG-88123 GS-1004'), { ...nothing, payables })).toMatchObject([
      { kind: 'payables', payments: [{ invoiceId: 'i-GS-1004' }] },
    ])
  })
})

describe('money that went out', () => {
  it('pays the invoice of a supplier, with the discount of its day, and no more than is open', () => {
    const payables = [
      payable('RG-88123', 15_245, { discountOn: (on) => (on <= '2026-11-20' ? 305 : 0) }),
    ]
    const proposed = (amount: number, on = '2026-11-20') =>
      bankProposals(
        { ...came(amount, 'RG-88123'), bookedOn: day(on) },
        { ...nothing, payables, receivables: [receivable('RG-88123', 14_940)] },
      )

    expect(proposed(-14_940)).toMatchObject([
      { kind: 'payables', payments: [{ amountCents: 14_940, discountCents: 305 }], exact: true },
    ])
    expect(proposed(-14_940, '2026-11-21')).toMatchObject([
      { payments: [{ amountCents: 14_940, discountCents: 0 }], exact: false },
    ])
    // A supplier has no credit here: what is too much nobody is proposed.
    expect(proposed(-20_000)).toEqual([])
  })

  it('that returns is booked by a rule of the business, for its own direction alone', () => {
    const rules = [
      { id: 'r-1', contains: 'Allianz', direction: 'out' as const, account: '4360', text: 'Kfz' },
    ]

    expect(
      bankProposals(came(-9_900, 'Beitrag 11/2026', 'ALLIANZ VERSICHERUNG'), { ...nothing, rules }),
    ).toEqual([
      { kind: 'account', account: '4360', text: 'Kfz', reason: 'Regel „Allianz“', exact: true },
    ])
    expect(bankProposals(came(9_900, 'Erstattung Allianz'), { ...nothing, rules })).toEqual([])
  })

  it('has what fits for certain before what asks for a look', () => {
    const rules = [
      { id: 'r-1', contains: 'Miete', direction: 'in' as const, account: '2750', text: 'Miete' },
    ]
    const found = bankProposals(came(119_000, 'Miete Stellplatz', 'Unbekannt'), {
      ...nothing,
      receivables: [receivable('RE-9', 119_000)],
      rules,
    })

    expect(found.map((each) => [each.kind, each.exact])).toEqual([
      ['account', true],
      ['receivables', false],
    ])
  })
})

describe('what is booked already', () => {
  it('is not booked again: the payment somebody entered comes first', () => {
    const known = [recorded('p-1'), recorded('p-2', { on: day('2026-11-01') })]
    const found = bankProposals(came(10_000, 'RE-2026-0042'), {
      ...nothing,
      recorded: known,
      receivables: [receivable('RE-2026-0042', 10_000)],
    })

    // On their account so far, and the bank names an open invoice of theirs.
    expect(found.map((each) => [each.kind, each.exact])).toEqual([
      ['recorded', true],
      ['receivables', true],
    ])
    expect(found[0]).toMatchObject({ recorded: { ids: ['p-1'] } })
    // The same amount the other way is another thing.
    expect(bankProposals(came(-10_000, ''), { ...nothing, recorded: known })).toEqual([])
  })

  it('is for certain where the bank names its partner or its invoice, and else asks for a look', () => {
    const told = (purpose: string, name: string | null, change: Partial<RecordedOnBank> = {}) =>
      bankProposals(came(10_000, purpose, name), {
        ...nothing,
        recorded: [recorded('p-1', change)],
      }).map((each) => [each.exact, each.reason])
    const certain = [[true, 'Schon gebucht, Betrag und Tag passen']]
    const unsure = [[false, 'Schon gebucht, nur Betrag und Tag passen, bitte prüfen']]

    expect(told('Danke', 'Thomas Berg')).toEqual(certain)
    expect(told('RE-2026- 0042', 'Sabine Lang', { numbers: ['RE-2026-0042'] })).toEqual(certain)
    expect(told('Danke', 'Sabine Lang')).toEqual(unsure)
    expect(told('Danke', null)).toEqual(unsure)
    // Whose name is not to be used is compared with nobody.
    expect(told('Danke', 'Thomas Berg', { partnerName: null })).toEqual(unsure)
    // A booking by hand has nobody to compare.
    expect(
      told('Danke', 'Sabine Lang', { kind: 'entry', partner: null, partnerName: null }),
    ).toEqual(certain)
  })

  it('is found by the day the money moved where a cancellation recorded it anew later', () => {
    // The bank is of the 20th of November.
    const told = (name: string | null, on: string, from?: string) =>
      bankProposals(came(10_000, 'Danke', name), {
        ...nothing,
        recorded: [recorded('p-1', { on: on as IsoDate, ...(from && { from: from as IsoDate }) })],
      }).map((each) => [each.exact, each.reason])

    expect(told('Thomas Berg', '2026-12-04', '2026-11-20')).toEqual([
      [true, 'Schon gebucht, Betrag passt, durch ein Storno neu erfasst'],
    ])
    expect(told(null, '2026-12-04', '2026-11-10')).toEqual([
      [false, 'Schon gebucht, durch ein Storno neu erfasst, nur der Betrag passt, bitte prüfen'],
    ])
    // Near the day itself it is said as ever.
    for (const from of ['2026-11-10', '2026-11-21']) {
      expect(told('Thomas Berg', '2026-11-22', from)).toEqual([
        [true, 'Schon gebucht, Betrag und Tag passen'],
      ])
    }
    expect(told('Thomas Berg', '2026-12-04')).toEqual([])
    // Before the customer paid, nothing of it was paid back, nor after the day it is recorded on.
    expect(told('Thomas Berg', '2026-12-04', '2026-11-21')).toEqual([])
    expect(told('Thomas Berg', '2026-11-10', '2026-11-01')).toEqual([])
  })

  it('stands before an open invoice also where one of several has to be chosen', () => {
    const order = (purpose: string, numbers: readonly (readonly string[])[]) =>
      bankProposals(came(10_000, purpose, 'Thomas Berg'), {
        ...nothing,
        receivables: [receivable('RE-2026-0003', 10_000)],
        recorded: numbers.map((each, index) =>
          recorded(`p-${String(index + 1)}`, { numbers: each }),
        ),
      }).map((each) => [each.kind, each.exact])
    const chosen = [
      ['recorded', false],
      ['recorded', false],
      ['receivables', true],
    ]

    // Two of three invoices of one amount are paid, and the money is of one of them.
    expect(order('Danke', [['RE-2026-0001'], ['RE-2026-0002']])).toEqual(chosen)
    // The one the bank names was paid in two halves.
    expect(order('RE-2026-0001', [['RE-2026-0001'], ['RE-2026-0001']])).toEqual(chosen)
    // The open one is named, and two payments on their account may be for it already.
    expect(order('RE-2026-0003', [[], []])).toEqual(chosen)
  })

  it('stands behind an invoice the bank names, also where that asks for a look', () => {
    const order = (purpose: string) =>
      bankProposals(came(10_000, purpose), {
        ...nothing,
        receivables: [receivable('RE-2026-0042', 10_000)],
        recorded: [recorded('e-1', { kind: 'entry', partner: null, partnerName: null })],
        cash: [{ id: 'k-1', number: 1, on: day('2026-11-20'), amountCents: 10_000 }],
      }).map((each) => [each.kind, each.exact])

    expect(order('Sammelbuchung: RE-2026-0042; Danke')).toEqual([
      ['receivables', false],
      ['recorded', true],
      ['account', true],
    ])
  })

  it('of a partner the bank names stands before cash and an invoice it does not name', () => {
    const order = (purpose: string, name: string | null, change: Partial<RecordedOnBank> = {}) =>
      bankProposals(came(10_000, purpose, name), {
        ...nothing,
        receivables: [receivable('RE-2026-0003', 10_000)],
        recorded: [
          recorded('p-1', { numbers: ['RE-2026-0002'], ...change }),
          recorded('p-0', {
            numbers: ['RE-2026-0001'],
            amountCents: 7_000,
            on: day('2026-09-01'),
          }),
        ],
        cash: [{ id: 'k-1', number: 1, on: day('2026-11-20'), amountCents: 10_000 }],
      }).map((each) => [each.kind, each.exact])
    const cash = ['account', true]
    const doubted = ['recorded', false]

    // For another invoice than the one named, which was paid long ago.
    expect(order('RE-2026-0001', 'Thomas Berg')).toEqual([doubted, ['receivables', true], cash])
    // Known by the number alone.
    expect(order('RE-2026-0001', null)).toEqual([doubted, cash, ['receivables', false]])
    // Of somebody the bank does not name it stays behind.
    const lang = { partner: 'c-2', partnerName: 'Lang GmbH' }

    expect(order('RE-2026-0001', null, lang)).toEqual([cash, doubted, ['receivables', false]])
    // Nor does it go before the open one that is named.
    expect(order('RE-2026-0003', 'Thomas Berg')).toEqual([['receivables', true], doubted, cash])
    // Two of that name, or two with that number.
    const both = {
      ...nothing,
      cash: [{ id: 'k-1', number: 1, on: day('2026-11-20'), amountCents: 10_000 }],
    }
    const other = { partner: 'c-2', partnerName: 'Berg' }

    expect(
      bankProposals(came(10_000, 'Danke', 'Thomas Berg'), {
        ...both,
        recorded: [recorded('p-1'), recorded('p-2', other)],
      }).map((each) => [each.kind, each.exact]),
    ).toEqual([doubted, doubted, cash])
    expect(
      bankProposals(came(10_000, 'RE-2026-0002'), {
        ...both,
        receivables: [receivable('RE-2026-0002', 10_000)],
        recorded: [recorded('p-2', { ...other, numbers: ['RE-2026-0002'] })],
      }).map((each) => [each.kind, each.exact]),
    ).toEqual([['receivables', false], doubted, cash])
    // By its name, on account, and the number is one of somebody else.
    expect(order('RE-2026-0001', 'Lang GmbH', { ...lang, numbers: [] })).toEqual([
      doubted,
      cash,
      ['receivables', false],
    ])
  })

  it('stands there also on account, for a refund, and where the number is one the other way', () => {
    const order = (
      amountCents: number,
      purpose: string,
      change: Partial<RecordedOnBank>,
      known: Partial<Parameters<typeof bankProposals>[1]>,
    ) =>
      bankProposals(came(amountCents, purpose, 'Volksbank'), {
        ...nothing,
        recorded: [recorded('p-1', { amountCents, ...change })],
        cash: [{ id: 'k-1', number: 1, on: day('2026-11-20'), amountCents }],
        ...known,
      }).map((each) => [each.kind, each.exact, each.kind === 'recorded' ? each.reason : ''])
    const open = { receivables: [receivable('RE-2026-0001', 20_000)] }
    const cash = ['account', true, '']
    const without = ['recorded', false, 'Schon gebucht, aber ohne Rechnung, bitte prüfen']

    // Part of an invoice, booked without it.
    expect(order(10_000, 'Abschlag RE-2026-0001', {}, open)).toEqual([
      ['receivables', false, ''],
      without,
      cash,
    ])
    expect(order(-10_000, 'Erstattung RE-2026-0001', { kind: 'refund' }, open)).toEqual([
      without,
      cash,
    ])
    // An invoice paid less a credit note, which is the one the bank names.
    expect(
      order(
        -10_000,
        'GS-77',
        {
          kind: 'incoming_payment',
          partner: 's-1',
          partnerName: 'Elektro-Großhandel Müller GmbH & Co. KG',
          numbers: ['RG-88123'],
        },
        { payables: [payable('GS-77', 5_000, { creditNote: true })] },
      ),
    ).toEqual([['recorded', false, 'Schon gebucht für eine andere Rechnung, bitte prüfen'], cash])
    // For an invoice settled long ago, of which nothing is open and no payment is left here.
    const settled = { everyNumber: [{ number: 'RE-2026-0001', own: true, partner: 'c-berg' }] }

    expect(order(-10_000, 'Erstattung RE-2026-0001', { kind: 'refund' }, settled)).toEqual([
      without,
      cash,
    ])
    expect(order(10_000, 'Nachtrag zu RE-2026-0001', {}, settled)).toEqual([without, cash])
    // It says whose it is, and is no reason to be certain of money of somebody else.
    expect(
      order(10_000, 'Nachtrag zu RE-2026-0001', { partner: 'c-2' }, settled).map(([kind]) => kind),
    ).toEqual(['account', 'recorded'])
    // Of somebody whose number is not there it stays a guess.
    expect(order(10_000, 'Abschlag', {}, open).map(([kind]) => kind)).toEqual([
      'account',
      'recorded',
    ])
  })

  it('takes the number of an invoice settled long ago for that of no open one', () => {
    const reasons = (...known: readonly string[]) =>
      bankProposals(came(-10_000, 'RG-88121A'), {
        ...nothing,
        payables: [payable('RG-88121', 10_000)],
        everyNumber: known.map((number) => ({ number, own: false, partner: 's-2' })),
      }).map((each) => [each.exact, each.reason])

    expect(reasons()).toEqual([[true, 'Rechnung RG-88121 im Verwendungszweck, der Betrag stimmt']])
    expect(reasons('RG-88121A')).toEqual([[false, 'Nur der Betrag passt, bitte prüfen']])
  })

  describe('one by one and paid in one transfer', () => {
    const part = (id: string, amountCents: number, change: Partial<RecordedOnBank> = {}) =>
      recorded(id, {
        kind: 'incoming_payment',
        amountCents: -amountCents,
        partner: 's-1',
        partnerName: 'Kabel Nord GmbH',
        numbers: [`RG-100${id.slice(-1)}`],
        ...change,
      })
    const found = (purpose: string, name: string | null, ...parts: readonly RecordedOnBank[]) =>
      bankProposals(came(-10_000, purpose, name), {
        ...nothing,
        recorded: parts,
        cash: [{ id: 'k-1', number: 1, on: day('2026-11-20'), amountCents: -10_000 }],
      }).map((each) => [
        each.kind === 'recorded' ? each.recorded.ids.join('+') : each.kind,
        each.exact,
        each.kind === 'recorded' ? each.reason : '',
      ])
    const [one, two] = [part('p-1', 6_000), part('p-2', 4_000)]
    const cash = ['account', true, '']
    const fits = 'Schon gebucht in 2 Buchungen, Betrag und Tag passen'
    const partly = `${fits}, aber die Bank nennt nicht alle davon, bitte prüfen`
    const onAccount = { numbers: [] }

    it('is found for certain where the bank names each of them, and nothing else is', () => {
      expect(found('RG-1001, RG-1002', null, one, two)).toEqual([['p-1+p-2', true, fits], cash])
      expect(
        found('RG-1001, RG-1003', null, one, two, part('p-3', 4_000)).map((each) => each[0]),
      ).toEqual(['p-1+p-3', 'account'])
    })

    it('says what each of them is, and the same once', () => {
      for (const [labels, label] of [
        [
          ['RG-1001, Kabel Nord GmbH', 'RG-1002, Kabel Nord GmbH'],
          'RG-1001, Kabel Nord GmbH; RG-1002, Kabel Nord GmbH',
        ],
        [['Familie Berg', 'Familie Berg'], 'Familie Berg'],
      ] as const) {
        expect(
          bankProposals(came(-10_000, 'RG-1001, RG-1002'), {
            ...nothing,
            recorded: [
              part('p-1', 6_000, { label: labels[0] }),
              part('p-2', 4_000, { label: labels[1] }),
            ],
          }),
        ).toMatchObject([{ recorded: { label } }])
      }
    })

    it('stands first, and asks for a look, where the bank does not name each of them', () => {
      for (const [purpose, ...parts] of [
        ['Sammelüberweisung', one, two],
        // One that is booked and one that is open still: another booking with
        // the amount of that is not what the bank paid.
        ['RG-1001 und RG-1009', one, two],
        ['RG-1001', one, part('p-2', 4_000, onAccount)],
        // An invoice of the same partner that was booked with less.
        [
          'RG-1003',
          part('p-1', 6_000, onAccount),
          part('p-2', 4_000, onAccount),
          part('p-3', 5_000),
        ],
      ] as const) {
        expect(found(purpose, 'Kabel Nord', ...parts)).toEqual([['p-1+p-2', false, partly], cash])
      }

      expect(found('Sammelüberweisung', null, one, two)).toEqual([
        cash,
        ['p-1+p-2', false, 'Schon gebucht in 2 Buchungen, nur Betrag und Tag passen, bitte prüfen'],
      ])
    })

    it('is found beside whatever else is booked with the same partner', () => {
      const other = day('2026-11-19')

      for (const [pair, beside] of [
        [[one, two], part('p-3', 14_280)],
        [[one, two], part('p-3', 1_000)],
        // A credit note paid by itself.
        [[one, two], part('p-3', -2_000)],
        [[one, part('p-2', 4_000, { on: other })], part('p-3', 14_280)],
        [[one, part('p-2', 4_000, { on: other })], part('p-3', 1_000)],
        [
          [one, part('p-2', 4_000, { on: other })],
          part('p-3', 1_000, { on: day('2026-12-04'), from: day('2026-11-18') }),
        ],
      ] as const) {
        expect(found('Rechnungen', 'Kabel Nord', ...pair, beside)[0]?.[0]).toBe('p-1+p-2')
      }

      // Of somebody the bank does not name, all of them come to it or none do.
      expect(
        found('Rechnungen', null, one, two, part('p-3', 1_000)).map((each) => each[0]),
      ).toEqual(['account'])
      expect(
        found('Rechnungen', null, one, part('p-2', 4_000, { on: other })).map((each) => each[0]),
      ).toEqual(['account', 'p-1+p-2'])
      // By the number of an invoice that is settled the bank does.
      expect(
        bankProposals(came(-10_000, 'RG-9001'), {
          ...nothing,
          recorded: [one, two, part('p-3', 1_000)],
          everyNumber: [{ number: 'RG-9001', own: false, partner: 's-1' }],
        }),
      ).toMatchObject([{ recorded: { ids: ['p-1', 'p-2'] }, exact: false }])
      // Also where a customer has that number with a word before it.
      expect(
        bankProposals(came(-10_000, 'RE 2026-0042'), {
          ...nothing,
          recorded: [one, two, part('p-3', 1_000)],
          everyNumber: [
            { number: 'RE-2026-0042', own: true, partner: 'c-1' },
            { number: '2026-0042', own: false, partner: 's-1' },
          ],
        }),
      ).toMatchObject([{ recorded: { ids: ['p-1', 'p-2'] }, exact: false }])

      // Less a credit note that was taken off.
      expect(
        found(
          '',
          'Kabel Nord',
          part('p-1', 8_000),
          part('p-2', 4_000),
          part('p-3', -2_000),
        )[0]?.[0],
      ).toBe('p-1+p-2+p-3')

      // Recorded anew by a cancellation, days after the money moved.
      const anew = { on: day('2026-12-04'), from: day('2026-11-18') }

      expect(
        found('RG-1001, RG-1002', null, part('p-1', 6_000, anew), part('p-2', 4_000))[0]?.slice(1),
      ).toEqual([true, 'Schon gebucht in 2 Buchungen, Betrag passt, durch ein Storno neu erfasst'])
    })

    it('is found by the numbers of a supplier also where a customer has them with a word before', () => {
      const supplied = [
        part('p-1', 6_000, { numbers: ['2026-0042'] }),
        part('p-2', 4_000, { numbers: ['2026-0043'] }),
        part('p-3', 1_000, { numbers: ['2026-0099'] }),
      ]
      const customer = recorded('c-1', {
        amountCents: 7_000,
        numbers: ['RE-2026-0042', 'RE-2026-0043'],
      })

      for (const all of [supplied, [...supplied, customer]]) {
        expect(
          found('RE 2026-0042, RE 2026-0043', null, ...all).map(([id, exact]) => [id, exact]),
        ).toContainEqual(['p-1+p-2', true])
      }

      // Among what fits the money it is the longer one the bank means.
      expect(
        bankProposals(came(-10_000, 'RE-2026-0042'), {
          ...nothing,
          recorded: [
            recorded('r-1', { kind: 'refund', amountCents: -10_000, numbers: ['RE-2026-0042'] }),
            ...supplied,
          ],
        }).at(0),
      ).toMatchObject({ recorded: { ids: ['r-1'] } })
    })

    it('is not found where it is not that', () => {
      for (const other of [
        part('p-2', 4_001),
        part('p-2', 4_000, { partner: 's-2' }),
        part('p-2', -4_000),
        part('p-2', 4_000, { on: day('2026-11-02') }),
        part('p-2', 4_000, { kind: 'refund' }),
      ]) {
        expect(found('RG-1001, RG-1002', 'Kabel Nord', one, other)).toEqual([cash])
      }

      // Nor with more than it takes: the two others come to nothing.
      expect(
        found('', 'Kabel Nord', one, two, part('p-3', 700), part('p-4', -700)).map(([id]) => id),
      ).toEqual(['p-1+p-2', 'account'])
    })

    it('shows of several ways the nearest to the day first, and not all there are', () => {
      const pair = (first: string, last: string, on: string) => [
        part(first, 6_000, { on: day(on) }),
        part(last, 4_000, { on: day(on) }),
      ]
      const ways = found(
        'Rechnungen',
        'Kabel Nord',
        ...pair('p-1', 'p-2', '2026-11-16'),
        ...pair('p-3', 'p-4', '2026-11-20'),
      )

      // Before the day goes what the bank names, however many others there are.
      expect(
        found(
          'RG-1001',
          'Kabel Nord',
          ...pair('p-1', 'p-2', '2026-11-16'),
          ...['p-3', 'p-4', 'p-5', 'p-6'].map((id) =>
            part(id, 5_000, { ...onAccount, on: day('2026-11-20') }),
          ),
        )[0],
      ).toEqual(['p-1+p-2', false, partly])
      expect(ways.map(([id]) => id).at(0)).toBe('p-3+p-4')
      expect(ways.map(([id]) => id)).toContain('p-1+p-2')

      // Of more than are tried in every way the one the bank names, and the nearest.
      const nearer = [6_000, 4_000, ...Array.from({ length: 10 }, (_, index) => 101 + index)].map(
        (amountCents, index) =>
          part(`q-${String(index)}`, amountCents, { ...onAccount, on: day('2026-11-20') }),
      )
      const farther = [part('p-1', 6_000), part('p-2', 101), part('p-3', 102)]

      expect(found('RG-1001', 'Kabel Nord', ...farther, ...nearer).map(([id]) => id)).toEqual([
        'p-1+q-1',
        'q-0+q-1',
        'account',
      ])
      expect(found('Rechnungen', 'Kabel Nord', ...farther, ...nearer).map(([id]) => id)).toEqual([
        'q-0+q-1',
        'account',
      ])

      // The one the bank names also where the others alone are more ways than are looked at.
      expect(
        found(
          'RG-1001',
          'Kabel Nord',
          part('p-1', 9_000),
          ...Array.from({ length: 11 }, (_, index) =>
            part(`q-${String(index)}`, index === 10 ? 1_000 : 2_000, {
              ...onAccount,
              on: day('2026-11-20'),
            }),
          ),
        )[0],
      ).toEqual(['p-1+q-10', false, partly])

      // Without an invoice they may be for the open one the bank names, and that is not sure then.
      const others = ['p-3', 'p-4', 'p-5', 'p-6'].map((id) =>
        part(id, 5_000, { on: day('2026-11-20') }),
      )
      const account = ['p-1', 'p-2'].map((id, index) =>
        part(id, [6_000, 4_000][index] ?? 0, { ...onAccount, on: day('2026-11-17') }),
      )

      expect(
        bankProposals(came(-10_000, 'RG-9001', 'Kabel Nord'), {
          ...nothing,
          recorded: [...others, ...account],
          payables: [payable('RG-9001', 10_000)],
        }).map((each) => [
          each.kind === 'recorded' ? each.recorded.ids.join('+') : each.kind,
          each.exact,
        ])[0],
      ).toEqual(['p-1+p-2', false])
      // And where it names none, the nearest to the day stand before them.
      expect(found('Rechnungen', 'Kabel Nord', ...others, ...account)[0]?.[0]).toBe('p-3+p-4')

      // How near several are, the one farthest from the day says, whichever of them the bank names.
      expect(
        found(
          'RG-1001, RG-1002',
          'Kabel Nord',
          part('p-1', 6_000, { on: day('2026-11-16') }),
          part('p-3', 4_000, { on: day('2026-11-20') }),
          part('p-2', 7_000, { on: day('2026-11-18') }),
          part('p-4', 3_000, { on: day('2026-11-19') }),
        ).map(([id]) => id),
      ).toEqual(['p-2+p-4', 'p-1+p-3', 'account'])

      // As many as nobody could try all of.
      const many = Array.from({ length: 40 }, (_, index) =>
        part(`p-${String(index)}`, 1_000, { on: day(index < 11 ? '2026-11-19' : '2026-11-18') }),
      )

      expect(found('Rechnungen', 'Kabel Nord', ...many)).toHaveLength(6)
      // All of one day also where they are more than are tried in every way.
      expect(
        found(
          'Rechnungen',
          'Kabel Nord',
          ...Array.from({ length: 20 }, (_, index) => part(`p-${String(index)}`, 500)),
          part('p-x', 700, { on: day('2026-11-20') }),
        )[0]?.[2],
      ).toContain('in 20 Buchungen')
    })

    it('makes nothing else sure beside one the bank names, of whatever day', () => {
      const named = part('p-0', 10_000, { on: day('2026-11-18'), numbers: ['RG-1001'] })

      for (const others of [
        [part('p-1', 10_000, onAccount)],
        [part('p-1', 6_000, onAccount), part('p-2', 4_000, onAccount)],
        [part('p-1', 10_000, { ...onAccount, partner: null, partnerName: null })],
      ]) {
        expect(
          found('RG-1001', 'Kabel Nord', named, ...others)
            .map(([id, exact]) => [id, exact])
            .filter(([id]) => id !== 'account'),
        ).toEqual([
          ['p-0', true],
          [others.map(({ id }) => id).join('+'), false],
        ])
      }
    })

    it('may be what one booking of the whole amount is as well, unless that is of the day', () => {
      const whole = (on: string) =>
        found('Rechnungen', 'Kabel Nord', one, two, part('p-4', 10_000, { on: day(on) }))

      expect(whole('2026-11-19')).toEqual([
        ['p-4', false, 'Schon gebucht, Betrag und Tag passen, aber bei mehreren, bitte prüfen'],
        ['p-1+p-2', false, partly],
        cash,
      ])
      expect(whole('2026-11-20').map((each) => each[1])).toEqual([true, false, true])
    })
  })

  it('stands before another one that is named where only its own number is of several', () => {
    const lang = { partner: 'c-2', partnerName: 'Lang GmbH' }
    const order = (...more: readonly OpenReceivable[]) =>
      bankProposals(came(10_000, 'RE-2026-0001, RE-2026-0002', 'Lang GmbH'), {
        ...nothing,
        receivables: [receivable('RE-2026-0002', 10_000), ...more],
        recorded: [
          recorded('p-1', { numbers: ['RE-2026-0001'] }),
          recorded('p-2', { ...lang, numbers: ['RE-2026-0001'], on: day('2026-09-01') }),
        ],
      }).map((each) => [each.kind, each.exact])

    // The name of the bank is that of who had the number before.
    expect(order()).toEqual([
      ['recorded', false],
      ['receivables', true],
    ])
    // Open under that very number as well: the one named with its amount goes first.
    expect(
      order(receivable('RE-2026-0001', 10_000, { customerId: 'c-3', customerName: 'Weber' })),
    ).toEqual([
      ['receivables', true],
      ['receivables', false],
      ['recorded', false],
    ])
  })

  it('stands before all that books its money anew, whoever the bank names and however', () => {
    let state = 20_261_223
    // The same cases in every run.
    const random = () => {
      state = (state + 0x6d2b79f5) | 0

      let mixed = Math.imul(state ^ (state >>> 15), 1 | state)

      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed

      return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
    }
    const oneOf = <T>(some: readonly T[]) => some[Math.floor(random() * some.length)] as T
    const upTo = <T>(most: number, make: (index: number) => T) =>
      Array.from({ length: Math.floor(random() * (most + 1)) }, (_, index) => make(index))
    const customers = [
      { id: 'c-1', name: 'Thomas Berg' },
      { id: 'c-2', name: 'Lang GmbH' },
    ]
    const suppliers = [
      { id: 's-1', name: 'Kabel Nord GmbH' },
      { id: 's-2', name: 'Solar Weber KG' },
    ]
    const wrong: unknown[] = []
    let booked = 0
    let inParts = 0

    for (let round = 0; round < 20_000; round += 1) {
      const sign = oneOf([1, -1])
      const cents = () => oneOf([10_000, 10_000, 20_000])
      const near = () => day(oneOf(['2026-11-16', '2026-11-20', '2026-11-23']))
      // Each number once: whose it is, is no question here.
      const own = ['0041', '0042', '0042-B', '0043', '0044', '0045', '0046', '0047'].map(
        (end) => `RE-2026-${end}`,
      )
      const theirs = [
        'RG-88121',
        'RG-88121A',
        'RG-88122',
        'GS-77',
        'GS-778',
        'RG-88125',
        'RG-7001',
        'RG-9001',
      ]
      const next = (from: string[]) =>
        from.splice(Math.floor(random() * from.length), 1)[0] as string
      const receivables = upTo(2, () => {
        const { id, name } = oneOf(customers)

        return receivable(next(own), cents(), { customerId: id, customerName: name })
      })
      const payables = upTo(2, () => {
        const { id, name } = oneOf(suppliers)

        return payable(next(theirs), cents(), {
          supplierId: id,
          supplierName: name,
          creditNote: random() < 0.3,
        })
      })
      const recordedAlready = upTo(4, (index) => {
        const ofSupplier = random() < 0.4
        const { id, name } = oneOf(ofSupplier ? suppliers : customers)

        return recorded(`p-${String(index)}`, {
          kind: ofSupplier ? 'incoming_payment' : sign > 0 ? 'payment' : 'refund',
          on: near(),
          // Of a supplier also what goes the other way, a credit note paid by itself.
          amountCents: sign * oneOf([cents(), cents(), 4_000, 6_000, ofSupplier ? -4_000 : 4_000]),
          partner: id,
          partnerName: name,
          numbers: ofSupplier ? [next(theirs)] : sign > 0 && random() < 0.5 ? [next(own)] : [],
        })
      })
      const settled = [
        ...upTo(2, () => ({ number: next(own), own: true, partner: oneOf(customers).id })),
        ...upTo(2, () => ({ number: next(theirs), own: false, partner: oneOf(suppliers).id })),
      ]
      const numbers = [
        ...settled,
        ...receivables.map((each) => ({ number: each.number, partner: each.customerId })),
        ...payables.map((each) => ({ number: each.number, partner: each.supplierId })),
        ...recordedAlready.flatMap(({ numbers: paid, partner }) =>
          paid.map((number) => ({ number, partner })),
        ),
      ]
      const said = numbers.length === 0 ? [] : upTo(2, () => oneOf(numbers))
      const name = oneOf([null, 'Volksbank', ...customers, ...suppliers])
      const transaction = came(
        sign * cents(),
        `${oneOf(['', 'Abschlag ', 'Sammelbuchung: '])}${said.map(({ number }) => number).join(', ')}`,
        typeof name === 'object' ? (name?.name ?? null) : name,
      )
      const [first] = bankProposals(transaction, {
        receivables,
        payables,
        recorded: recordedAlready,
        everyNumber: settled,
        cash: upTo(1, () => ({
          id: 'k-1',
          number: 1,
          on: near(),
          amountCents: sign * cents(),
        })),
        rules: upTo(1, () => ({
          contains: 'Abschlag',
          id: 'r-1',
          direction: sign > 0 ? ('in' as const) : ('out' as const),
          account: '4970',
          text: 'Abschlag',
        })),
        transitAccount: '1360',
      })
      const isNamed = (partner: string | null) =>
        (typeof name === 'object' && name?.id === partner) ||
        said.some((each) => each.partner === partner)
      // One by one, or some together where they are of one partner.
      const ways = recordedAlready
        .reduce<readonly (readonly RecordedOnBank[])[]>(
          (before, each) => [
            ...before,
            ...before
              .filter((way) => way[0]?.partner === each.partner)
              .map((way) => [...way, each]),
            [each],
          ],
          [],
        )
        .filter(
          (way) => way.reduce((sum, each) => sum + each.amountCents, 0) === transaction.amountCents,
        )
      const here = ways
        // None with more than it takes, where the others come to nothing.
        .filter(
          (way) =>
            !ways.some((other) => other !== way && other.every((each) => way.includes(each))),
        )
        .map((way) => ({
          of: way.length,
          partner: way[0]?.partner ?? null,
          numbers: way.flatMap((each) => each.numbers),
        }))
        .filter((each) => isNamed(each.partner))

      booked += here.length
      inParts += here.filter((each) => each.of > 1).length

      const isSaid = (number: string) => said.some((each) => each.number === number)

      if (first?.kind === 'recorded' && first.exact && first.recorded.ids.length > 1) {
        const those = recordedAlready.filter(({ id }) => first.recorded.ids.includes(id))

        // Several are it for certain only where the bank names each.
        if (!those.every((each) => each.numbers.some(isSaid))) {
          wrong.push({ transaction, first, those })
        }
      }

      if (here.length > 0 && first === undefined) {
        wrong.push({ transaction, first, here })
      }

      if (here.length === 0 || first === undefined || first.kind === 'recorded' || !first.exact) {
        continue
      }

      const paid =
        first.kind === 'receivables'
          ? first.shares.map((each) => each.number)
          : first.kind === 'payables'
            ? first.payments.map((each) => each.number)
            : []
      const whose = numbers.find((each) => each.number === paid[0])?.partner
      // An open invoice the bank names, with its amount, goes before money for
      // another invoice and before that of somebody else.
      const mayGoFirst = (each: (typeof here)[number]) =>
        paid.length > 0 &&
        paid.every(isSaid) &&
        !each.numbers.some(isSaid) &&
        (each.numbers.length > 0 || each.partner !== whose)

      if (!here.every(mayGoFirst)) {
        wrong.push({ transaction, first, here })
      }
    }

    expect(wrong).toEqual([])
    expect(booked).toBeGreaterThan(2_000)
    expect(inParts).toBeGreaterThan(400)
    // A second on a machine at rest, and several where others work beside it.
  }, 60_000)

  it('leaves open which line of the cash book it is, unless the day tells', () => {
    const told = (...days: readonly string[]) =>
      bankProposals(came(10_000, 'SB-Einzahlung'), {
        ...nothing,
        cash: days.map((on, index) => ({
          id: `k-${String(index + 1)}`,
          number: index + 1,
          on: day(on),
          amountCents: 10_000,
        })),
      }).map((each) => [each.exact, each.reason])
    const line = (number: number) => `Kassenbuch Nr. ${String(number)}, Betrag und Tag passen`
    const several = ', aber bei mehreren, bitte prüfen'

    expect(told('2026-11-17')).toEqual([[true, line(1)]])
    expect(told('2026-11-17', '2026-11-18')).toEqual([
      [false, `${line(2)}${several}`],
      [false, `${line(1)}${several}`],
    ])
    expect(told('2026-11-17', '2026-11-20')).toEqual([
      [true, line(2)],
      [false, `${line(1)}${several}`],
    ])
  })

  it('stands behind the invoice of somebody else the bank names', () => {
    const order = (change: Partial<RecordedOnBank>, purpose: string, name: string | null = null) =>
      bankProposals(came(10_000, purpose, name), {
        ...nothing,
        recorded: [recorded('p-1', change)],
        receivables: [
          receivable('RE-2026-0002', 10_000, {
            customerId: 'c-lang',
            customerName: 'Familie Lang',
          }),
        ],
        cash: [{ id: 'k-1', number: 1, on: day('2026-11-20'), amountCents: 10_000 }],
      }).map((each) => [each.kind, each.exact])
    const last = [
      ['receivables', true],
      ['account', true],
      ['recorded', false],
    ]

    expect(order({}, 'Rechnung RE-2026-0002', 'Sabine Lang')).toEqual(last)
    expect(order({}, 'Danke', 'Sabine Lang')).toEqual(last)
    // A booking by hand comes before cash, so that it is not booked again.
    expect(
      order({ kind: 'entry', partner: null, partnerName: null }, 'Rechnung RE-2026-0002'),
    ).toEqual([
      ['receivables', true],
      ['recorded', true],
      ['account', true],
    ])
    // The amount alone speaks for the invoice, and the day as well for the payment.
    expect(order({}, 'Danke', 'Otto Krause')).toEqual([
      ['account', true],
      ['recorded', false],
      ['receivables', false],
    ])
  })

  it('stands behind another invoice of the same customer the bank names', () => {
    const order = (numbers: readonly string[], openCents = 10_000) =>
      bankProposals(came(10_000, 'RE-2026-0043', 'Thomas Berg'), {
        ...nothing,
        recorded: [recorded('p-1', { numbers })],
        receivables: [receivable('RE-2026-0043', openCents)],
      }).map((each) => [each.kind, each.exact, each.reason])
    const named = 'Rechnung RE-2026-0043 im Verwendungszweck, '

    expect(order(['RE-2026-0042'])).toEqual([
      ['receivables', true, `${named}der Betrag stimmt`],
      ['recorded', false, 'Schon gebucht für eine andere Rechnung, bitte prüfen'],
    ])
    // Its number stands inside that of the one the bank names.
    expect(
      bankProposals(came(10_000, 'RE-7001-B'), {
        ...nothing,
        recorded: [recorded('p-1', { numbers: ['RE-7001'] })],
        receivables: [receivable('RE-7001-B', 10_000)],
      }).map((each) => [each.kind, each.exact]),
    ).toEqual([
      ['receivables', true],
      ['recorded', false],
    ])
    // Also where that one is open with another amount, which the payment is not for then.
    expect(
      bankProposals(came(10_000, 'RE-7001-B'), {
        ...nothing,
        recorded: [recorded('p-1', { numbers: ['RE-7001'], partner: 'c-2', partnerName: 'Weber' })],
        receivables: [receivable('RE-7001-B', 25_000)],
      }).map((each) => [each.kind, each.exact]),
    ).toEqual([
      ['receivables', false],
      ['recorded', false],
    ])
    // Paid in part before the statement came: the bank names just that one.
    expect(order(['RE-2026-0043'])[0]).toEqual([
      'recorded',
      true,
      'Schon gebucht, Betrag und Tag passen',
    ])
    // Whatever is open of the one it names, or was paid of it.
    const another = ['recorded', false, 'Schon gebucht für eine andere Rechnung, bitte prüfen']

    expect(order(['RE-2026-0042'], 12_000)).toEqual([
      ['receivables', false, `${named}es ist weniger als offen`],
      another,
    ])
    expect(
      bankProposals(came(10_000, 'RE-2026-0043', 'Thomas Berg'), {
        ...nothing,
        recorded: [
          recorded('p-1', { numbers: ['RE-2026-0042'] }),
          recorded('p-2', { numbers: ['RE-2026-0043'], amountCents: 7_000, on: day('2026-09-01') }),
        ],
      }).map((each) => [each.kind, each.exact, each.reason]),
    ).toEqual([another])
    // Named, and another amount: a payment on their account is the likelier one.
    expect(order([], 12_000)[0]?.slice(0, 2)).toEqual(['recorded', true])
  })

  it('asks for a look where one paid the same twice, unless the day or the number tells', () => {
    const berg = (purpose: string, ...recorded: readonly RecordedOnBank[]) =>
      bankProposals(came(10_000, purpose, 'Thomas Berg'), { ...nothing, recorded }).map((each) => [
        each.kind === 'recorded' ? each.recorded.ids.join('+') : each.kind,
        each.exact,
        each.reason,
      ])
    const fits = 'Schon gebucht, Betrag und Tag passen'
    const sure = (id: string) => [id, true, fits]
    const several = (id: string) => [id, false, `${fits}, aber bei mehreren, bitte prüfen`]
    const on = (id: string, date: string, change: Partial<RecordedOnBank> = {}) =>
      recorded(id, { on: day(date), ...change })
    const numbers = ['RE-2026-0042']

    expect(berg('Danke', on('p-1', '2026-11-17'), on('p-2', '2026-11-18'))).toEqual([
      several('p-1'),
      several('p-2'),
    ])
    expect(berg('Danke', on('p-1', '2026-11-17'), on('p-2', '2026-11-20'))).toEqual([
      sure('p-2'),
      several('p-1'),
    ])
    expect(berg('Danke', on('p-1', '2026-11-20'), on('p-2', '2026-11-20'))).toEqual([
      several('p-1'),
      several('p-2'),
    ])
    // Its number tells, whatever else they paid, and not where it was paid in two halves.
    expect(
      berg('RE-2026-0042', on('p-1', '2026-11-18'), on('p-2', '2026-11-17', { numbers })),
    ).toEqual([sure('p-2'), several('p-1')])
    expect(
      berg(
        'RE-2026-0042',
        on('p-1', '2026-11-17', { numbers }),
        on('p-2', '2026-11-18', { numbers }),
      ),
    ).toEqual([several('p-1'), several('p-2')])
    // What somebody else paid says nothing about whose name the bank has.
    expect(
      berg(
        'Danke',
        on('p-1', '2026-11-17'),
        on('p-2', '2026-11-18', { partner: 'c-2', partnerName: 'Lang GmbH' }),
      ),
    ).toEqual([
      sure('p-1'),
      ['p-2', false, 'Schon gebucht, nur Betrag und Tag passen, bitte prüfen'],
    ])
    // Of two customers the bank names both, and the money is from one of them.
    expect(
      berg(
        'RE-2026-0042, RE-2026-0060',
        on('p-1', '2026-11-17', { numbers }),
        on('p-2', '2026-11-18', { numbers: ['RE-2026-0060'], partner: 'c-2', partnerName: 'Lang' }),
      ),
    ).toEqual([several('p-1'), several('p-2')])
    // Two bookings by hand of one amount as well.
    const byHand = { kind: 'entry', partner: null, partnerName: null } as const

    expect(berg('Miete', on('e-1', '2026-11-17', byHand), on('e-2', '2026-11-18', byHand))).toEqual(
      [several('e-1'), several('e-2')],
    )
    expect(berg('Miete', on('e-1', '2026-11-17', byHand), on('e-2', '2026-11-20', byHand))).toEqual(
      [several('e-1'), sure('e-2')],
    )
  })

  it('asks for a look where the name the bank gives fits several, and nothing else tells', () => {
    const told = (known: Partial<Parameters<typeof bankProposals>[1]>, purpose = 'Danke') =>
      bankProposals(came(10_000, purpose, 'Thomas Berg'), { ...nothing, ...known }).map((each) => [
        each.kind,
        each.exact,
        each.reason,
      ])
    const reason = 'Schon gebucht, aber der Name passt zu mehreren, bitte prüfen'
    const son = { customerId: 'c-son', customerName: 'Thomas Berg' }

    // Paid by the one, open with the other.
    expect(
      told({ recorded: [recorded('p-1')], receivables: [receivable('RE-2026-0060', 10_000, son)] }),
    ).toEqual([
      ['recorded', false, reason],
      ['receivables', false, 'Name passt, der Betrag stimmt, beides bei mehreren, bitte prüfen'],
    ])
    // Paid by both.
    expect(
      told({
        recorded: [recorded('p-1'), recorded('p-2', { partner: 'c-son', partnerName: 'T. Berg' })],
      }),
    ).toEqual([
      ['recorded', false, reason],
      ['recorded', false, reason],
    ])
    // Two invoices of the one who paid leave open which, and not who.
    expect(
      told({
        recorded: [recorded('p-1')],
        receivables: [receivable('RE-2026-0060', 10_000), receivable('RE-2026-0061', 10_000)],
      })[0],
    ).toEqual(['recorded', true, 'Schon gebucht, Betrag und Tag passen'])
    // The number tells whose it is.
    expect(
      told(
        {
          recorded: [recorded('p-1', { partner: 'c-son', partnerName: null })],
          receivables: [receivable('RE-2026-0060', 10_000, son)],
        },
        'RE-2026-0060',
      )[0],
    ).toEqual(['recorded', true, 'Schon gebucht, Betrag und Tag passen'])
  })

  it('is not for certain by its name where the bank names an invoice of somebody else', () => {
    const elsewhere = [
      'recorded',
      false,
      'Schon gebucht, aber die Bank nennt eine Rechnung von jemand anderem, bitte prüfen',
    ]
    const told = (known: Partial<Parameters<typeof bankProposals>[1]>) =>
      bankProposals(came(10_000, 'RE-2026-0060', 'Thomas Berg'), {
        ...nothing,
        ...known,
        recorded: [recorded('p-1'), ...(known.recorded ?? [])],
      }).map((each) => [each.kind, each.exact, each.reason])

    // Paid on their account by one Thomas Berg, and here is the other one, or a company of theirs.
    for (const customerName of ['Thomas Berg', 'Nordblick GmbH']) {
      const other = (openCents: number) =>
        receivable('RE-2026-0060', openCents, { customerId: 'c-2', customerName })

      expect(told({ receivables: [other(10_000)] }), customerName).toEqual([
        ['receivables', true, 'Rechnung RE-2026-0060 im Verwendungszweck, der Betrag stimmt'],
        elsewhere,
      ])
      expect(told({ receivables: [other(12_000)] }), customerName).toContainEqual(elsewhere)
      // Paid already as well.
      expect(
        told({
          recorded: [
            recorded('p-2', {
              partner: 'c-2',
              partnerName: customerName,
              numbers: ['RE-2026-0060'],
            }),
          ],
        }),
        customerName,
      ).toEqual([['recorded', true, 'Schon gebucht, Betrag und Tag passen'], elsewhere])
      // Long ago, and another amount.
      expect(
        told({
          recorded: [
            recorded('p-2', {
              partner: 'c-2',
              partnerName: customerName,
              numbers: ['RE-2026-0060'],
              amountCents: 7_000,
              on: day('2026-09-01'),
            }),
          ],
        }),
        customerName,
      ).toEqual([elsewhere])
    }

    // Less is open of the invoice of a supplier than was transferred, which no proposal pays.
    expect(
      bankProposals(came(-10_000, 'RG-1234', 'Elektro-Großhandel Müller'), {
        ...nothing,
        recorded: [
          recorded('p-1', {
            kind: 'incoming_payment',
            amountCents: -10_000,
            partner: 's-1',
            partnerName: 'Elektro-Großhandel Müller GmbH & Co. KG',
          }),
        ],
        payables: [payable('RG-1234', 4_000, { supplierId: 's-2', supplierName: 'Kabel Nord' })],
      }).map((each) => [each.kind, each.exact, each.reason]),
    ).toEqual([elsewhere])

    // Not the number the bank names, but a longer one, with the first letter of the name, or a shorter.
    const sure = (transaction: BankTransaction, ...recorded: readonly RecordedOnBank[]) =>
      bankProposals(transaction, { ...nothing, recorded }).flatMap((each) =>
        each.kind === 'recorded' && each.exact ? [each.recorded.ids.join('+')] : [],
      )

    for (const number of ['RE-2026-0060-B', 'RE-2026-006']) {
      expect(
        sure(
          came(10_000, 'RE-2026-0060', 'Berg Haustechnik'),
          recorded('p-1'),
          recorded('p-2', {
            partner: 'c-2',
            partnerName: 'Nordblick GmbH',
            numbers: [number],
            amountCents: 7_000,
          }),
        ),
        number,
      ).toEqual(['p-1'])
    }

    expect(
      sure(
        came(-10_000, 'RG-88123', 'Berg Haustechnik'),
        recorded('p-2', {
          kind: 'incoming_payment',
          amountCents: -10_000,
          partner: 's-2',
          partnerName: 'Kabel Nord',
          numbers: ['RG-88123-B'],
        }),
      ),
    ).toEqual([])

    // One of their own leaves it as it was.
    expect(told({ receivables: [receivable('RE-2026-0060', 12_000)] })[0]).toEqual([
      'recorded',
      true,
      'Schon gebucht, Betrag und Tag passen',
    ])
  })

  it('has the numbers of customers and of suppliers behind a hyphen each for itself', () => {
    const refund = recorded('p-1', { amountCents: -10_000, numbers: ['RE-2026-0042'] })
    const paid = recorded('p-2', {
      kind: 'incoming_payment',
      amountCents: -10_000,
      partner: 's-1',
      partnerName: 'Elektro-Großhandel Müller GmbH & Co. KG',
      numbers: ['10043'],
    })
    const sure = (...recorded: readonly RecordedOnBank[]) =>
      bankProposals(came(-10_000, 'RE-2026-0042-10043'), { ...nothing, recorded })
        .filter((each) => each.exact)
        .map((each) => (each.kind === 'recorded' ? each.recorded.ids.join('+') : each.kind))

    expect(sure(refund)).toEqual([])
    expect(sure(refund, paid)).not.toContain('p-1')
    // Of the same side it is another one: the bank names both, and only one can be meant.
    expect(
      bankProposals(came(-10_000, 'RE-2026-0042-10043'), {
        ...nothing,
        recorded: [refund, { ...refund, id: 'p-3', numbers: ['10043'] }],
      }).map((each) => each.reason),
    ).toEqual([
      'Schon gebucht, Betrag und Tag passen, aber bei mehreren, bitte prüfen',
      'Schon gebucht, Betrag und Tag passen, aber bei mehreren, bitte prüfen',
    ])
  })

  it('is not for certain by an invoice whose number a supplier has as well', () => {
    const told = (payables: readonly OpenPayable[]) =>
      bankProposals(came(10_000, 'Zu 2026-0042'), {
        ...nothing,
        recorded: [recorded('p-1')],
        receivables: [receivable('2026-0042', 10_000)],
        payables,
      }).map((each) => [each.kind, each.exact])

    expect(told([])).toEqual([
      ['recorded', true],
      ['receivables', true],
    ])
    expect(told([payable('2026-0042', 10_000, { creditNote: true })])).toEqual([
      ['receivables', false],
      ['payables', false],
      ['recorded', false],
    ])
  })

  it('is for another invoice also where the one the bank names is of several suppliers', () => {
    const paid = recorded('i-1', {
      kind: 'incoming_payment',
      amountCents: -10_000,
      partner: 's-nord',
      partnerName: 'Großhandel Nord',
      numbers: ['RG-7001'],
    })

    expect(
      bankProposals(came(-10_000, 'RG-7001-B'), {
        ...nothing,
        recorded: [paid],
        payables: [
          payable('RG-7001-B', 10_000, { supplierId: 's-nord' }),
          payable('RG-7001-B', 10_000, { supplierId: 's-sued', supplierName: 'Großhandel Süd' }),
        ],
      }).find((each) => each.kind === 'recorded'),
    ).toMatchObject({
      reason: 'Schon gebucht für eine andere Rechnung, bitte prüfen',
      exact: false,
    })
  })

  it('is the payment to a supplier the bank names, not that to another', () => {
    const paid = recorded('i-1', {
      kind: 'incoming_payment',
      amountCents: -10_000,
      label: 'RG-88123, Großhandel Nord',
      partner: 'Großhandel Nord',
      partnerName: 'Großhandel Nord',
      numbers: ['RG-88123'],
    })
    const kinds = (purpose: string) =>
      bankProposals(came(-10_000, purpose), {
        ...nothing,
        recorded: [paid],
        payables: [payable('ER-5005', 10_000)],
      }).map((each) => [each.kind, each.exact])

    expect(kinds('RG-88123')[0]).toEqual(['recorded', true])
    expect(kinds('ER-5005')).toEqual([
      ['payables', true],
      ['recorded', false],
    ])
  })

  it('is cash on its way, which the cash book left in transit', () => {
    const cash = [{ id: 'k-12', number: 12, on: day('2026-11-19'), amountCents: 50_000 }]

    expect(bankProposals(came(50_000, 'SB-Einzahlung'), { ...nothing, cash })).toEqual([
      {
        kind: 'account',
        account: '1360',
        text: 'Einzahlung aus der Kasse',
        cashEntryId: 'k-12',
        reason: 'Kassenbuch Nr. 12, Betrag und Tag passen',
        exact: true,
      },
    ])
    expect(bankProposals(came(-50_000, 'Automat'), { ...nothing, cash })).toEqual([])
  })

  it('names the line of the cash book a rule or a booking by hand settles, and only in transit', () => {
    const cash = [{ id: 'k-12', number: 12, on: day('2026-11-19'), amountCents: 50_000 }]
    const rule = (account: string) => ({
      id: 'r-1',
      contains: 'SB-Einzahlung',
      direction: 'in' as const,
      account,
      text: 'Bargeld',
    })
    const entry = (inTransit: boolean) =>
      recorded('e-1', {
        kind: 'entry',
        amountCents: 50_000,
        label: 'Bargeld zur Bank',
        partner: null,
        partnerName: null,
        inTransit,
      })
    const settles = (known: Partial<typeof nothing>) =>
      bankProposals(came(50_000, 'SB-Einzahlung'), { ...nothing, cash, ...known } as never).flatMap(
        (each) =>
          each.kind === 'account' && each.reason.startsWith('Regel')
            ? [[each.cashEntryId, each.reason, each.exact]]
            : each.kind === 'recorded'
              ? [[each.recorded.cashEntryId, each.reason, each.exact]]
              : [],
      )
    const twice = [...cash, { id: 'k-13', number: 13, on: day('2026-11-17'), amountCents: 50_000 }]

    expect(settles({ rules: [rule('1360')] as never })).toEqual([
      ['k-12', 'Regel „SB-Einzahlung“, Kassenbuch Nr. 12', true],
    ])
    expect(settles({ rules: [rule('1360')] as never, cash: twice as never })).toEqual([
      ['k-12', 'Regel „SB-Einzahlung“, Kassenbuch Nr. 12, aber bei mehreren, bitte prüfen', false],
    ])
    expect(settles({ rules: [rule('1590')] as never, cash: twice as never })).toEqual([
      [undefined, 'Regel „SB-Einzahlung“', true],
    ])
    expect(settles({ rules: [rule('1360')] as never, cash: [] })).toEqual([
      [undefined, 'Regel „SB-Einzahlung“', true],
    ])

    // On its own day, so that nothing but the lines of the cash book asks for a look.
    const known = { recorded: [{ ...entry(true), on: day('2026-11-20') }] as never }

    expect(settles(known)).toEqual([
      ['k-12', 'Schon gebucht, erledigt Kassenbuch Nr. 12, Betrag und Tag passen', true],
    ])
    expect(settles({ ...known, cash: twice as never })).toEqual([
      [
        'k-12',
        'Schon gebucht, erledigt Kassenbuch Nr. 12, Betrag und Tag passen, aber bei mehreren, bitte prüfen',
        false,
      ],
    ])
    expect(settles({ recorded: [entry(false)] as never })[0]?.[0]).toBeUndefined()
    expect(settles({ recorded: [entry(true)] as never, cash: [] })[0]?.[1]).not.toMatch(
      /Kassenbuch/,
    )
    // Beside another one that is in transit, only that one settles the line.
    expect(
      settles({ recorded: [entry(true), { ...entry(false), id: 'e-2' }] as never }).map(
        ([line]) => line,
      ),
    ).toEqual(['k-12', undefined])
  })

  it('is cash of the nearest day first, and none of another time', () => {
    const cash = [
      { id: 'k-1', number: 1, on: day('2026-11-16'), amountCents: 50_000 },
      { id: 'k-2', number: 2, on: day('2026-11-21'), amountCents: 50_000 },
      { id: 'k-3', number: 3, on: day('2026-11-10'), amountCents: 50_000 },
    ]

    expect(
      bankProposals(came(50_000, 'SB-Einzahlung'), { ...nothing, cash }).map((each) =>
        each.kind === 'account' ? each.cashEntryId : null,
      ),
    ).toEqual(['k-2', 'k-1'])
  })

  it('is cash only after an invoice the bank names, and before one that is a guess', () => {
    const cash = [{ id: 'k-2', number: 2, on: day('2026-11-19'), amountCents: 59_500 }]
    const kinds = (transaction: BankTransaction, known: Partial<typeof nothing>) =>
      bankProposals(transaction, { ...nothing, cash, ...known } as never).map((each) => each.kind)
    const receivables = [receivable('RE-2026-0001', 59_500)] as never

    // As a bank breaks its lines, within the number.
    expect(kinds(came(59_500, 'RE-2026- 0001'), { receivables })).toEqual([
      'receivables',
      'account',
    ])
    expect(kinds(came(59_500, 'Danke', 'Thomas Berg'), { receivables })).toEqual([
      'receivables',
      'account',
    ])
    expect(kinds(came(59_500, 'Danke'), { receivables })).toEqual(['account', 'receivables'])
    // Named, and another amount: that asks for a look, and goes behind.
    expect(
      kinds(came(59_500, 'RE-2026-0001'), {
        receivables: [receivable('RE-2026-0001', 60_000)] as never,
      }),
    ).toEqual(['account', 'receivables'])
    expect(
      kinds(came(59_500, 'GS-2026-1'), {
        payables: [payable('GS-2026-1', 59_500, { creditNote: true })] as never,
      }),
    ).toEqual(['payables', 'account'])
  })
})
