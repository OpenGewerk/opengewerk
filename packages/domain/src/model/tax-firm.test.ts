import { describe, expect, it } from 'vitest'

import { servesContract, taxFirmProblem, taxFirmState } from './tax-firm.js'

/** The connection of a tax firm (#351). */

describe('the version a hub is built against', () => {
  it('has to be the same minor until the contract is stable, and the same major after it', () => {
    expect(
      (
        [
          ['0.8.0', '0.8.0'],
          ['0.8.4', '0.8.0'],
          ['0.7.0', '0.8.0'],
          ['1.0.0', '0.8.0'],
          ['1.4.0', '1.0.0'],
          ['2.0.0', '1.0.0'],
          ['0.8.neu', '0.8.0'],
          ['0.8', '0.8.0'],
          ['0.8.0.1', '0.8.0'],
          ['v0.8.0', '0.8.0'],
        ] as const
      ).map(([asked, served]) => servesContract(asked, served)),
    ).toEqual([true, true, false, false, true, false, false, false, false, false])
  })
})

describe('where a connection stands', () => {
  const now = new Date('2026-12-20T10:00:00Z')
  const firm = {
    invitedUntil: new Date('2026-12-20T11:00:00Z'),
    connectedAt: null,
    renewedAt: null,
    endedAt: null,
  }
  const connectedAt = new Date('2026-01-05T10:00:00Z')

  it('follows from its moments, and an end comes before everything else', () => {
    expect(taxFirmState(firm, now)).toBe('invited')
    expect(taxFirmState({ ...firm, invitedUntil: now }, now)).toBe('lapsed')
    expect(
      taxFirmState({ ...firm, connectedAt, renewedAt: new Date('2026-09-21T10:00:01Z') }, now),
    ).toBe('connected')
    expect(
      taxFirmState({ ...firm, connectedAt, renewedAt: new Date('2026-09-21T10:00:00Z') }, now),
    ).toBe('idle')
    // Never renewed, it counts from the day it was connected.
    expect(taxFirmState({ ...firm, connectedAt: new Date('2026-12-01T10:00:00Z') }, now)).toBe(
      'connected',
    )
    expect(taxFirmState({ ...firm, connectedAt }, now)).toBe('idle')
    expect(taxFirmState({ ...firm, connectedAt, endedAt: now }, now)).toBe('ended')
    expect(taxFirmState({ ...firm, endedAt: now }, now)).toBe('ended')
  })
})

describe('an invitation', () => {
  it('has a name and at least one scope there is', () => {
    expect(taxFirmProblem('Kanzlei Sommer', ['read:ledger'])).toBeNull()
    expect(taxFirmProblem(' ', ['read:ledger'])).toContain('fehlt')
    expect(taxFirmProblem('K'.repeat(200), ['read:ledger'])).toBeNull()
    expect(taxFirmProblem('K'.repeat(201), ['read:ledger'])).toContain('höchstens 200')
    expect(taxFirmProblem('Kanzlei Sommer', [])).toContain('Mindestens eine')
    expect(taxFirmProblem('Kanzlei Sommer', ['write:closing'])).toContain('gibt es nicht')
    expect(taxFirmProblem('Kanzlei Sommer', ['read:ledger', 'write:closing'])).toContain(
      'gibt es nicht',
    )
  })
})
