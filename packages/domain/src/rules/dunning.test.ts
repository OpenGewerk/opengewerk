import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import { defaultFrom, dunningClaimOf, dunningOf, flatSumOf, interestUntil } from './dunning.js'
import { shippedRules } from './shipped.js'

const day = (value: string) => value as IsoDate

describe('when an invoice falls into default (section 286 BGB, #328)', () => {
  const business = {
    dueOn: day('2026-09-19'),
    receivedOn: day('2026-09-05'),
    debtor: 'business' as const,
    notedThirtyDays: false,
    firstReminderOn: null,
  }

  it('is 30 days after the due day once the invoice was received, towards a business', () => {
    expect(defaultFrom(shippedRules, business)).toBe('2026-10-19')
  })

  it('counts the 30 days from the receipt where that came after the due day', () => {
    expect(defaultFrom(shippedRules, { ...business, receivedOn: day('2026-09-25') })).toBe(
      '2026-10-25',
    )
  })

  it('is the reminder where that came first', () => {
    expect(defaultFrom(shippedRules, { ...business, firstReminderOn: day('2026-09-25') })).toBe(
      '2026-09-25',
    )
  })

  it('waits for a reminder while the receipt of the invoice is not known', () => {
    expect(defaultFrom(shippedRules, { ...business, receivedOn: null })).toBeNull()
    expect(
      defaultFrom(shippedRules, {
        ...business,
        receivedOn: null,
        firstReminderOn: day('2026-10-02'),
      }),
    ).toBe('2026-10-02')
  })

  it('takes the 30 days towards a consumer only where the invoice pointed them out', () => {
    const consumer = { ...business, debtor: 'consumer' as const }

    expect(defaultFrom(shippedRules, consumer)).toBeNull()
    expect(defaultFrom(shippedRules, { ...consumer, notedThirtyDays: true })).toBe('2026-10-19')
    expect(defaultFrom(shippedRules, { ...consumer, firstReminderOn: day('2026-09-25') })).toBe(
      '2026-09-25',
    )
  })
})

describe('the default interest a reminder asks for (#328)', () => {
  it('runs from the day after the default began, at the base rate plus 9 points towards a business', () => {
    // 1.142,00 € in default since 25.09.2026, asked for on 09.10.2026: 14 days at
    // 1,52 % plus 9 points, the board "Mahnung, Entwurf".
    const interest = interestUntil(
      shippedRules,
      { principalCents: 114_200, debtor: 'business' },
      day('2026-09-25'),
      day('2026-10-09'),
    )

    expect(interest).toEqual({
      fromDay: '2026-09-26',
      days: 14,
      interestCents: 461,
      basisPoints: 1_052,
    })
  })

  it('bears the base rate of each half year, split where the Bundesbank set it anew', () => {
    // 10 days at 1,27 % plus 9 points up to 30.06.2026, 10 days at 1,52 % plus 9 points from 01.07.2026.
    const interest = interestUntil(
      shippedRules,
      { principalCents: 100_000, debtor: 'business' },
      day('2026-06-20'),
      day('2026-07-10'),
    )

    expect(interest.days).toBe(20)
    expect(interest.interestCents).toBe(281 + 288)
    // Two rates: none of them is the rate of the whole time.
    expect(interest.basisPoints).toBe(0)
  })

  it('bears the base rate of 2,02 % from 01.01.2027 (#1219)', () => {
    // 10 days at 1,52 % plus 9 points up to 31.12.2026, 10 days at 2,02 % plus 9 points from 01.01.2027.
    const across = interestUntil(
      shippedRules,
      { principalCents: 100_000, debtor: 'business' },
      day('2026-12-21'),
      day('2027-01-10'),
    )

    expect(across.days).toBe(20)
    expect(across.interestCents).toBe(288 + 302)
    // Two rates again, so none is the rate of the whole time.
    expect(across.basisPoints).toBe(0)

    // The last day the package knows.
    expect(
      interestUntil(
        shippedRules,
        { principalCents: 100_000, debtor: 'business' },
        day('2027-06-20'),
        day('2027-06-30'),
      ).basisPoints,
    ).toBe(1_102)
  })

  it('is 5 points over the base rate towards a consumer, and nothing before default', () => {
    expect(
      interestUntil(
        shippedRules,
        { principalCents: 114_200, debtor: 'consumer' },
        day('2026-09-25'),
        day('2026-10-09'),
      ).basisPoints,
    ).toBe(652)
    expect(
      interestUntil(
        shippedRules,
        { principalCents: 114_200, debtor: 'business' },
        null,
        day('2026-10-09'),
      ),
    ).toEqual({ fromDay: null, days: 0, interestCents: 0, basisPoints: 0 })
  })
})

describe('the flat sum of section 288 (5) BGB (#328)', () => {
  it('is asked for once towards a business in default, and never towards a consumer', () => {
    expect(flatSumOf(shippedRules, 'business', day('2026-09-25'), false)).toBe(4_000)
    expect(flatSumOf(shippedRules, 'business', day('2026-09-25'), true)).toBe(0)
    expect(flatSumOf(shippedRules, 'business', null, false)).toBe(0)
    expect(flatSumOf(shippedRules, 'consumer', day('2026-09-25'), false)).toBe(0)
  })
})

describe('what a reminder asks for (#328)', () => {
  const level = { position: 2, name: '1. Mahnung', feeConsumerCents: 0 }
  const hoffmann = {
    number: 'RE-2026-0219',
    documentDate: day('2026-09-05'),
    dueOn: day('2026-09-19'),
    receivedOn: null,
    notedThirtyDays: false,
    firstReminderOn: day('2026-09-25'),
    openCents: 114_200,
    flatSumAskedBefore: false,
    interestAskedUntil: null,
  }

  it('asks for the open amount, the interest since the first reminder and the flat sum, the fee in it', () => {
    // The board "Mahnung, Entwurf": 1.142,00 € + 4,61 € + 40,00 € = 1.186,61 €. The fee
    // of 5,00 € goes into the flat sum (section 288 (5) sentence 3 BGB).
    const dunning = dunningOf(shippedRules, {
      level,
      on: day('2026-10-09'),
      payUntil: day('2026-10-16'),
      debtor: 'business',
      invoices: [hoffmann],
    })

    expect(dunning).toMatchObject({
      levelName: '1. Mahnung',
      feeCents: 0,
      interestCents: 461,
      flatSumCents: 4_000,
      openCents: 118_661,
    })
    expect(dunning.invoices[0]).toMatchObject({
      defaultSince: '2026-09-25',
      defaultBy: 'reminder',
      interestDays: 14,
      basisPoints: 1_052,
    })
    expect(dunningClaimOf(dunning)).toEqual({
      netCents: 4_461,
      taxCents: 0,
      grossCents: 4_461,
      byRate: [],
    })
  })

  it('asks for no interest and no flat sum with the reminder that begins the default', () => {
    const first = dunningOf(shippedRules, {
      level: { ...level, position: 1, name: 'Zahlungserinnerung' },
      on: day('2026-10-09'),
      payUntil: day('2026-10-16'),
      debtor: 'business',
      invoices: [{ ...hoffmann, firstReminderOn: null }],
    })

    expect(first).toMatchObject({ interestCents: 0, flatSumCents: 0, openCents: 114_200 })
    expect(first.invoices[0]?.defaultSince).toBeNull()

    // The 30 days after the receipt end on the day of the reminder: the default
    // begins that day, and nothing is owed for it yet.
    const sameDay = dunningOf(shippedRules, {
      level: { ...level, position: 1, name: 'Zahlungserinnerung' },
      on: day('2026-10-19'),
      payUntil: day('2026-10-26'),
      debtor: 'business',
      invoices: [{ ...hoffmann, receivedOn: day('2026-09-05'), firstReminderOn: null }],
    })

    expect(sameDay).toMatchObject({ interestCents: 0, flatSumCents: 0, openCents: 114_200 })
    expect(sameDay.invoices[0]?.defaultSince).toBeNull()
  })

  it('asks a consumer for the fee of the level towards consumers and never for the flat sum', () => {
    const consumer = dunningOf(shippedRules, {
      level: { ...level, feeConsumerCents: 250 },
      on: day('2026-10-09'),
      payUntil: day('2026-10-16'),
      debtor: 'consumer',
      invoices: [hoffmann],
    })

    expect(consumer).toMatchObject({ feeCents: 250, flatSumCents: 0 })
    expect(consumer.invoices[0]?.basisPoints).toBe(652)
  })

  it('asks for the flat sum once per claim, not again where a reminder asked for it', () => {
    const again = dunningOf(shippedRules, {
      level,
      on: day('2026-10-23'),
      payUntil: day('2026-10-30'),
      debtor: 'business',
      invoices: [{ ...hoffmann, flatSumAskedBefore: true }],
    })

    expect(again.flatSumCents).toBe(0)
    // Nor the fee: the flat sum asked before covers this reminder too.
    expect(again.feeCents).toBe(0)
  })

  it('asks for no fee with the reminder that brings the default about', () => {
    for (const debtor of ['business', 'consumer'] as const) {
      const first = dunningOf(shippedRules, {
        level: { ...level, feeConsumerCents: 250 },
        on: day('2026-09-25'),
        payUntil: day('2026-10-02'),
        debtor,
        invoices: [{ ...hoffmann, firstReminderOn: null }],
      })

      expect(first).toMatchObject({ feeCents: 0, flatSumCents: 0, interestCents: 0 })
    }
  })

  it('asks for the interest only since the last reminder, which asked for it up to its date', () => {
    const third = dunningOf(shippedRules, {
      level,
      on: day('2026-10-23'),
      payUntil: day('2026-10-30'),
      debtor: 'business',
      invoices: [{ ...hoffmann, flatSumAskedBefore: true, interestAskedUntil: day('2026-10-09') }],
    })
    const all = dunningOf(shippedRules, {
      level,
      on: day('2026-10-23'),
      payUntil: day('2026-10-30'),
      debtor: 'business',
      invoices: [{ ...hoffmann, flatSumAskedBefore: true }],
    })

    // 14 days from 10.10. to 23.10., not the 28 since the default began.
    expect(third.invoices[0]).toMatchObject({ defaultSince: '2026-09-25', interestDays: 14 })
    expect(all.invoices[0]?.interestDays).toBe(28)
    expect(third.interestCents + 461).toBe(all.interestCents)
  })
})
