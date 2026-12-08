import { describe, expect, it } from 'vitest'

import { paymentTermOf } from '../rules/payment.js'
import { documentKinds } from './document.js'
import {
  carriesDueDate,
  cashDiscountCents,
  cashDiscountHundredthsFrom,
  cashDiscountLinesForEInvoice,
  cashDiscountNotice,
  cashDiscountOf,
  cashDiscountProblem,
  defaultPaymentTermDays,
  percentForEInvoice,
  percentText,
  longestPaymentTermDays,
  paymentTermLabel,
  paymentTermProblem,
  paymentTermText,
  statesPaymentTerm,
} from './payment-term.js'

const owed = { grossCents: 119_000 }

describe('a payment term somebody enters', () => {
  it('is a whole number of days from zero to a year', () => {
    expect(paymentTermProblem(0)).toBeNull()
    expect(paymentTermProblem(defaultPaymentTermDays)).toBeNull()
    expect(paymentTermProblem(longestPaymentTermDays)).toBeNull()
  })

  it('is refused below zero, beyond a year, as a fraction and as anything but a number', () => {
    for (const wrong of [-1, longestPaymentTermDays + 1, 1400]) {
      expect(paymentTermProblem(wrong)).toBe(
        'Das Zahlungsziel liegt zwischen 0 und 365 Tagen, 0 heißt sofort zahlbar.',
      )
    }

    for (const wrong of [1.5, Number.NaN, '14', null, undefined]) {
      expect(paymentTermProblem(wrong)).toBe('Das Zahlungsziel ist eine ganze Zahl von Tagen.')
    }
  })

  it('is fourteen days before the business has set one', () => {
    expect(defaultPaymentTermDays).toBe(14)
  })
})

describe('which documents state a payment term', () => {
  it('is every kind that asks for money and the three the work is agreed on', () => {
    expect(documentKinds.filter(statesPaymentTerm)).toEqual([
      'cost_estimate',
      'quote',
      'order_confirmation',
      'progress_invoice',
      'partial_invoice',
      'final_invoice',
      'recurring_invoice',
    ])
  })

  it('gives a due date only to the kinds that ask for payment now', () => {
    expect(documentKinds.filter(carriesDueDate)).toEqual([
      'progress_invoice',
      'partial_invoice',
      'final_invoice',
      'recurring_invoice',
    ])
  })
})

describe('the payment term of a document', () => {
  it('turns into the day payment is due on an invoice, counted from its date', () => {
    expect(paymentTermOf('final_invoice', 14, '2026-09-22', owed)).toEqual({
      days: 14,
      dueOn: '2026-10-06',
      cashDiscounts: [],
    })
    // Across the end of a month and a year, without a time zone in the way.
    expect(paymentTermOf('progress_invoice', 30, '2026-12-15', owed)).toEqual({
      days: 30,
      dueOn: '2027-01-14',
      cashDiscounts: [],
    })
    expect(paymentTermOf('final_invoice', 0, '2026-09-22', owed)).toEqual({
      days: 0,
      dueOn: '2026-09-22',
      cashDiscounts: [],
    })
  })

  it('stays a number of days on a quote, whose invoice has no date yet', () => {
    expect(paymentTermOf('quote', 30, '2026-09-22', owed)).toEqual({
      days: 30,
      dueOn: null,
      cashDiscounts: [],
    })
    expect(paymentTermOf('order_confirmation', 14, '2026-09-22', owed)).toEqual({
      days: 14,
      dueOn: null,
      cashDiscounts: [],
    })
  })

  it('is not stated where nothing is asked for', () => {
    expect(paymentTermOf('time_and_material_report', 14, '2026-09-22', owed)).toBeNull()
    expect(paymentTermOf('cancellation_invoice', 14, '2026-09-22', owed)).toBeNull()
    expect(paymentTermOf('credit_note', 14, '2026-09-22', owed)).toBeNull()
    expect(paymentTermOf('delivery_note', 14, '2026-09-22', owed)).toBeNull()
    // A final invoice the progress invoices billed in full, and one that
    // comes out below zero.
    expect(paymentTermOf('final_invoice', 14, '2026-09-22', { grossCents: 0 })).toBeNull()
    expect(paymentTermOf('final_invoice', 14, '2026-09-22', { grossCents: -500 })).toBeNull()
  })
})

describe('what a document prints about its payment term', () => {
  it('names the day on an invoice', () => {
    expect(paymentTermText({ days: 14, dueOn: '2026-10-06', cashDiscounts: [] })).toBe(
      'Zahlbar ohne Abzug bis zum 06.10.2026.',
    )
    expect(paymentTermText({ days: 0, dueOn: '2026-09-22', cashDiscounts: [] })).toBe(
      'Zahlbar sofort ohne Abzug.',
    )
  })

  it('names the days after the invoice on a quote', () => {
    expect(paymentTermText({ days: 30, dueOn: null, cashDiscounts: [] })).toBe(
      'Zahlungsbedingungen: zahlbar innerhalb von 30 Tagen nach Rechnungsstellung ohne Abzug.',
    )
    expect(paymentTermText({ days: 1, dueOn: null, cashDiscounts: [] })).toBe(
      'Zahlungsbedingungen: zahlbar innerhalb von einem Tag nach Rechnungsstellung ohne Abzug.',
    )
    expect(paymentTermText({ days: 0, dueOn: null, cashDiscounts: [] })).toBe(
      'Zahlungsbedingungen: zahlbar sofort nach Rechnungsstellung ohne Abzug.',
    )
  })

  it('says the days in the words of the screen', () => {
    expect(paymentTermLabel(14)).toBe('14 Tage')
    expect(paymentTermLabel(1)).toBe('1 Tag')
    expect(paymentTermLabel(0)).toBe('sofort')
  })
})

describe('a cash discount somebody enters (#329)', () => {
  it('is a rate above zero up to twenty per cent and at least one day', () => {
    expect(cashDiscountProblem(200, 10)).toBeNull()
    expect(cashDiscountProblem(1, 1)).toBeNull()
    expect(cashDiscountProblem(2000, 365)).toBeNull()
  })

  it('is empty in both fields, or zero in both on a document that offers none', () => {
    expect(cashDiscountProblem(null, null)).toBeNull()
    expect(cashDiscountProblem(undefined, undefined)).toBeNull()
    expect(cashDiscountProblem(0, 0)).toBeNull()
  })

  it('is refused with one of the two missing, out of range or not whole', () => {
    expect(cashDiscountProblem(200, null)).toBe(
      'Zum Skonto gehören der Satz in Prozent und die Frist in Tagen.',
    )
    expect(cashDiscountProblem(null, 10)).toBe(
      'Zum Skonto gehören der Satz in Prozent und die Frist in Tagen.',
    )
    expect(cashDiscountProblem(2001, 10)).toBe('Das Skonto liegt über 0 und höchstens bei 20 %.')
    expect(cashDiscountProblem(0, 10)).toBe('Das Skonto liegt über 0 und höchstens bei 20 %.')
    expect(cashDiscountProblem(-200, 10)).toBe('Das Skonto liegt über 0 und höchstens bei 20 %.')
    expect(cashDiscountProblem(200, 0)).toBe(
      'Die Skontofrist liegt zwischen einem Tag und 365 Tagen.',
    )
    expect(cashDiscountProblem(200, 366)).toBe(
      'Die Skontofrist liegt zwischen einem Tag und 365 Tagen.',
    )

    for (const [rate, days] of [
      [2.5, 10],
      [200, 1.5],
      ['200', 10],
    ] as const) {
      expect(cashDiscountProblem(rate, days)).toMatch(/höchstens zwei Stellen/)
    }
  })
})

describe('which cash discount a document offers (#329)', () => {
  const customer = { hundredths: 200, days: 10 }

  it('is its own, else its customer’s', () => {
    expect(cashDiscountOf({ hundredths: 300, days: 7 }, customer)).toEqual({
      hundredths: 300,
      days: 7,
    })
    expect(cashDiscountOf({ hundredths: null, days: null }, customer)).toEqual(customer)
  })

  it('is none when the document says zero, or neither has one', () => {
    expect(cashDiscountOf({ hundredths: 0, days: 0 }, customer)).toBeNull()
    expect(cashDiscountOf({ hundredths: null, days: null }, null)).toBeNull()
    expect(
      cashDiscountOf({ hundredths: null, days: null }, { hundredths: null, days: null }),
    ).toBeNull()
  })
})

describe('the cash discount on a document (#329)', () => {
  const discount = { hundredths: 200, days: 10 }

  it('names the last day, the amount and what is left to pay on an invoice', () => {
    expect(paymentTermOf('final_invoice', 14, '2026-09-22', owed, discount)).toEqual({
      days: 14,
      dueOn: '2026-10-06',
      cashDiscounts: [
        {
          hundredths: 200,
          days: 10,
          until: '2026-10-02',
          amountCents: 2_380,
          payableCents: 116_620,
        },
      ],
    })
  })

  it('names rate and days on a quote, whose invoice has no amount yet', () => {
    expect(paymentTermOf('quote', 30, '2026-09-22', owed, discount)).toEqual({
      days: 30,
      dueOn: null,
      cashDiscounts: [
        { hundredths: 200, days: 10, until: null, amountCents: null, payableCents: null },
      ],
    })
  })

  it('ends on the due day at the latest, and one ending later is left off', () => {
    expect(
      paymentTermOf('final_invoice', 10, '2026-09-22', owed, discount)?.cashDiscounts,
    ).toHaveLength(1)
    expect(paymentTermOf('final_invoice', 9, '2026-09-22', owed, discount)?.cashDiscounts).toEqual(
      [],
    )
    expect(paymentTermOf('quote', 9, '2026-09-22', owed, discount)?.cashDiscounts).toEqual([])
    expect(cashDiscountNotice(discount, 9)).toBe(
      'Die Skontofrist von 10 Tagen ist länger als das Zahlungsziel (9 Tage), deshalb nennt der Beleg kein Skonto.',
    )
    expect(cashDiscountNotice(discount, 10)).toBeNull()
    expect(cashDiscountNotice(null, 9)).toBeNull()
  })

  it('is not offered where it would take off nothing, nor on what asks for nothing', () => {
    expect(
      paymentTermOf('final_invoice', 14, '2026-09-22', { grossCents: 20 }, discount)?.cashDiscounts,
    ).toEqual([])
    expect(paymentTermOf('credit_note', 14, '2026-09-22', owed, discount)).toBeNull()
    expect(paymentTermOf('final_invoice', 14, '2026-09-22', { grossCents: 0 }, discount)).toBeNull()
  })

  it('rounds the amount half up to the cent', () => {
    // 2 % of 10,25 € is 20,5 cents.
    expect(cashDiscountCents(1_025, 200)).toBe(21)
    expect(cashDiscountCents(1_024, 200)).toBe(20)
    expect(cashDiscountCents(119_000, 250)).toBe(2_975)
  })

  it('reads the rate a person typed, with a comma or a point and a sign or none', () => {
    expect(cashDiscountHundredthsFrom('2')).toBe(200)
    expect(cashDiscountHundredthsFrom('2,5')).toBe(250)
    expect(cashDiscountHundredthsFrom(' 2.25 % ')).toBe(225)
    expect(cashDiscountHundredthsFrom('')).toBeNull()
    expect(cashDiscountHundredthsFrom('  ')).toBeNull()

    for (const wrong of ['2,555', 'zwei', '-2', '100', '2,']) {
      expect(cashDiscountHundredthsFrom(wrong)).toBeNaN()
    }
  })

  it('prints the rate as a German reads it, and as XRechnung wants it', () => {
    expect(percentText(200)).toBe('2')
    expect(percentText(250)).toBe('2,5')
    expect(percentText(225)).toBe('2,25')
    expect(percentText(5)).toBe('0,05')
    expect(percentForEInvoice(200)).toBe('2.00')
    expect(percentForEInvoice(225)).toBe('2.25')
    expect(percentForEInvoice(5)).toBe('0.05')
  })

  it('reads on an invoice and on a quote', () => {
    const invoice = paymentTermOf('final_invoice', 14, '2026-09-22', owed, discount)
    const quote = paymentTermOf('quote', 30, '2026-09-22', owed, discount)

    expect(invoice && paymentTermText(invoice)).toBe(
      'Zahlbar ohne Abzug bis zum 06.10.2026. Bei Zahlung bis zum 02.10.2026 gewähren wir ' +
        '2 % Skonto (23,80\u00a0€), zu zahlen sind dann 1.166,20\u00a0€.',
    )
    expect(quote && paymentTermText(quote)).toBe(
      'Zahlungsbedingungen: zahlbar innerhalb von 30 Tagen nach Rechnungsstellung ohne Abzug. ' +
        'Bei Zahlung innerhalb von 10 Tagen nach Rechnungsstellung 2 % Skonto.',
    )
  })

  it('goes into the e-invoice as the line BR-DE-18 asks for, ended by a line break', () => {
    const invoice = paymentTermOf('final_invoice', 14, '2026-09-22', owed, discount)

    expect(invoice && cashDiscountLinesForEInvoice(invoice)).toBe('#SKONTO#TAGE=10#PROZENT=2.00#\n')
    expect(cashDiscountLinesForEInvoice({ days: 14, dueOn: '2026-10-06', cashDiscounts: [] })).toBe(
      '',
    )
  })
})
