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

  it('takes no answer asked for before, also where nothing was read yet', async () => {
    const answers: ((value: string) => void)[] = []

    client = new QueryClient()
    answer = () => new Promise((resolve) => answers.push(resolve))
    looking()
    await moment()
    expect(answers).toHaveLength(1)

    const read = readAnew(client, key)

    await moment()
    answers[0]?.('before')
    await moment()
    expect(client.getQueryData(key)).toBeUndefined()
    expect(answers).toHaveLength(2)
    answers[1]?.('after')
    await read
    expect(client.getQueryData(key)).toBe('after')
  })

  it('asks for what goes with it as well, and waits for none of that', async () => {
    const asked: string[] = []
    const answers = new Map<string, (value: string) => void>()
    const watched = (name: string, queryKey: string[]) =>
      new QueryObserver(client, {
        queryKey,
        queryFn: () => {
          asked.push(name)

          return new Promise<string>((resolve) => answers.set(name, resolve))
        },
        retry: false,
      }).subscribe(() => {})

    client = new QueryClient()
    watched('own', ['days', 'holidays', '2026'])
    watched('beside', ['days', 'overview'])
    watched('other', ['wages'])
    await moment()
    expect(asked).toEqual(['own', 'beside', 'other'])
    answers.get('own')?.('before')
    answers.get('beside')?.('before')

    // `days` names what is its own as well, which is asked for once. The wages
    // are still on their way from before the change.
    const early = answers.get('other')
    const read = readAnew(client, ['days', 'holidays'], ['days'], ['wages'])

    await moment()
    expect(asked.slice(3).toSorted()).toEqual(['beside', 'other', 'own'])
    early?.('before')
    answers.get('own')?.('after')
    await read
    // Done, with both of the others still open, and none of them as it was before.
    expect(client.getQueryState(['days', 'overview'])?.fetchStatus).toBe('fetching')
    expect(client.getQueryState(['wages'])).toMatchObject({
      data: undefined,
      fetchStatus: 'fetching',
    })
    answers.get('beside')?.('after')
    answers.get('other')?.('after')
    await moment()
    expect([client.getQueryData(['days', 'overview']), client.getQueryData(['wages'])]).toEqual([
      'after',
      'after',
    ])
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
