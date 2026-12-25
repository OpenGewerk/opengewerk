import { afterEach, describe, expect, it, vi } from 'vitest'

import { waitAtMost } from './wait-at-most.js'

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
