import { describe, expect, it } from 'vitest'

import type { IsoDate } from '@opengewerk/platform-domain'
import type { PaymentTermContent } from './document-content.js'
import {
  cashDiscountLastDay,
  cashDiscountOnDay,
  cashDiscountRefusal,
  creditDayProblem,
  paymentProblem,
  receivesPayments,
  sharesProblem,
  suggestedShares,
} from './payment.js'

const today = '2026-09-24' as IsoDate

describe('a payment as it is typed (#189)', () => {
  it('is whole cents over nothing on a day that has been', () => {
    expect(paymentProblem({ amountCents: 238_000, receivedOn: '2026-09-24' }, today)).toBeNull()
    expect(paymentProblem({ amountCents: 1, receivedOn: '2026-01-02' }, today)).toBeNull()
    expect(
      paymentProblem({ amountCents: 2_147_483_647, receivedOn: '2026-01-02' }, today),
    ).toBeNull()
    expect(paymentProblem({ amountCents: 2_147_483_648, receivedOn: '2026-01-02' }, today)).toBe(
      'Ein Betrag geht bis 21.474.836,47 €.',
    )
  })

  it('is refused for an amount of nothing, below it, or in fractions of a cent', () => {
    for (const amountCents of [0, -500, 12.5, '100', null]) {
      expect(paymentProblem({ amountCents, receivedOn: '2026-09-01' }, today)).toBe(
        'Der Betrag ist ein Betrag in Euro und Cent über null.',
      )
    }
  })

  it('is refused on a day that is none, or one still to come', () => {
    expect(paymentProblem({ amountCents: 100, receivedOn: '2026-02-30' }, today)).toBe(
      'Der Tag des Eingangs ist kein Datum.',
    )
    expect(paymentProblem({ amountCents: 100, receivedOn: '24.09.2026' }, today)).toBe(
      'Der Tag des Eingangs ist kein Datum.',
    )
    expect(paymentProblem({ amountCents: 100, receivedOn: '2026-09-25' }, today)).toBe(
      'Ein Eingang liegt nicht in der Zukunft.',
    )
  })
})

describe('what a payment is recorded on', () => {
  it('is an invoice that asks for money, and nothing that gives back', () => {
    expect(receivesPayments('progress_invoice')).toBe(true)
    expect(receivesPayments('final_invoice')).toBe(true)
    expect(receivesPayments('cancellation_invoice')).toBe(false)
    expect(receivesPayments('quote')).toBe(false)
  })
})

describe('a payment spread over invoices (#327)', () => {
  it('takes whole cents for each invoice, each once, and not more than came in', () => {
    expect(sharesProblem(10_000, [])).toBeNull()
    expect(sharesProblem(10_000, [{ documentId: 'a', amountCents: 10_000 }])).toBeNull()
    expect(sharesProblem(10_000, 'all')).toBe('Die Verteilung auf Rechnungen fehlt.')
    expect(sharesProblem(10_000, [{ amountCents: 100 }])).toBe(
      'Zu jedem Betrag gehört eine Rechnung.',
    )
    expect(sharesProblem(10_000, [{ documentId: 'a', amountCents: 0 }])).toBe(
      'Jeder Betrag einer Rechnung ist ein Betrag in Euro und Cent über null.',
    )
    expect(
      sharesProblem(10_000, [
        { documentId: 'a', amountCents: 100 },
        { documentId: 'a', amountCents: 100 },
      ]),
    ).toBe('Jede Rechnung steht in der Verteilung nur einmal.')
    // A key in capitals is the same key.
    expect(
      sharesProblem(10_000, [
        { documentId: '0199e3a1-7c2b-7d4e-9f00-aabbccddeeff', amountCents: 100 },
        { documentId: '0199E3A1-7C2B-7D4E-9F00-AABBCCDDEEFF', amountCents: 100 },
      ]),
    ).toBe('Jede Rechnung steht in der Verteilung nur einmal.')
    expect(
      sharesProblem(10_000, [
        { documentId: 'a', amountCents: 5_000 },
        { documentId: 'b', amountCents: 5_001 },
      ]),
    ).toBe('Verteilt ist mehr, als eingegangen ist.')
  })

  it('is suggested on the invoice longest due first, each as far as it is open, the rest as credit', () => {
    const open = [
      {
        documentId: 'later',
        openCents: 5_000,
        dueOn: '2026-10-15',
        documentDate: '2026-10-01',
        number: 'RE-2',
      },
      {
        documentId: 'none',
        openCents: 1_000,
        dueOn: null,
        documentDate: '2026-09-01',
        number: 'RE-3',
      },
      {
        documentId: 'first',
        openCents: 3_000,
        dueOn: '2026-10-03',
        documentDate: '2026-09-19',
        number: 'RE-1',
      },
    ] as const

    expect(suggestedShares(7_000, open)).toEqual({
      shares: [
        { documentId: 'first', amountCents: 3_000 },
        { documentId: 'later', amountCents: 4_000 },
      ],
      restCents: 0,
    })
    expect(suggestedShares(10_000, open)).toEqual({
      shares: [
        { documentId: 'first', amountCents: 3_000 },
        { documentId: 'later', amountCents: 5_000 },
        { documentId: 'none', amountCents: 1_000 },
      ],
      restCents: 1_000,
    })
  })

  it('is set off or paid back on a day not before the payment and not to come', () => {
    expect(creditDayProblem('2026-09-24', '2026-09-20', today)).toBeNull()
    expect(creditDayProblem('2026-09-19', '2026-09-20', today)).toBe(
      'Der Tag liegt nicht vor der Zahlung, aus der das Guthaben stammt.',
    )
    expect(creditDayProblem('2026-09-25', '2026-09-20', today)).toBe(
      'Der Tag liegt nicht in der Zukunft.',
    )
    expect(creditDayProblem('25.09.2026', '2026-09-20', today)).toBe('Der Tag ist kein Datum.')
  })
})

describe('the cash discount of a payment (#329)', () => {
  const noHoliday = () => false
  // 2 % until Friday 02.10.2026 on 1.190,00 €, due on 06.10.2026.
  const term: PaymentTermContent = {
    days: 14,
    dueOn: '2026-10-06' as IsoDate,
    cashDiscounts: [
      {
        hundredths: 200,
        days: 10,
        until: '2026-10-02' as IsoDate,
        amountCents: 2_380,
        payableCents: 116_620,
      },
    ],
  }
  const invoice = { number: 'RE-2026-0240', paymentTerm: term }
  const inTime = {
    receivedOn: '2026-10-02' as IsoDate,
    amountCents: 116_620,
    discountCents: 2_380,
    openCents: 119_000,
  }

  it('lasts until the day printed, moved past a weekend and a holiday (§ 193 BGB)', () => {
    expect(cashDiscountLastDay('2026-10-02' as IsoDate, noHoliday)).toBe('2026-10-02')
    // Saturday 03.10.2026, German Unity Day as well, then Sunday.
    expect(cashDiscountLastDay('2026-10-03' as IsoDate, noHoliday)).toBe('2026-10-05')
    expect(
      cashDiscountLastDay(
        '2026-10-02' as IsoDate,
        (on) => on === '2026-10-02' || on === '2026-10-05',
      ),
    ).toBe('2026-10-06')
  })

  it('is offered on a day up to the last one, and not after it', () => {
    expect(cashDiscountOnDay(term, '2026-09-25' as IsoDate, noHoliday)?.amountCents).toBe(2_380)
    expect(cashDiscountOnDay(term, '2026-10-02' as IsoDate, noHoliday)).not.toBeNull()
    expect(cashDiscountOnDay(term, '2026-10-03' as IsoDate, noHoliday)).toBeNull()
    expect(cashDiscountOnDay(null, '2026-09-25' as IsoDate, noHoliday)).toBeNull()
    // A quote prints no day; nothing is paid on it anyway.
    expect(
      cashDiscountOnDay(
        { ...term, cashDiscounts: [{ ...term.cashDiscounts[0]!, until: null, amountCents: null }] },
        '2026-09-25' as IsoDate,
        noHoliday,
      ),
    ).toBeNull()
  })

  it('is granted when it came in time, is not more than printed and settles the invoice', () => {
    expect(cashDiscountRefusal(invoice, inTime, noHoliday)).toBeNull()
    // A cent less, as a customer may work it out.
    expect(
      cashDiscountRefusal(
        invoice,
        { ...inTime, amountCents: 116_621, discountCents: 2_379 },
        noHoliday,
      ),
    ).toBeNull()
    // Nothing to judge without a discount.
    expect(
      cashDiscountRefusal(
        invoice,
        { ...inTime, receivedOn: '2026-12-01' as IsoDate, discountCents: 0 },
        noHoliday,
      ),
    ).toBeNull()
  })

  it('is refused late, above what was printed, without settling, and where none was offered', () => {
    expect(
      cashDiscountRefusal(invoice, { ...inTime, receivedOn: '2026-10-06' as IsoDate }, noHoliday),
    ).toBe(
      'Die Skontofrist der Rechnung RE-2026-0240 war am Tag der Zahlung abgelaufen. Der Rest bleibt offen.',
    )
    expect(
      cashDiscountRefusal(
        invoice,
        { ...inTime, amountCents: 116_619, discountCents: 2_381 },
        noHoliday,
      ),
    ).toBe('Die Rechnung RE-2026-0240 bietet höchstens 23,80\u00a0€ Skonto an.')
    expect(cashDiscountRefusal(invoice, { ...inTime, amountCents: 100_000 }, noHoliday)).toBe(
      'Skonto gibt es nur, wenn die Zahlung die Rechnung RE-2026-0240 damit ausgleicht. Offen sind 1.190,00\u00a0€.',
    )
    expect(
      cashDiscountRefusal(
        { ...invoice, paymentTerm: { ...term, cashDiscounts: [] } },
        inTime,
        noHoliday,
      ),
    ).toBe('Die Rechnung RE-2026-0240 bietet kein Skonto an.')
  })

  it('is refused once an earlier part came in after the last day', () => {
    expect(
      cashDiscountRefusal(invoice, { ...inTime, paidLastOn: '2026-10-03' as IsoDate }, () => false),
    ).toBe(
      'Ein Teil der Rechnung RE-2026-0240 ist nach dem letzten Tag der Skontofrist eingegangen. Der Rest bleibt offen.',
    )
    // A part on the last day, or none, leaves it as it was.
    expect(
      cashDiscountRefusal(invoice, { ...inTime, paidLastOn: '2026-10-02' as IsoDate }, () => false),
    ).toBeNull()
    expect(cashDiscountRefusal(invoice, { ...inTime, paidLastOn: null }, () => false)).toBeNull()
  })

  it('comes as whole cents with a share, or not at all', () => {
    const share = { documentId: 'a', amountCents: 116_620 }

    expect(sharesProblem(116_620, [{ ...share, discountCents: 2_380 }])).toBeNull()
    expect(sharesProblem(116_620, [{ ...share, discountCents: 0 }])).toBeNull()
    expect(sharesProblem(116_620, [share])).toBeNull()
    expect(sharesProblem(116_620, [{ ...share, discountCents: -1 }])).toBe(
      'Das Skonto ist ein Betrag in Euro und Cent.',
    )
    expect(sharesProblem(116_620, [{ ...share, discountCents: 1.5 }])).toBe(
      'Das Skonto ist ein Betrag in Euro und Cent.',
    )
  })
})
