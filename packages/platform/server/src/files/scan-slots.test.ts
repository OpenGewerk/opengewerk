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

  it('take no place freed after the wait ended, before its timer ran', async () => {
    scanSlots.limits = { ...scanSlotLimits, waitMs: 50 }

    const first = held()
    const running = scanSlots.run({ tenant: 'nord', account: 'mia' }, first.work)
    const late = scanSlots.run({ tenant: 'nord', account: 'max' }, () => Promise.resolve('geprüft'))

    // The place is freed in the same turn as the end of the wait comes due:
    // the process is busy past it, and the freeing runs first.
    setTimeout(() => {
      const busyUntil = performance.now() + 80

      while (performance.now() < busyUntil) {
        // Busy, as a process under load.
      }

      first.letGo()
    }, 10)

    await expect(late).rejects.toBeInstanceOf(NoScanSlot)
    await running
  })

  it('wait no longer than the time a file has left', async () => {
    const first = held()
    const running = scanSlots.run({ tenant: 'nord', account: 'mia' }, first.work)
    const started = performance.now()

    await expect(
      scanSlots.run({ tenant: 'nord', account: 'max' }, () => Promise.resolve('geprüft'), 50),
    ).rejects.toBeInstanceOf(NoScanSlot)
    expect(performance.now() - started).toBeLessThan(scanSlotLimits.waitMs)

    first.letGo()
    await running
  })

  it('keep a place after the answer for as long as the scanner is still at the file', async () => {
    let done = () => {}
    const stillBusy = new Promise<void>((resolve) => {
      done = resolve
    })

    expect(
      await scanSlots.run(
        { tenant: 'nord', account: 'mia' },
        () => Promise.resolve('zu langsam'),
        undefined,
        () => stillBusy,
      ),
    ).toBe('zu langsam')

    const next = held()
    const waiting = scanSlots.run({ tenant: 'nord', account: 'mia' }, next.work)

    await tick()
    expect(next.started()).toBe(false)

    done()
    await tick()
    expect(next.started()).toBe(true)

    next.letGo()
    await waiting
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
