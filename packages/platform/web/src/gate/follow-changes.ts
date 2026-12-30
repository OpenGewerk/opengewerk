import type { Query, QueryClient } from '@tanstack/react-query'

import { accountQuery } from '../session/queries.js'
import { isAttended } from '../sync/attended.js'
import type { SyncClient } from '../sync/client.js'
import { isOtherAccount, isRefusedForGood, isUnauthenticated } from '../sync/transport.js'

/** How long a page in view waits before it asks again whether something changed, in milliseconds. */
export const asksAgainAfter = 10_000

/** How long a line may stay silent before the page takes it for dead. The server speaks far more often. */
export const silentFor = 60_000

/** How long a page rests after a change it heard of, so that a long import does not keep it busy. */
export const restsFor = 3_000

/** The longest a page waits before it tries once more what failed again and again, in milliseconds. */
export const triesWithin = 5 * 60_000

/**
 * Whether what a query read may be read anew under whoever looks at it. Not a
 * form that holds what it read, which does not read anew when the window comes
 * back either, and not a text that is read once and kept. Nor who is signed
 * in: the server counts how often an address asks that, whatever the page
 * wants it for, and the exchange notices a session that has ended.
 */
function mayFollow(query: Query): boolean {
  const asked =
    query.observers.length > 0
      ? query.observers.map((observer) => observer.options)
      : [query.options as { refetchOnWindowFocus?: unknown; staleTime?: unknown }]

  return (
    query.queryKey[0] !== accountQuery.queryKey[0] &&
    asked.every(
      (options) => options.refetchOnWindowFocus !== false && options.staleTime !== Infinity,
    )
  )
}

/** Whether the last reading of a query failed in a way another one may not. */
function failed(query: Query): boolean {
  return query.state.status === 'error' && !isRefusedForGood(query.state.error)
}

/** Waits, and no longer than the page is in view. */
function pause(milliseconds: number, view: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (view.aborted) {
      resolve()

      return
    }

    const over = () => {
      clearTimeout(timer)
      view.removeEventListener('abort', over)
      resolve()
    }
    const timer = setTimeout(over, milliseconds)

    view.addEventListener('abort', over)
  })
}

/**
 * Keeps an open page up with what others change (opengewerk#1460).
 *
 * An exchange ran at the start, after a change made here and when the network
 * came back, and nothing asked for one while a page simply stood open: the
 * photos of a phone reached the desk when somebody loaded the page again.
 *
 * Now a page in view holds a line to the server, which says at once how far
 * the tenant has got (`SyncClient.listen`). Where none stands, because a proxy
 * in front of the instance does not let it through or the server is starting
 * again, the page asks for the same every few seconds (`SyncClient.mark`), and
 * tries the line once more after a while. Only another answer than the last
 * starts an exchange and has the lists that come straight from the server read
 * anew. A page nobody sees does neither, and catches up when it comes back into
 * view.
 *
 * Whoever may not exchange holds nothing on the device, and reads each list from
 * the server, which may write down every answer it gives them. For them the
 * lists alone are read anew, and only while somebody is at the page: what is
 * written down is what somebody was shown.
 *
 * Returns the way to stop.
 */
export function followChanges(
  client: Pick<SyncClient, 'listen' | 'mark' | 'status' | 'synchronise'>,
  queries: QueryClient,
  { exchanges = true }: { readonly exchanges?: boolean } = {},
): () => void {
  let seen: string | null = null
  let view: AbortController | null = null
  /** From when on an exchange whose trouble passes by itself is tried again, and how long after the next one. */
  let triesFrom = 0
  let triesAfter = asksAgainAfter
  /** The last exchange brought nothing in, over a trouble that passes; and what was in by then. */
  let stuck = false
  let stuckAt: Date | null = null
  /** One mark after the other, whichever way it came. */
  let taking: Promise<unknown> = Promise.resolve()

  /**
   * Has the lists read anew that come straight from the server. Waited for, so
   * that one slower than the pause is not begun again before it is through.
   * Without a change only those whose reading failed: the screen would go on
   * showing what it read before.
   */
  const readAnew = async (changed: boolean): Promise<void> => {
    if (changed) {
      await queries.invalidateQueries({ predicate: mayFollow })
    } else {
      await queries.refetchQueries(
        { type: 'active', predicate: (query) => mayFollow(query) && failed(query) },
        { cancelRefetch: false },
      )
    }
  }

  /** What another mark than the last asks for. */
  const take = async (mark: string, cameBack: boolean, inView: AbortSignal): Promise<void> => {
    if (inView.aborted) {
      return
    }

    const changed = mark !== seen

    if (!exchanges) {
      if (isAttended()) {
        seen = mark
        await readAnew(changed)
      }

      return
    }

    const before = client.status()
    const old =
      before.lastSyncedAt === null || Date.now() - before.lastSyncedAt.getTime() >= asksAgainAfter

    // Over, whichever exchange got through: the next trouble starts anew.
    if (before.lastSyncedAt !== stuckAt) {
      stuck = false
    }

    if (!before.passes) {
      triesFrom = 0
      triesAfter = asksAgainAfter
      stuck = false
    }

    const due = before.passes && Date.now() >= triesFrom

    // Answered again after nobody did, or the server could not just then: the
    // browser does not always say that the network is back, and never that the
    // server is.
    if ((changed && !stuck) || due || (cameBack && old)) {
      // A file the server did not take goes again after a while, and not with
      // every change somebody else makes meanwhile.
      await client.synchronise({ files: due ? 'again' : 'new' })

      // Less and less often, where the trouble stays: a file the scanner cannot
      // check would otherwise go out from a phone every few seconds.
      if (client.status().passes && (due || !before.passes)) {
        triesFrom = Date.now() + triesAfter
        triesAfter = Math.min(triesAfter * 2, triesWithin)
      }
    }

    // Out of view by now, or stopped: the look that comes next does the rest.
    if (inView.aborted) {
      return
    }

    // The mark is from before the exchange, so that what changes while it runs
    // makes another. One that brought nothing in is tried again at the next word;
    // a page of an older build, or somebody without the right any more, never gets
    // further, and their lists are read anew all the same.
    const after = client.status()
    const through = after.lastSyncedAt !== before.lastSyncedAt || !after.passes

    if (changed && through) {
      seen = mark
    }

    stuck = after.passes && !through && (stuck || changed || due)
    stuckAt = after.lastSyncedAt

    await readAnew(changed && through)
  }

  const takeInTurn = (mark: string, cameBack: boolean, inView: AbortSignal): Promise<void> => {
    const taken = taking.then(() => take(mark, cameBack, inView))

    taking = taken.catch(() => undefined)

    return taken
  }

  /** One question: whether it was answered, and if not, whether asking again may help. */
  const ask = async (
    cameBack: boolean,
    inView: AbortSignal,
  ): Promise<'answered' | 'later' | 'never'> => {
    let mark: string | null

    try {
      mark = await client.mark()
    } catch (error) {
      if (inView.aborted) {
        return 'never'
      }

      if (isUnauthenticated(error) || isOtherAccount(error)) {
        // The exchange meets the same refusal, and knows the way out of it.
        await client.synchronise()

        return 'never'
      }

      return isRefusedForGood(error) ? 'never' : 'later'
    }

    if (mark === null) {
      return 'never'
    }

    await takeInTurn(mark, cameBack, inView).catch(() => undefined)

    return 'answered'
  }

  /** Holds a line as long as the page is in view, and says through `stands` whether one does. */
  const holdLine = async (
    inView: AbortSignal,
    stands: (standing: boolean) => void,
  ): Promise<void> => {
    let latest: string | null = null
    let working = false
    let wait = asksAgainAfter

    // The last word counts: what was said while the page worked is in it.
    const work = async () => {
      working = true

      while (latest !== null && !inView.aborted) {
        const mark = latest

        latest = null
        await takeInTurn(mark, false, inView).catch(() => undefined)
        await pause(restsFor, inView)
      }

      working = false
    }

    while (!inView.aborted) {
      const line = new AbortController()
      const drop = () => {
        line.abort()
      }
      let silence = setTimeout(drop, silentFor)

      inView.addEventListener('abort', drop)

      try {
        const listened = await client.listen((mark) => {
          clearTimeout(silence)
          silence = setTimeout(drop, silentFor)
          wait = asksAgainAfter
          stands(true)
          latest = mark

          if (!working) {
            void work()
          }
        }, line.signal)

        if (!listened) {
          return
        }
      } catch (error) {
        // The question every few seconds meets the same refusal, and answers it.
        if (isRefusedForGood(error)) {
          return
        }
      } finally {
        clearTimeout(silence)
        inView.removeEventListener('abort', drop)
        stands(false)
      }

      await pause(wait, inView)
      wait = Math.min(wait * 2, triesWithin)
    }
  }

  const follow = async (cameBack: boolean, inView: AbortSignal): Promise<void> => {
    let standing = false
    let back = cameBack

    // A page that just opened has read everything; there is no hurry.
    if (!cameBack) {
      await pause(asksAgainAfter, inView)
    }

    void holdLine(inView, (stands) => {
      standing = stands
    })

    while (!inView.aborted) {
      if (!standing || back) {
        const asked = await ask(back, inView)

        if (asked === 'never') {
          return
        }

        // Without an answer it is still on its way back.
        back &&= asked === 'later'
      }

      await pause(asksAgainAfter, inView)
    }
  }

  const begin = (cameBack: boolean) => {
    view?.abort()
    view = null

    if (document.visibilityState !== 'hidden') {
      view = new AbortController()
      void follow(cameBack, view.signal)
    }
  }

  const viewed = () => {
    begin(true)
  }

  document.addEventListener('visibilitychange', viewed)
  begin(false)

  return () => {
    view?.abort()
    document.removeEventListener('visibilitychange', viewed)
  }
}
