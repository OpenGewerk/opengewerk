import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Database } from '../database/database.js'
import { type FileStorage, FileStore, noFileStorage } from './store.js'
import { startFileSweep } from './sweep.js'

// The run itself is tested against a database in the application
// (`file-sweep.test.ts`); here, what the start does before the first one
// (opengewerk#1438).

let root: string
let store: FileStore

// Nothing here comes to a run, an hour after the start.
const database = {} as Database

/** Stores bytes and leaves them as a sweep does that is cut off over them. */
async function leftAside(text: string): Promise<{ sha256: string; aside: string }> {
  const { sha256 } = await store.put(new TextEncoder().encode(text))
  const path = join(root, sha256.slice(0, 2), sha256.slice(2, 4), sha256)
  const aside = `${path}.1234.gone`

  renameSync(path, aside)

  return { sha256, aside }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'file-sweep-'))
  store = new FileStore(root)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('the start of the sweep', () => {
  it('puts back what the last run left aside, without waiting for the next one', async () => {
    const { sha256 } = await leftAside('Unterbrochen')
    const complain = vi.fn()
    const job = startFileSweep(database, store, complain)

    try {
      await vi.waitFor(async () => {
        expect(new TextDecoder().decode(await store.get(sha256))).toBe('Unterbrochen')
      })
    } finally {
      await job.stop()
    }

    expect(complain).not.toHaveBeenCalled()
  })

  it('says which one it could not put back, and puts back the others', async () => {
    const [first, second] = (await Promise.all([leftAside('Erste'), leftAside('Zweite')])).sort(
      (left, right) => left.sha256.localeCompare(right.sha256),
    )

    if (first === undefined || second === undefined) {
      throw new Error('Two files were left aside.')
    }

    // A folder under that name cannot be read by anybody.
    rmSync(first.aside)
    mkdirSync(first.aside)

    const complain = vi.fn()
    const job = startFileSweep(database, store, complain)

    try {
      await vi.waitFor(() => {
        expect(complain).toHaveBeenCalledOnce()
      })
    } finally {
      await job.stop()
    }

    expect(String(complain.mock.calls[0]?.[1])).toMatch(/EISDIR/)
    expect(new TextDecoder().decode(await store.get(second.sha256))).not.toBe('')
  })

  it('is stopped only once everything is back', async () => {
    let back: () => void = () => undefined
    const slow: FileStorage = {
      ...noFileStorage,
      putBackMovedAside: () =>
        new Promise((resolve) => {
          back = resolve
        }),
    }
    const job = startFileSweep(database, slow, vi.fn())
    let stopped = false
    const stopping = job.stop().then(() => {
      stopped = true
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(stopped).toBe(false)

    back()
    await stopping
    expect(stopped).toBe(true)
  })

  it('leaves everything else in the store alone, however old', async () => {
    const { sha256 } = await store.put(new TextEncoder().encode('Niemandes'))
    const years = new Date('2020-01-01')

    // Old enough for a run to take it.
    utimesSync(join(root, sha256.slice(0, 2), sha256.slice(2, 4), sha256), years, years)
    await leftAside('Unterbrochen')
    await store.putBackMovedAside()

    expect(new TextDecoder().decode(await store.get(sha256))).toBe('Niemandes')
  })
})
