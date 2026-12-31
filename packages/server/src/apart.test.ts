import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'

import { describe, expect, it } from 'vitest'

import {
  answerOf,
  askApart,
  fairTurns,
  ReaderFellOver,
  readersAtOnce,
  ReaderTooSlow,
  ReaderUnavailable,
} from './apart.js'

/** A child that does what a test says once it is ended. */
const child = (atItsEnd: (events: EventEmitter) => void) => {
  const events = new EventEmitter()

  return Object.assign(events, {
    pid: 1,
    kill() {
      atItsEnd(events)
      events.emit('exit', null, 'SIGKILL')
      events.emit('close', null, 'SIGKILL')
    },
  }) as unknown as ChildProcess
}

describe('the answer of a reader', () => {
  it('is none where it comes in after the time was up', async () => {
    const late = child((events) => events.emit('message', { answer: 'late' }))

    await expect(answerOf(late, 10)).rejects.toBeInstanceOf(ReaderTooSlow)
  })

  it('says what went wrong where the reader did not expect it', async () => {
    // No file at all: nothing the reader has a sentence for.
    await expect(askApart('purchase/read-received-child.js', { file: 7 }, 10_000)).rejects.toThrow(
      /The reader failed: /,
    )
  })

  it('is found without anything of the environment: no login and no key', async () => {
    process.env['OPENGEWERK_TEST_SECRET'] = 'geheim'

    const { environment, started } = await askApart<{ environment: string[]; started: string[] }>(
      'test-reader.js',
      {},
      10_000,
    ).finally(() => {
      delete process.env['OPENGEWERK_TEST_SECRET']
    })

    // Windows gives these to every process, whatever it is told.
    const always =
      /^(?:HOMEDRIVE|HOMEPATH|LOGONSERVER|PATH|SYSTEMDRIVE|SYSTEMROOT|TEMP|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/i

    expect(
      environment.filter((name) => process.platform !== 'win32' || !always.test(name)),
    ).toEqual([])
    expect(started).toEqual(['--max-old-space-size=256'])
  })

  it('tells a reader that fell over from one the machine took away', async () => {
    const ending = (code: number | null, signal: string | null) => {
      const reader = child(() => undefined)

      setTimeout(() => {
        reader.emit('exit', code, signal)
        reader.emit('close', code, signal)
      }, 5)

      return answerOf(reader, 1_000)
    }

    await expect(ending(134, null)).rejects.toBeInstanceOf(ReaderFellOver)
    await expect(ending(null, 'SIGABRT')).rejects.toBeInstanceOf(ReaderFellOver)
    await expect(ending(null, 'SIGKILL')).rejects.toBeInstanceOf(ReaderUnavailable)
  })

  it('is told also where there is no reader', async () => {
    await expect(askApart('nowhere.js', {}, 10_000)).rejects.toThrow('without an answer')
  })
})

describe('how many read at once', () => {
  it.each([
    [2, 1],
    [3, 1],
    [4, 2],
    [10, 3],
    [64, 3],
    [0.5, 1],
  ])('with %s GB, %s fit beside the heap of the server', (memory, most) => {
    expect(readersAtOnce(memory * 1024 ** 3)).toBe(most)
  })
})

describe('the turns of several businesses', () => {
  it('leave a place to the others, and go around among those who wait', async () => {
    const inTurn = fairTurns(3)
    const begun: string[] = []
    const ends: (() => void)[] = []
    const work = (who: string) =>
      inTurn(who, () => {
        begun.push(who)

        return new Promise<void>((resolve) => ends.push(resolve))
      })
    const end = async (at: number) => {
      ends[at]?.()
      await new Promise((resolve) => setImmediate(resolve))
    }
    const all = ['north', 'north', 'north', 'north'].map(work)

    await end(-1)
    // The third place stays free, however many of them wait.
    expect(begun).toEqual(['north', 'north'])
    all.push(work('south'), work('south'), work('east'))
    await end(-1)
    expect(begun).toEqual(['north', 'north', 'south'])
    await end(2)
    expect(begun.at(-1)).toBe('east')
    await end(0)
    expect(begun.at(-1)).toBe('south')

    for (let at = 0; at < 7; at += 1) {
      await end(at)
    }

    await Promise.all(all)
    expect(begun).toHaveLength(7)
  })

  it('go around also where there is one place', async () => {
    const inTurn = fairTurns(1)
    const begun: string[] = []

    await Promise.all(
      ['north', 'north', 'north', 'south'].map((who) =>
        inTurn(who, () => {
          begun.push(who)

          return Promise.resolve()
        }),
      ),
    )
    expect(begun).toEqual(['north', 'south', 'north', 'north'])
  })
})
