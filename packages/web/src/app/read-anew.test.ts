import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, describe, expect, it } from 'vitest'

import { readAnew } from './read-anew.js'

const key = ['settings']
let client: QueryClient
let answer: () => Promise<string>

/** Asks for the settings, as a screen does, until what comes back is called. */
function looking(enabled = true) {
  return new QueryObserver(client, {
    queryKey: key,
    queryFn: () => answer(),
    retry: false,
    enabled,
  }).subscribe(() => {})
}

async function begun(enabled = true) {
  client = new QueryClient()
  answer = () => Promise.resolve('before')
  await client.fetchQuery({ queryKey: key, queryFn: () => answer(), retry: false })

  const leave = looking(enabled)
  const done = { yes: false }

  return {
    leave,
    done,
    start: () => {
      void readAnew(client, key).then(() => {
        done.yes = true
      })

      return moment()
    },
  }
}

const moment = () => new Promise((resolve) => setTimeout(resolve, 20))

afterEach(() => {
  client.clear()
})

describe('reading anew', () => {
  it('goes on past a failure, until it is read', async () => {
    const { start, done } = await begun()

    answer = () => Promise.reject(new Error('not now'))
    await start()
    expect(client.getQueryState(key)?.status).toBe('error')
    expect(done.yes).toBe(false)

    let say: (text: string) => void = () => {}

    answer = () =>
      new Promise((resolve) => {
        say = resolve
      })

    const read = client.refetchQueries({ queryKey: key })

    // Asked again is not read yet.
    await moment()
    expect(client.getQueryState(key)?.fetchStatus).toBe('fetching')
    expect(done.yes).toBe(false)
    say('after')
    await read
    await moment()
    expect(done.yes).toBe(true)
    expect(client.getQueryData(key)).toBe('after')
  })

  it('ends once nobody looks at it any more', async () => {
    const { start, done, leave } = await begun()

    answer = () => Promise.reject(new Error('not now'))
    await start()
    expect(done.yes).toBe(false)
    leave()
    await moment()
    expect(done.yes).toBe(true)
  })

  it('does not wait for what is only kept, or not asked for', async () => {
    const { start, done } = await begun(false)

    await start()
    expect(done.yes).toBe(true)
  })
})
