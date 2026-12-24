import type { QueryClient, QueryKey } from '@tanstack/react-query'

/**
 * Has what is asked under these keys read anew, and waits until it is.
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
export async function readAnew(queries: QueryClient, ...keys: readonly QueryKey[]): Promise<void> {
  const cache = queries.getQueryCache()
  const waiting = () =>
    keys.some((queryKey) =>
      cache.findAll({ queryKey, type: 'active' }).some((query) => query.state.isInvalidated),
    )

  await Promise.all(keys.map((queryKey) => queries.cancelQueries({ queryKey })))
  await Promise.all(keys.map((queryKey) => queries.invalidateQueries({ queryKey })))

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
}
