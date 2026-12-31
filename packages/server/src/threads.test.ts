import { EventEmitter } from 'node:events'
import { Worker } from 'node:worker_threads'

import { describe, expect, it } from 'vitest'

import { answerOf, ThreadTooLarge, ThreadTooSlow } from './threads.js'

const running = (code: string, heapMb = 64) =>
  new Worker(code, {
    eval: true,
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: heapMb },
  })

describe('the answer of a thread', () => {
  it('is what it says, or why it said nothing', async () => {
    const saying = "require('node:worker_threads').parentPort.postMessage('done')"

    await expect(answerOf(running(saying), 5_000)).resolves.toBe('done')
    await expect(answerOf(running(''), 5_000)).rejects.toThrow('without an answer')
    await expect(answerOf(running("throw new Error('broken')"), 5_000)).rejects.toThrow('broken')
    await expect(answerOf(running('for (;;) {}'), 200)).rejects.toBeInstanceOf(ThreadTooSlow)
    await expect(
      answerOf(running('const all = []; for (;;) all.push([all.length])', 32), 20_000),
    ).rejects.toBeInstanceOf(ThreadTooLarge)
  })

  it('is none where it comes in after the time was up', async () => {
    const worker = Object.assign(new EventEmitter(), {
      terminate() {
        // On its way already: handed over before the thread is gone.
        worker.emit('message', 'late')
        worker.emit('exit', 1)
      },
    })

    await expect(answerOf(worker as unknown as Worker, 10)).rejects.toBeInstanceOf(ThreadTooSlow)
  })
})
