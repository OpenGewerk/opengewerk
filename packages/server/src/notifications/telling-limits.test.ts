import { describe, expect, it } from 'vitest'

import { beforeDeadline, tellingDeadline, TellingTimeUp } from './telling-limits.js'

/**
 * Work outside a transaction of the business, such as reading an account,
 * waits no longer than the deadline of the telling (CodeRabbit on #1302).
 */
describe('work before the deadline of a telling', () => {
  it('gives up once the deadline has passed', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 400))

    await expect(beforeDeadline({ at: Date.now() + 50 }, slow)).rejects.toBeInstanceOf(
      TellingTimeUp,
    )
  })

  it('answers with the work where it is done in time', async () => {
    await expect(beforeDeadline(tellingDeadline(), Promise.resolve('done'))).resolves.toBe('done')
  })
})
