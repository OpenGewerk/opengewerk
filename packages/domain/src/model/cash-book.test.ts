import type { IsoDate } from '@opengewerk/platform-domain'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  cashBalanceOn,
  cashEntryProblem,
  cashNoteProblem,
  type CashMovement,
  cashReceivedProblem,
  firstBelowNothing,
  firstDayBelowNothing,
} from './cash-book.js'

/**
 * The rules of the cash book of #336 that are no question of the database:
 * the balance below nothing on no day, and what a line needs.
 */

const today = '2026-10-09' as IsoDate
const day = (value: string) => value as IsoDate

describe('the balance of the cash book', () => {
  it('is below nothing on the first day that ends with less than nothing', () => {
    const movements: CashMovement[] = [
      { on: day('2026-10-01'), amountCents: 20_000 },
      { on: day('2026-10-05'), amountCents: -30_000 },
      { on: day('2026-10-07'), amountCents: 50_000 },
    ]

    expect(firstDayBelowNothing(movements)).toBe('2026-10-05')
  })

  it('judges every movement of a day in the order the book counts them', () => {
    // Out and in on the same day, in that order: the book would show less
    // than nothing after the first line, though the day ends with 100,00 €.
    expect(
      firstDayBelowNothing([
        { on: day('2026-10-08'), amountCents: -10_000 },
        { on: day('2026-10-08'), amountCents: 20_000 },
      ]),
    ).toBe('2026-10-08')
    // In and out: never below nothing.
    expect(
      firstDayBelowNothing([
        { on: day('2026-10-08'), amountCents: 20_000 },
        { on: day('2026-10-08'), amountCents: -10_000 },
      ]),
    ).toBeNull()
  })

  it('says what the cash holds at that moment without what is added (#1324)', () => {
    // 30,00 € are there when the line stands; 100,00 € come in after it on the same day.
    const out: CashMovement = { on: day('2026-10-02'), amountCents: -5_000 }
    const order: CashMovement[] = [
      { on: day('2026-10-01'), amountCents: 3_000 },
      out,
      { on: day('2026-10-02'), amountCents: 10_000 },
    ]

    expect(firstBelowNothing(order, new Set([out]))).toEqual({
      on: '2026-10-02',
      withoutCents: 3_000,
    })
  })

  it('judges a line written for an earlier day by every day after it', () => {
    // A withdrawal on the 2nd that the balance of the 2nd bears, but that
    // leaves the 5th below nothing after money went to the bank.
    const before: CashMovement[] = [
      { on: day('2026-10-01'), amountCents: 30_000 },
      { on: day('2026-10-05'), amountCents: -25_000 },
    ]

    expect(firstDayBelowNothing(before)).toBeNull()
    expect(firstDayBelowNothing([...before, { on: day('2026-10-02'), amountCents: -10_000 }])).toBe(
      '2026-10-05',
    )
  })

  it('judges from what a write adds on, when it is named', () => {
    // An opening taken over below nothing on the 1st, made good on the 2nd.
    const before: CashMovement[] = [
      { on: day('2026-10-01'), amountCents: -50 },
      { on: day('2026-10-02'), amountCents: 50 },
    ]
    const out: CashMovement = { on: day('2026-10-05'), amountCents: -10 }
    const fine: CashMovement = { on: day('2026-10-05'), amountCents: 0 }

    expect(firstDayBelowNothing(before)).toBe('2026-10-01')
    expect(firstDayBelowNothing([...before, fine], new Set([fine]))).toBeNull()
    expect(firstDayBelowNothing([...before, out], new Set([out]))).toBe('2026-10-05')
  })

  it('is what came in less what went out, up to a day, whatever the order', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            on: fc.constantFrom(day('2026-10-01'), day('2026-10-02'), day('2026-10-03')),
            amountCents: fc.integer({ min: -100_000, max: 100_000 }),
          }),
        ),
        (movements) => {
          const total = movements.reduce((sum, movement) => sum + movement.amountCents, 0)

          expect(cashBalanceOn(movements, day('2026-10-03'))).toBe(total)
          expect(cashBalanceOn([...movements].reverse(), day('2026-10-03'))).toBe(total)

          // Below nothing exactly when some movement, counted day by day and
          // within a day in its order, leaves less than nothing.
          const ordered = [...movements].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0))
          const after = ordered.map((_, index) =>
            ordered.slice(0, index + 1).reduce((sum, movement) => sum + movement.amountCents, 0),
          )

          expect(firstDayBelowNothing(movements) !== null).toBe(after.some((each) => each < 0))
        },
      ),
    )
  })
})

describe('a line as somebody typed it', () => {
  const contribution = {
    kind: 'contribution',
    on: '2026-10-01',
    amountCents: 20_000,
    text: 'Wechselgeld',
  }

  it('is taken with a known kind, an amount, a day not to come and a text', () => {
    expect(cashEntryProblem(contribution, today)).toBeNull()
    expect(cashEntryProblem({ ...contribution, text: '' }, today)).toBeNull()
  })

  it('is refused for a day to come, nothing or a fraction of a cent, and an unknown kind', () => {
    expect(cashEntryProblem({ ...contribution, on: '2026-10-10' }, today)).toBe(
      'Ein Eintrag im Kassenbuch liegt nicht in der Zukunft.',
    )
    expect(cashEntryProblem({ ...contribution, amountCents: 0 }, today)).not.toBeNull()
    expect(cashEntryProblem({ ...contribution, amountCents: 10.5 }, today)).not.toBeNull()
    expect(cashEntryProblem({ ...contribution, amountCents: 2_147_483_648 }, today)).not.toBeNull()
    // As the journal checks a day: the year 0 is none, though a date parses it.
    expect(cashEntryProblem({ ...contribution, on: '0000-01-01' }, today)).toBe(
      'Der Tag ist kein Datum.',
    )
    expect(cashEntryProblem({ ...contribution, on: '2026-02-30' }, today)).toBe(
      'Der Tag ist kein Datum.',
    )
    // Money from a technician and a reversal come their own ways.
    expect(cashEntryProblem({ ...contribution, kind: 'handover' }, today)).not.toBeNull()
    expect(cashEntryProblem({ ...contribution, kind: 'reversal' }, today)).not.toBeNull()
  })

  it('needs a note and its tax when cash came without an invoice, and only then a tax', () => {
    const receipt = {
      kind: 'receipt',
      on: '2026-10-09',
      amountCents: 2_856,
      text: 'Kabelbinder und Klemmen an Laufkunden',
      tax: 'standard',
    }

    expect(cashEntryProblem(receipt, today)).toBeNull()
    expect(cashEntryProblem({ ...receipt, text: '  ' }, today)).toBe(
      'Ohne Rechnung braucht eine Bareinnahme eine Notiz, wofür das Geld kam.',
    )
    expect(cashEntryProblem({ ...receipt, tax: undefined }, today)).toBe(
      'Eine Bareinnahme ohne Rechnung braucht ihre Umsatzsteuer.',
    )
    expect(cashEntryProblem({ ...contribution, tax: 'standard' }, today)).toBe(
      'Eine Umsatzsteuer hat nur eine Bareinnahme ohne Rechnung.',
    )
  })

  it('names a customer only where no invoice, payment or note does (#1291)', () => {
    const line = { on: today, amountCents: 1_000, text: 'Pfand', customerId: 'c-1' }

    expect(cashEntryProblem({ ...line, kind: 'contribution' }, today)).toBeNull()
    expect(cashEntryProblem({ ...line, kind: 'withdrawal' }, today)).toBeNull()
    expect(cashEntryProblem({ ...line, kind: 'receipt', tax: 'standard' }, today)).toBeNull()

    for (const kind of ['invoice', 'from_bank', 'to_bank']) {
      expect(cashEntryProblem({ ...line, kind }, today)).toContain('Einen Kunden nennt nur')
      expect(cashEntryProblem({ ...line, kind, customerId: null }, today)).toBeNull()
    }
  })

  it('keeps no control character and no text longer than a row holds', () => {
    expect(cashEntryProblem({ ...contribution, text: 'Wechsel\u0000geld' }, today)).toBe(
      'Der Text enthält keine Steuerzeichen.',
    )
    expect(cashEntryProblem({ ...contribution, text: 'x'.repeat(201) }, today)).toBe(
      'Der Text hat höchstens 200 Zeichen.',
    )
  })
})

describe('a note of cash from the site', () => {
  it('holds an amount in whole cents above nothing', () => {
    expect(cashNoteProblem(18_600)).toBeNull()
    expect(cashNoteProblem(0)).not.toBeNull()
    expect(cashNoteProblem(-100)).not.toBeNull()
    expect(cashNoteProblem('186')).not.toBeNull()
  })
})

describe('the moment a note says the cash came', () => {
  // Now is 23:30 on the 9th in Germany. 22:30 in UTC is 00:30 on the 10th
  // there, a day ahead, though UTC still says the 9th.
  const now = new Date('2026-10-09T21:30:00.000Z')

  it('is a moment on a day no later than today in Germany', () => {
    expect(cashReceivedProblem('2026-10-09T08:00:00.000Z', now)).toBeNull()
    expect(cashReceivedProblem('2026-09-30T08:00:00.000Z', now)).toBeNull()
    expect(cashReceivedProblem('2026-10-09T22:30:00.000Z', now)).toBe(
      'Das Geld kam spätestens heute. Bitte die Uhr des Geräts prüfen.',
    )
    expect(cashReceivedProblem('+010000-01-01T12:00:00.000Z', now)).not.toBeNull()
    // A year back at most: an older moment is a clock gone wrong.
    expect(cashReceivedProblem('2025-10-09T12:00:00.000Z', now)).toBeNull()
    expect(cashReceivedProblem('0001-01-01T10:00:00.000Z', now)).not.toBeNull()
    expect(cashReceivedProblem('2025-10-07T12:00:00.000Z', now)).not.toBeNull()
    expect(cashReceivedProblem('gestern', now)).not.toBeNull()
    expect(cashReceivedProblem(null, now)).not.toBeNull()
  })
})
