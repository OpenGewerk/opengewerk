import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'

import { describe, expect, it } from 'vitest'

import { answerOf, askApart, ReaderTooSlow } from './apart.js'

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
    await expect(
      askApart('purchase/read-received-child.js', { file: 7 }, { ms: 10_000, heapMb: 128 }),
    ).rejects.toThrow(/The reader failed: /)
  })

  it('is found without anything of the environment: no login and no key', async () => {
    process.env['OPENGEWERK_TEST_SECRET'] = 'geheim'

    const { environment, started } = await askApart<{ environment: string[]; started: string[] }>(
      'test-reader.js',
      {},
      { ms: 10_000, heapMb: 128 },
    ).finally(() => {
      delete process.env['OPENGEWERK_TEST_SECRET']
    })

    expect(environment).not.toContain('OPENGEWERK_TEST_SECRET')
    expect(environment).not.toContain('DATABASE_URL')
    expect(started).toEqual(['--max-old-space-size=128'])
  })

  it('is told also where there is no reader', async () => {
    await expect(askApart('nowhere.js', {}, { ms: 10_000, heapMb: 128 })).rejects.toThrow(
      'without an answer',
    )
  })
})
