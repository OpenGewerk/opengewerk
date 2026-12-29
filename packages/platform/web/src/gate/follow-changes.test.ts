import { QueryClient, QueryObserver, type QueryObserverOptions } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SyncSnapshot } from '../sync/client.js'
import { RequestRefused } from '../sync/transport.js'
import { asksAgainAfter, followChanges } from './follow-changes.js'

/**
 * A page that stands open shows what others change (opengewerk#1460): photos
 * taken on a phone reached the desk only when somebody loaded the page again.
 */

/** A sync client as far as following asks it, over a server that counts what it is asked. */
function standIn() {
  const server = {
    mark: '1.1' as string | null,
    /** Set to fail the next questions instead of answering them. */
    failsWith: null as Error | null,
    /** Whether an exchange gets through. */
    exchanges: true,
    asked: 0,
    synchronised: 0,
  }
  let status = {
    lastSyncedAt: new Date(),
    trouble: null,
    troubleKind: null,
  } as unknown as SyncSnapshot

  return {
    server,
    says: (over: Partial<SyncSnapshot>) => {
      status = { ...status, ...over }
    },
    client: {
      mark: () => {
        server.asked += 1

        return server.failsWith ? Promise.reject(server.failsWith) : Promise.resolve(server.mark)
      },
      status: () => status,
      synchronise: () => {
        server.synchronised += 1

        if (server.exchanges) {
          status = { ...status, lastSyncedAt: new Date(), trouble: null, troubleKind: null }
        }

        return Promise.resolve()
      },
    },
  }
}

let inView = true
let queries: QueryClient
let stop: () => void

function show(visible: boolean) {
  inView = visible
  document.dispatchEvent(new Event('visibilitychange'))
}

/** Lets one pause go by, and what it starts settle. */
const pause = () => vi.advanceTimersByTimeAsync(asksAgainAfter)

/** A list a screen shows, and how often it was read. */
function shown(key: string, options: Partial<QueryObserverOptions> = {}) {
  const read = vi.fn(() => Promise.resolve(key))
  const observer = new QueryObserver(queries, { queryKey: [key], queryFn: read, ...options })

  observer.subscribe(() => undefined)

  return read
}

beforeEach(() => {
  vi.useFakeTimers()
  inView = true
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
    inView ? 'visible' : 'hidden',
  )
  queries = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } })
  stop = () => undefined
})

afterEach(() => {
  stop()
  queries.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a page that stands open', () => {
  it('brings in what somebody else changed, and asks for nothing while nothing did', async () => {
    const { client, server } = standIn()

    stop = followChanges(client, queries)
    // The first look cannot know what changed since the page opened.
    await pause()
    expect(server.synchronised).toBe(1)

    await pause()
    await pause()
    expect(server.asked).toBe(3)
    expect(server.synchronised).toBe(1)

    server.mark = '2.2'
    await pause()
    expect(server.synchronised).toBe(2)
  })

  it('reads the lists that come straight from the server anew, but no form and no kept text', async () => {
    const { client, server } = standIn()
    const list = shown('list')
    const form = shown('form', { refetchOnWindowFocus: false })
    const kept = shown('kept', { staleTime: Infinity })

    stop = followChanges(client, queries)
    await pause()

    const before = [list, form, kept].map((read) => read.mock.calls.length)

    await pause()
    expect(list).toHaveBeenCalledTimes(before[0] ?? 0)

    server.mark = '1.2'
    await pause()
    expect(list).toHaveBeenCalledTimes((before[0] ?? 0) + 1)
    expect(form).toHaveBeenCalledTimes(before[1] ?? 0)
    expect(kept).toHaveBeenCalledTimes(before[2] ?? 0)
    expect(form).toHaveBeenCalledTimes(1)
    expect(kept).toHaveBeenCalledTimes(1)
  })

  it('has a list nobody looks at right now read anew when somebody opens it', async () => {
    const { client, server } = standIn()

    stop = followChanges(client, queries)
    await pause()
    await queries.fetchQuery({ queryKey: ['elsewhere'], queryFn: () => 'before' })

    server.mark = '1.2'
    await pause()

    expect(queries.getQueryState(['elsewhere'])?.isInvalidated).toBe(true)
  })

  it('asks nothing while nobody sees it, and catches up as soon as it is back', async () => {
    const { client, server } = standIn()

    stop = followChanges(client, queries)
    await pause()
    show(false)
    server.mark = '2.2'
    await pause()
    await pause()
    expect(server.asked).toBe(1)

    show(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(server.asked).toBe(2)
    expect(server.synchronised).toBe(2)
  })

  it('exchanges when it comes back after a while, also without a change: the rights may be others', async () => {
    const { client, server } = standIn()

    stop = followChanges(client, queries)
    await pause()
    show(false)
    show(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(server.synchronised).toBe(1)

    show(false)
    await pause()
    show(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(server.synchronised).toBe(2)
  })

  it('goes on after a missing connection, and exchanges once the server answers again', async () => {
    const { client, server, says } = standIn()

    stop = followChanges(client, queries)
    await pause()
    server.failsWith = new TypeError('Failed to fetch')
    says({ trouble: 'Keine Verbindung.', troubleKind: 'unreachable' })
    await pause()
    await pause()
    expect(server.asked).toBe(3)
    expect(server.synchronised).toBe(1)

    server.failsWith = null
    await pause()
    expect(server.synchronised).toBe(2)
  })

  it('tries a change again whose exchange did not get through', async () => {
    const { client, server } = standIn()

    stop = followChanges(client, queries)
    await pause()
    server.mark = '2.2'
    server.exchanges = false
    await pause()
    await pause()
    expect(server.synchronised).toBe(3)

    server.exchanges = true
    await pause()
    await pause()
    expect(server.synchronised).toBe(4)
  })

  it('leaves the way out of an expired session to the exchange, and does not ask on', async () => {
    const { client, server } = standIn()

    server.failsWith = new RequestRefused(401, 'Nicht angemeldet.')
    stop = followChanges(client, queries)
    await pause()
    await pause()

    expect(server.synchronised).toBe(1)
    expect(server.asked).toBe(1)
  })

  it('does not ask on where the right to exchange is missing', async () => {
    const { client, server } = standIn()

    server.failsWith = new RequestRefused(403, 'Dafür fehlt das Recht.')
    stop = followChanges(client, queries)
    await pause()
    await pause()

    expect(server.synchronised).toBe(0)
    expect(server.asked).toBe(1)
  })

  it('stops when its client does', async () => {
    const { client, server } = standIn()

    stop = followChanges(client, queries)
    stop()
    await pause()
    show(true)
    await pause()

    expect(server.asked).toBe(0)
  })
})
