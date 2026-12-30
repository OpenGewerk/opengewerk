import { QueryClient, QueryObserver, type QueryObserverOptions } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { attendedFor, watchAttendance } from '../sync/attended.js'
import type { FilesToSend, SyncSnapshot } from '../sync/client.js'
import { RequestRefused } from '../sync/transport.js'
import { accountQuery } from '../session/queries.js'
import {
  asksAgainAfter,
  followChanges,
  restsFor,
  silentFor,
  triesWithin,
} from './follow-changes.js'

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
    /** Which files each exchange was to send. */
    files: [] as (FilesToSend | undefined)[],
  }
  let status = {
    lastSyncedAt: new Date(),
    trouble: null,
    troubleKind: null,
    passes: false,
  } as unknown as SyncSnapshot

  return {
    server,
    says: (over: Partial<SyncSnapshot>) => {
      status = { ...status, ...over }
    },
    client: {
      /** No line, as behind a proxy that lets none through, until a test gives one. */
      listen: (_heard: (mark: string) => void, _signal: AbortSignal): Promise<boolean> =>
        Promise.resolve(false),
      mark: () => {
        server.asked += 1

        return server.failsWith ? Promise.reject(server.failsWith) : Promise.resolve(server.mark)
      },
      status: () => status,
      synchronise: ({ files }: { readonly files?: FilesToSend } = {}) => {
        server.synchronised += 1
        server.files.push(files)

        if (server.exchanges) {
          status = {
            ...status,
            lastSyncedAt: new Date(),
            trouble: null,
            troubleKind: null,
            passes: false,
          }
        } else {
          status = {
            ...status,
            trouble: 'Keine Verbindung.',
            troubleKind: 'unreachable',
            passes: true,
          }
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

  it('starts nothing more for a question that was on its way when it went out of view', async () => {
    const { client, server } = standIn()
    let answer: (mark: string) => void = () => undefined

    stop = followChanges(client, queries)
    await pause()
    vi.spyOn(client, 'mark').mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    await pause()
    show(false)
    answer('2.2')
    await vi.advanceTimersByTimeAsync(0)

    expect(server.synchronised).toBe(1)
  })

  it('reads no list anew once it went out of view during the exchange, and does when it is back', async () => {
    const { client, server } = standIn()
    const list = shown('list')

    stop = followChanges(client, queries)
    await pause()

    const before = list.mock.calls.length
    const synchronise = client.synchronise

    vi.spyOn(client, 'synchronise').mockImplementationOnce(() => {
      show(false)

      return synchronise()
    })
    server.mark = '2.2'
    await pause()
    expect(server.synchronised).toBe(2)
    expect(list).toHaveBeenCalledTimes(before)

    show(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(list).toHaveBeenCalledTimes(before + 1)
  })

  it('asks again for a list whose reading failed, also without another change, but not after a refusal', async () => {
    const { client, server } = standIn()
    const list = shown('list')
    const refused = shown('refused')

    stop = followChanges(client, queries)
    await pause()

    const before = [list, refused].map((read) => read.mock.calls.length)

    list.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    refused.mockRejectedValueOnce(new RequestRefused(404, 'Das gibt es hier nicht mehr.'))
    server.mark = '1.2'
    await pause()
    expect(queries.getQueryState(['list'])?.status).toBe('error')

    await pause()
    await pause()
    expect(queries.getQueryState(['list'])?.status).toBe('success')
    expect(list).toHaveBeenCalledTimes((before[0] ?? 0) + 2)
    expect(refused).toHaveBeenCalledTimes((before[1] ?? 0) + 1)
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

  it('exchanges after it came back also where the first question then gets no answer', async () => {
    const { client, server } = standIn()

    stop = followChanges(client, queries)
    await pause()
    show(false)
    await pause()
    server.failsWith = new TypeError('Failed to fetch')
    show(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(server.synchronised).toBe(1)

    server.failsWith = null
    await pause()
    expect(server.synchronised).toBe(2)
    await pause()
    expect(server.synchronised).toBe(2)
  })

  it('goes on after a missing connection, and exchanges once the server answers again', async () => {
    const { client, server, says } = standIn()

    stop = followChanges(client, queries)
    await pause()
    server.failsWith = new TypeError('Failed to fetch')
    says({ trouble: 'Keine Verbindung.', troubleKind: 'unreachable', passes: true })
    await pause()
    await pause()
    expect(server.asked).toBe(3)
    expect(server.synchronised).toBe(1)

    server.failsWith = null
    await pause()
    expect(server.synchronised).toBe(2)
  })

  it('tries less and less often what fails again and again, and starts anew once it got through', async () => {
    const { client, server, says } = standIn()
    const fails = () =>
      vi.spyOn(client, 'synchronise').mockImplementation(() => {
        server.synchronised += 1
        says({
          lastSyncedAt: new Date(),
          trouble: 'Der Scanner startet.',
          troubleKind: 'exchange_refused',
          passes: true,
        })

        return Promise.resolve()
      })
    let failing = fails()

    stop = followChanges(client, queries)
    await pause()
    expect(server.synchronised).toBe(1)

    // After ten seconds, twenty more and forty more, and not every ten.
    await vi.advanceTimersByTimeAsync(8 * asksAgainAfter)
    expect(server.synchronised).toBe(4)

    failing.mockRestore()
    await vi.advanceTimersByTimeAsync(triesWithin)
    expect(client.status().passes).toBe(false)

    const through = server.synchronised

    await vi.advanceTimersByTimeAsync(triesWithin)
    expect(server.synchronised).toBe(through)

    // Another trouble, met by an exchange of the person's own.
    failing = fails()
    await client.synchronise()
    await vi.advanceTimersByTimeAsync(4 * asksAgainAfter)
    expect(server.synchronised).toBeGreaterThanOrEqual(through + 3)
    failing.mockRestore()
  })

  it('sends a file the server did not take again only after a while, and not with every change', async () => {
    const { client, server, says } = standIn()
    const exchange = client.synchronise.bind(client)

    vi.spyOn(client, 'synchronise').mockImplementation(async (options) => {
      await exchange(options)
      says({ trouble: 'Der Scanner startet.', troubleKind: 'exchange_refused', passes: true })
    })
    stop = followChanges(client, queries)

    // Somebody changes something before every question.
    for (let change = 1; change <= 8; change += 1) {
      server.mark = `${String(change)}.1`
      await pause()
    }

    // The first round, then after ten seconds, twenty more and forty more.
    expect(server.files).toEqual(['new', 'again', 'new', 'again', 'new', 'new', 'new', 'again'])
  })

  it('reads the lists anew for somebody who may not exchange any more, and does not ask again and again', async () => {
    const { client, server, says } = standIn()
    const list = shown('list')

    vi.spyOn(client, 'synchronise').mockImplementation(() => {
      server.synchronised += 1
      says({ trouble: 'Dafür fehlt das Recht.', troubleKind: 'exchange_refused', passes: false })

      return Promise.resolve()
    })
    stop = followChanges(client, queries)
    await pause()

    const read = list.mock.calls.length

    server.mark = '2.1'
    await pause()
    expect(list).toHaveBeenCalledTimes(read + 1)

    const asked = server.synchronised

    await pause()
    await pause()
    expect(server.synchronised).toBe(asked)
  })

  it('waits longer and longer for a server that answers the question and takes no exchange', async () => {
    const { client, server, says } = standIn()

    server.exchanges = false
    vi.spyOn(client, 'synchronise').mockImplementation(() => {
      server.synchronised += 1
      says({ trouble: 'Keine Verbindung.', troubleKind: 'unreachable', passes: true })

      return Promise.resolve()
    })
    stop = followChanges(client, queries)

    for (let change = 1; change <= 8; change += 1) {
      server.mark = `${String(change)}.1`
      await pause()
    }

    expect(server.synchronised).toBe(4)

    // An exchange of the person's own gets through: the page follows at once again.
    says({ lastSyncedAt: new Date(), trouble: null, troubleKind: null, passes: false })
    server.mark = '9.1'
    await pause()
    expect(server.synchronised).toBe(5)

    // As well where the server did not take a file in it.
    says({ lastSyncedAt: new Date(), troubleKind: 'exchange_refused', passes: true })
    server.mark = '10.1'
    await pause()
    expect(server.synchronised).toBe(6)
    says({ lastSyncedAt: new Date() })
    server.mark = '11.1'
    await pause()
    expect(server.synchronised).toBe(7)
  })

  it('does not ask who is signed in for every change: the server counts that by the address', async () => {
    const { client, server } = standIn()
    const account = vi.fn(() => Promise.resolve(null))
    const observer = new QueryObserver(queries, {
      ...accountQuery,
      queryFn: account,
    })
    const leave = observer.subscribe(() => undefined)

    stop = followChanges(client, queries)
    await pause()
    server.mark = '2.2'
    await pause()
    server.mark = '3.3'
    await pause()

    expect(server.synchronised).toBe(3)
    expect(account).toHaveBeenCalledTimes(1)
    leave()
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

  /** The tax adviser of a tenant: every answer to them is written down. */
  it('reads the lists of somebody who may not exchange anew, and only while they are at the page', async () => {
    const stopWatching = watchAttendance()

    try {
      const { client, server } = standIn()
      const list = shown('list')

      stop = followChanges(client, queries, { exchanges: false })
      await pause()

      const before = list.mock.calls.length

      await pause()
      expect(list).toHaveBeenCalledTimes(before)

      server.mark = '1.2'
      await pause()
      expect(list).toHaveBeenCalledTimes(before + 1)

      await vi.advanceTimersByTimeAsync(attendedFor)
      server.mark = '1.3'
      await pause()
      expect(list).toHaveBeenCalledTimes(before + 1)

      document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      await pause()
      expect(list).toHaveBeenCalledTimes(before + 2)
      expect(server.synchronised).toBe(0)
    } finally {
      stopWatching()
    }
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

/** The line over which the server says at once that something changed. */
describe('a page that holds a line', () => {
  /** A client whose lines a test speaks on and ends. */
  function onTheLine() {
    const standing = standIn()
    const lines: {
      readonly say: (mark: string) => void
      readonly end: (error?: Error) => void
      readonly signal: AbortSignal
    }[] = []

    return {
      ...standing,
      lines,
      client: {
        ...standing.client,
        listen: (heard: (mark: string) => void, signal: AbortSignal) =>
          new Promise<boolean>((resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(new DOMException('dropped', 'AbortError'))
            })
            lines.push({
              say: heard,
              signal,
              end: (error) => {
                if (error) {
                  reject(error)
                } else {
                  resolve(true)
                }
              },
            })
          }),
      },
    }
  }

  const settle = () => vi.advanceTimersByTimeAsync(0)

  it('brings a change in at once, and does not ask as well', async () => {
    const { client, server, lines } = onTheLine()

    stop = followChanges(client, queries)
    await pause()
    lines[0]?.say('1.1')
    await vi.advanceTimersByTimeAsync(restsFor)
    expect(server.asked).toBe(1)
    expect(server.synchronised).toBe(1)

    lines[0]?.say('2.2')
    await settle()
    expect(server.synchronised).toBe(2)

    await pause()
    await pause()
    expect(server.asked).toBe(1)
  })

  it('asks again as before once the line ends, and tries another', async () => {
    const { client, server, lines } = onTheLine()

    stop = followChanges(client, queries)
    await pause()
    lines[0]?.say('1.1')
    await settle()
    lines[0]?.end()
    server.mark = '2.2'
    await pause()

    expect(server.asked).toBe(2)
    expect(server.synchronised).toBe(2)
    expect(lines).toHaveLength(2)
  })

  it('goes on asking where a line stands and nothing comes through it, and drops it', async () => {
    const { client, server, lines } = onTheLine()

    stop = followChanges(client, queries)
    await pause()
    server.mark = '2.2'
    await pause()
    expect(server.synchronised).toBe(2)
    expect(lines[0]?.signal.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(silentFor)
    expect(lines[0]?.signal.aborted).toBe(true)
  })

  it('keeps a line the server speaks on, also when nothing changes', async () => {
    const { client, lines } = onTheLine()

    stop = followChanges(client, queries)
    await pause()

    for (let word = 0; word < 6; word += 1) {
      lines[0]?.say('1.1')
      await vi.advanceTimersByTimeAsync(silentFor / 2)
    }

    expect(lines[0]?.signal.aborted).toBe(false)
    expect(lines).toHaveLength(1)
  })

  it('waits longer each time before it tries a line that never stands', async () => {
    const { client, lines } = onTheLine()

    stop = followChanges(client, queries)
    await pause()
    lines[0]?.end(new TypeError('Failed to fetch'))
    await pause()
    expect(lines).toHaveLength(2)

    lines[1]?.end(new TypeError('Failed to fetch'))
    await pause()
    expect(lines).toHaveLength(2)
    await pause()
    expect(lines).toHaveLength(3)
  })

  it('does not try again where the server refuses a line for good', async () => {
    const { client, lines, server } = onTheLine()

    stop = followChanges(client, queries)
    await pause()
    lines[0]?.end(new RequestRefused(404, 'Das gibt es hier nicht mehr.'))
    await vi.advanceTimersByTimeAsync(10 * asksAgainAfter)

    expect(lines).toHaveLength(1)
    expect(server.asked).toBeGreaterThan(5)
  })

  it('rests between two changes, and takes what was said meanwhile together', async () => {
    const { client, server, lines } = onTheLine()

    stop = followChanges(client, queries)
    await pause()
    lines[0]?.say('2.2')
    await settle()
    expect(server.synchronised).toBe(2)

    for (const mark of ['3.3', '4.4', '5.5']) {
      lines[0]?.say(mark)
      await settle()
    }

    expect(server.synchronised).toBe(2)
    await vi.advanceTimersByTimeAsync(2 * restsFor)
    expect(server.synchronised).toBe(3)
  })

  it('lets go of the line when nobody sees the page, and when it stops', async () => {
    const { client, lines } = onTheLine()

    stop = followChanges(client, queries)
    await pause()
    show(false)
    expect(lines[0]?.signal.aborted).toBe(true)

    show(true)
    await settle()
    expect(lines).toHaveLength(2)

    stop()
    expect(lines[1]?.signal.aborted).toBe(true)
  })
})
