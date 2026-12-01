import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import { openItemOf } from './open-items.js'

const today = '2026-10-09' as IsoDate
const facts = {
  billedCents: 41_876,
  allocatedCents: 0,
  dueOn: '2026-10-03' as IsoDate,
  cancelled: false,
  superseded: false,
}

describe('the open item of an invoice (#327)', () => {
  it('is open with what it billed until something comes in, and overdue after its due day', () => {
    expect(openItemOf(facts, today)).toEqual({ state: 'open', openCents: 41_876, overdueDays: 6 })
    expect(openItemOf({ ...facts, dueOn: today }, today).overdueDays).toBeNull()
    expect(openItemOf({ ...facts, dueOn: null }, today).overdueDays).toBeNull()
  })

  it('is partly paid with the rest open, and paid once nothing is', () => {
    expect(openItemOf({ ...facts, allocatedCents: 10_000 }, today)).toEqual({
      state: 'partly_paid',
      openCents: 31_876,
      overdueDays: 6,
    })
    expect(openItemOf({ ...facts, allocatedCents: 41_876 }, today)).toEqual({
      state: 'paid',
      openCents: 0,
      overdueDays: null,
    })
  })

  it('is not open once it is cancelled or a final invoice takes it off, whatever came in', () => {
    expect(openItemOf({ ...facts, cancelled: true }, today)).toEqual({
      state: 'cancelled',
      openCents: 0,
      overdueDays: null,
    })
    expect(openItemOf({ ...facts, superseded: true, allocatedCents: 5_000 }, today)).toEqual({
      state: 'superseded',
      openCents: 0,
      overdueDays: null,
    })
  })
})
