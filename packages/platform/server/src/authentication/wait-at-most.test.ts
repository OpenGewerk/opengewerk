import { afterEach, describe, expect, it, vi } from 'vitest'

import { longEnough, waitAtMost } from './wait-at-most.js'

describe('how long an answer waits for a busy log', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // Exactly here: the tests of the answers leave room for the way there and back.
  it('is five seconds, counted from the moment it is asked', () => {
    vi.useFakeTimers({ now: new Date('2026-12-29T08:00:00.000Z') })

    expect(longEnough()).toEqual(new Date('2026-12-29T08:00:05.000Z'))
  })
})

describe('waiting for work that goes on by itself', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does not wait where the moment has gone by, and asks for no negative time', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout')
    const endless = new Promise<void>(() => undefined)

    await waitAtMost(endless, new Date(Date.now() - 60_000))

    expect(timer.mock.calls.map(([, delay]) => delay)).toEqual([0])
  })
})
