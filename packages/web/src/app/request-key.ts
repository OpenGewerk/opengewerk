import { useState } from 'react'
import { uuidv7 } from 'uuidv7'

/**
 * The keys of requests that got no answer, by what they were for. Kept past
 * the form that sent them: the request may still be on its way when somebody
 * closes the form and opens it again, and a new key would record the same
 * money twice. Until the page is loaded again, and never on the disk.
 */
const unanswered = new Map<string, string>()

/**
 * The key a form sends with a write of money, so that the same request sent
 * again is recorded once (#327). One that got no answer passes its key on to
 * the next form for the same thing: entered alike it finds what the first one
 * wrote, entered otherwise the server refuses it and says to load the page.
 */
export function useRequestKey(what: string): {
  readonly key: string
  /** No answer came; whether it was recorded is open. */
  readonly lost: () => void
  /** The server said yes, or no to exactly what had got no answer. */
  readonly settled: () => void
} {
  const [key, setKey] = useState(() => unanswered.get(what) ?? uuidv7())

  return {
    key,
    lost: () => {
      unanswered.set(what, key)
    },
    settled: () => {
      unanswered.delete(what)
      setKey(uuidv7())
    },
  }
}
