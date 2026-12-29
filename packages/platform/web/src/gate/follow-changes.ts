import type { Query, QueryClient } from '@tanstack/react-query'

import type { SyncClient } from '../sync/client.js'
import { isOtherAccount, isRefusedForGood, isUnauthenticated } from '../sync/transport.js'

/** How long a page in view waits before it asks again whether something changed, in milliseconds. */
export const asksAgainAfter = 10_000

/**
 * Whether what a query read may be read anew under whoever looks at it. Not a
 * form that holds what it read, which does not read anew when the window comes
 * back either, and not a text that is read once and kept.
 */
function mayFollow(query: Query): boolean {
  const asked =
    query.observers.length > 0
      ? query.observers.map((observer) => observer.options)
      : [query.options as { refetchOnWindowFocus?: unknown; staleTime?: unknown }]

  return asked.every(
    (options) => options.refetchOnWindowFocus !== false && options.staleTime !== Infinity,
  )
}

/**
 * Keeps an open page up with what others change (opengewerk#1460).
 *
 * An exchange ran at the start, after a change made here and when the network
 * came back, and nothing asked for one while a page simply stood open: the
 * photos of a phone reached the desk when somebody loaded the page again. Now a
 * page in view asks every few seconds how far the tenant has got, which costs
 * the server two rows, and only another answer than the last starts an
 * exchange and has the lists that come straight from the server read anew. A
 * page nobody sees asks nothing, and catches up when it comes back into view.
 *
 * Asking and not being told: a held connection would need every proxy in front
 * of an instance to leave it open. Returns the way to stop.
 */
export function followChanges(
  client: Pick<SyncClient, 'mark' | 'status' | 'synchronise'>,
  queries: QueryClient,
): () => void {
  let seen: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let turn = 0

  /** One look; false where asking again would get the same refusal. */
  const look = async (cameBack: boolean): Promise<boolean> => {
    const mine = turn
    let mark: string | null

    try {
      mark = await client.mark()
    } catch (error) {
      if (isUnauthenticated(error) || isOtherAccount(error)) {
        // The exchange meets the same refusal, and knows the way out of it.
        await client.synchronise()

        return false
      }

      return !isRefusedForGood(error)
    }

    if (mark === null || mine !== turn) {
      return mark !== null
    }

    const before = client.status()
    const changed = mark !== seen
    const old =
      before.lastSyncedAt === null || Date.now() - before.lastSyncedAt.getTime() >= asksAgainAfter

    // Answered again after nobody did: the browser does not always say that
    // the network is back, and never that the server is.
    if (changed || before.troubleKind === 'unreachable' || (cameBack && old)) {
      await client.synchronise()
    }

    // Asked before the exchange, so that what changes while it runs makes
    // another mark. One that brought nothing in is tried again at the next look;
    // a page of an older build never gets further, and only a reload helps it.
    const after = client.status()

    if (
      changed &&
      (after.lastSyncedAt !== before.lastSyncedAt || after.troubleKind === 'outdated')
    ) {
      seen = mark
      // Waited for, so that a list slower than the pause is not begun again
      // before it is through.
      await queries.invalidateQueries({ predicate: mayFollow })
    }

    return true
  }

  const start = (cameBack: boolean) => {
    clearTimeout(timer)

    if (document.visibilityState === 'hidden') {
      return
    }

    const mine = (turn += 1)

    void look(cameBack)
      .catch(() => true)
      .then((again) => {
        if (again && mine === turn) {
          next()
        }
      })
  }

  const next = () => {
    timer = setTimeout(() => {
      start(false)
    }, asksAgainAfter)
  }

  const viewed = () => {
    start(true)
  }

  document.addEventListener('visibilitychange', viewed)
  next()

  return () => {
    turn += 1
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', viewed)
  }
}
