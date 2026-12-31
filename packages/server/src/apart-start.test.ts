import { EventEmitter } from 'node:events'

import { expect, it, vi } from 'vitest'

import { askApart, ReaderUnavailable } from './apart.js'

const fork = vi.hoisted(() => vi.fn())

vi.mock('node:child_process', () => ({ fork }))

it('says that there is no reader where the system has no file left for its line', async () => {
  const cause = Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE', syscall: 'spawn' })

  // What Node hands over then: a child without `send`, and its error a moment later.
  fork.mockImplementationOnce(() => {
    const child = new EventEmitter()

    setImmediate(() => {
      child.emit('error', cause)
      child.emit('close', -24, null)
    })

    return child
  })
  const unavailable = await askApart('test-reader.js', {}, 1_000).catch((error: unknown) => error)

  expect(unavailable).toBeInstanceOf(ReaderUnavailable)
  expect(unavailable).toMatchObject({ cause })

  fork.mockImplementationOnce(() => {
    throw cause
  })
  await expect(askApart('test-reader.js', {}, 1_000)).rejects.toBeInstanceOf(ReaderUnavailable)
})
