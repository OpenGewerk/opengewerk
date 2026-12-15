import { afterEach, describe, expect, it } from 'vitest'

import { NoScanSlot, scanSlotLimits, scanSlots } from './scan-slots.js'

/** A scan that runs until it is let go, and says when it started. */
function held() {
  let letGo = () => {}
  let started = false
  const done = new Promise<void>((resolve) => {
    letGo = resolve
  })

  return {
    work: async () => {
      started = true
      await done

      return 'geprüft'
    },
    letGo: () => {
      letGo()
    },
    started: () => started,
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20))

afterEach(() => {
  scanSlots.limits = { ...scanSlotLimits }
})

describe('the places on the virus scanner', () => {
  it('give an account one at a time, and the next of it waits for it', async () => {
    const first = held()
    const second = held()
    const running = scanSlots.run({ tenant: 'nord', account: 'mia' }, first.work)
    const waiting = scanSlots.run({ tenant: 'nord', account: 'mia' }, second.work)

    await tick()
    expect(first.started()).toBe(true)
    expect(second.started()).toBe(false)

    first.letGo()
    await running
    await tick()
    expect(second.started()).toBe(true)

    second.letGo()
    expect(await waiting).toBe('geprüft')
  })

  it('give an account one at a time also across its tenants', async () => {
    const north = held()
    const south = held()
    const runs = [
      scanSlots.run({ tenant: 'nord', account: 'mia' }, north.work),
      scanSlots.run({ tenant: 'sued', account: 'mia' }, south.work),
    ]

    await tick()
    expect([north.started(), south.started()]).toEqual([true, false])

    north.letGo()
    await tick()
    expect(south.started()).toBe(true)

    south.letGo()
    await Promise.all(runs)
  })

  it('give a tenant one at a time, and another tenant one beside it', async () => {
    const north = held()
    const northAgain = held()
    const south = held()
    const runs = [
      scanSlots.run({ tenant: 'nord', account: 'mia' }, north.work),
      scanSlots.run({ tenant: 'nord', account: 'max' }, northAgain.work),
      scanSlots.run({ tenant: 'sued', account: 'eva' }, south.work),
    ]

    await tick()
    expect([north.started(), northAgain.started(), south.started()]).toEqual([true, false, true])

    north.letGo()
    await tick()
    expect(northAgain.started()).toBe(true)

    northAgain.letGo()
    south.letGo()
    await Promise.all(runs)
  })

  it('hold no more at once than the instance has, and refuse one that waited too long', async () => {
    scanSlots.limits = { ...scanSlotLimits, waitMs: 100 }

    const north = held()
    const south = held()
    const runs = [
      scanSlots.run({ tenant: 'nord', account: 'mia' }, north.work),
      scanSlots.run({ tenant: 'sued', account: 'eva' }, south.work),
    ]

    await expect(
      scanSlots.run({ tenant: 'west', account: 'tom' }, () => Promise.resolve('geprüft')),
    ).rejects.toBeInstanceOf(NoScanSlot)
    // One that waited too long is off the list.
    expect(scanSlots.waitingCount).toBe(0)

    north.letGo()
    south.letGo()
    await Promise.all(runs)
  })

  it('free the place of a scan that failed', async () => {
    await expect(
      scanSlots.run({ tenant: 'nord', account: 'mia' }, () => Promise.reject(new Error('kaputt'))),
    ).rejects.toThrow('kaputt')
    expect(await scanSlots.run({ tenant: 'nord', account: 'mia' }, () => Promise.resolve(1))).toBe(
      1,
    )
  })
})
