import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import { defaultFrom, flatSumOf, interestUntil } from './dunning.js'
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
