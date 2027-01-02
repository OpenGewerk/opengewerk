import {
  notifyManager,
  partialMatchKey,
  type Query,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query'

import { isRefusedForGood } from '../sync/transport.js'

/**
 * Has what is asked under `own` read anew, and waits until it is. What the change
 * touches `beside` it is read anew as well, and nobody waits for that: where only
 * a number in the navigation does not come, a form that shows its own state would
 * stay locked, with no word on why (opengewerk#1365). `beside` may name a key that
 * `own` is part of.
 *
 * Without a connection the library calls that done at once, with nothing read,
 * and as well where the reading failed. A form that is locked until it shows
 * what stands would open again over the old values. So neither ends the wait
 * here, on purpose: it goes on until a later reading succeeds, and the page
 * offers one. What nobody looks at any more is not waited for.
 *
 * What is on its way already was asked before the change, and may bring the old
 * values. The library stops it only where it has read something before, so it is
 * stopped here in any case.
 */
export async function readAnew(
  queries: QueryClient,
  own: QueryKey,
  ...beside: readonly QueryKey[]
): Promise<void> {
  const cache = queries.getQueryCache()
  const waiting = () =>
    cache.findAll({ queryKey: own, type: 'active' }).some((query) => query.state.isInvalidated)

  for (const queryKey of beside) {
    const filters = {
      queryKey,
      predicate: (query: Query) => !partialMatchKey(query.queryKey, own),
    }

    void queries.cancelQueries(filters).then(() => queries.invalidateQueries(filters))
  }

  await queries.cancelQueries({ queryKey: own })
  // Not waited for by itself: it would hold on to what nobody looks at any more.
  void queries.invalidateQueries({ queryKey: own })

  if (waiting()) {
    await new Promise<void>((resolve) => {
      const stop = cache.subscribe(() => {
        if (!waiting()) {
          stop()
          resolve()
        }
      })
    })
  }

  // In line behind whoever looks, who is told what was read the same way: a form
  // that opened before would show the old state once more.
  await new Promise<void>((resolve) => {
    notifyManager.schedule(resolve)
  })
}

/**
 * Reads anew what a save was about that failed without an answer: it may have
 * come through all the same (opengewerk#1522). A form goes by what was read
 * when it says that there is nothing to save. Set back to what stood there
 * before, it would say so, and the server would keep what nobody wants any
 * more. A refusal changed nothing, and nothing is read. `beside` is what the
 * change touches as well, read anew as `readAnew` does.
 */
export async function readWhereLost(
  queries: QueryClient,
  error: unknown,
  own: QueryKey,
  ...beside: readonly QueryKey[]
): Promise<void> {
  if (!isRefusedForGood(error)) {
    await readAnew(queries, own, ...beside)
  }
}
