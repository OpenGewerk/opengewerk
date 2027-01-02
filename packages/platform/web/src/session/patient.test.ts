import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { answerWithinMs, httpTransport } from '../sync/transport.js'
import { addPasskey } from './passkeys.js'
import { sendTestPush } from './push.js'
import { changeOwnAccount, correctAccount, sendAddressLink, setBlocked } from './session.js'

vi.mock('@simplewebauthn/browser', () => ({
  startRegistration: () => Promise.resolve({}),
  startAuthentication: () => Promise.resolve({}),
  WebAuthnError: Error,
}))

/**
 * The changes that may rightly take longer than a change waits for its answer
 * (opengewerk#1537): the server asks a mail server or a push service first, or
 * what is sent is long on its way. Given up, the page would say that there is
 * no connection while the mail goes out.
 */

/** What became of a request a while after a change is given up, on a line that brings nothing. */
async function later(asking: Promise<unknown>): Promise<string> {
  let became = 'still waiting'

  asking.then(
    () => (became = 'answered'),
    () => (became = 'given up'),
  )
  await vi.advanceTimersByTimeAsync(answerWithinMs + 1000)

  return became
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
    path.endsWith('/generate-register-options')
      ? Promise.resolve(new Response('{}', { status: 200 }))
      : new Promise<never>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          })
        }),
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a change that may take long', () => {
  it.each([
    ['the outbox', () => httpTransport.push('device', [])],
    ['the address of somebody', () => correctAccount('u-1', { email: 'mia@example.de' })],
    ['one’s own address', () => changeOwnAccount({ email: 'mia@example.de' })],
    ['the link to an address once more', () => sendAddressLink()],
    ['a new passkey', () => addPasskey('Telefon')],
    ['a push to try it', () => sendTestPush()],
  ])('is not given up: %s', async (_, ask) => {
    expect(await later(ask())).toBe('still waiting')
  })

  it('is not every change', async () => {
    expect(await later(setBlocked('u-1', true))).toBe('given up')
  })
})
