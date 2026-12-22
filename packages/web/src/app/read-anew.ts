import type { QueryClient, QueryKey } from '@tanstack/react-query'

/**
 * Has what is asked under these keys read anew, and waits until it is.
 *
 * Without a connection the library calls that done at once, with nothing read:
 * the answer comes when the connection is back. A form that is locked until it
 * shows what stands would open again over the old values. It also ends where
 * the reading failed for good: the query says so, and the screen shows that in
 * place of the form.
 */
export async function readAnew(queries: QueryClient, ...keys: readonly QueryKey[]): Promise<void> {
  const cache = queries.getQueryCache()
  const reading = () =>
    keys.some((queryKey) =>
      cache.findAll({ queryKey }).some((query) => query.state.fetchStatus !== 'idle'),
    )

  await Promise.all(keys.map((queryKey) => queries.invalidateQueries({ queryKey })))

  if (reading()) {
    await new Promise<void>((resolve) => {
      const stop = cache.subscribe(() => {
        if (!reading()) {
          stop()
          resolve()
        }
      })
    })
  }
}
