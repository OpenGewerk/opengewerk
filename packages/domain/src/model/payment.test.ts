import { describe, expect, it } from 'vitest'

import type { IsoDate } from '@opengewerk/platform-domain'
import {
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
