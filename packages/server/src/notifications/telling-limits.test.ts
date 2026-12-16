import { afterEach, describe, expect, it, vi } from 'vitest'

import { beforeDeadline, tellingDeadline, TellingTimeUp } from './telling-limits.js'

/**
 * Work outside a transaction of the business, such as reading an account,
 * waits no longer than the deadline of the telling (CodeRabbit on #1302).
 */
describe('work before the deadline of a telling', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('gives up once the deadline has passed', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 400))

    await expect(beforeDeadline({ at: Date.now() + 50 }, slow)).rejects.toBeInstanceOf(
      TellingTimeUp,
    )
  })

  it('is still waiting a moment before the deadline, and gives up exactly at it', async () => {
    vi.useFakeTimers()
    const at = Date.now() + 1_000
    let state = 'waiting'
    const never = new Promise<string>(() => {})

    void beforeDeadline({ at }, never).then(
      () => (state = 'done'),
      (error: unknown) => (state = error instanceof TellingTimeUp ? 'given up' : 'failed'),
    )

    await vi.advanceTimersByTimeAsync(999)
    expect(state).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1)
    expect(state).toBe('given up')
  })

  it('answers with the work where it is done in time', async () => {
    await expect(beforeDeadline(tellingDeadline(), Promise.resolve('done'))).resolves.toBe('done')
  })
})
