import { accountTurn, stillTurn } from '@opengewerk/platform-web/sync'
import { useState, useSyncExternalStore } from 'react'
import { uuidv7 } from 'uuidv7'

/** What a form sent to write money: with a key, under which the server writes it once (#327). */
interface Keyed {
  readonly key: string
}

interface Sent {
  readonly body: Keyed
  /** The account it was sent for; the next one on this page sees none of it. */
  readonly turn: number
}

/**
 * The requests no answer came for yet, by what they were for: on their way, or
 * lost. Kept past the form that sent them, since it can be left while a
 * request still runs, and entered anew the same money would be written twice.
 * In the memory of the page and nowhere else.
 */
const sent = new Map<string, Sent>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function put(what: string, entry: Sent | null): void {
  if (entry === null) {
    sent.delete(what)
  } else {
    sent.set(what, entry)
  }

  for (const listener of listeners) {
    listener()
  }
}

/**
 * One form's write of money. It draws a key of its own, and where a form
 * before it sent something for the same that nobody answered, it says what
 * that was (`earlier`) and asks, rather than taking the key over unseen: sent
 * again it is the same booking, and a second one with the same amount is
 * another.
 */
export function useMoneyRequest<Body extends Keyed>(
  what: string,
): {
  readonly key: string
  readonly earlier: Body | null
  /** Before it goes out, so that a form left while it runs leaves it behind. */
  readonly sending: (body: Body) => void
  /** The server said yes or no to it. Takes away this one and no other. */
  readonly answered: (body: Body) => void
  /** Somebody looked and begins another booking. */
  readonly forget: () => void
} {
  const [key, setKey] = useState(uuidv7)
  const entry = useSyncExternalStore(subscribe, () => sent.get(what))

  return {
    key,
    earlier:
      entry !== undefined && entry.body.key !== key && stillTurn(entry.turn)
        ? (entry.body as Body)
        : null,
    sending: (body) => {
      put(what, { body, turn: accountTurn() })
    },
    answered: (body) => {
      if (sent.get(what)?.body.key === body.key) {
        put(what, null)
      }

      setKey((before) => (before === body.key ? uuidv7() : before))
    },
    forget: () => {
      put(what, null)
    },
  }
}

/** Every request is forgotten: between two tests, which share this module as two pages never do. */
export function clearMoneyRequests(): void {
  sent.clear()
}
