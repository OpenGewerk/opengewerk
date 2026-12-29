import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { FileStore, StoredFileDamagedError, StoredFileMissingError } from './store.js'

/**
 * The store is the one place where a record that went in can come back
 * different, so the tests are about the ways that could happen: a file
 * changed on disk, a file missing, a name that is not a hash.
 */

let root: string
let store: FileStore

const contents = new TextEncoder().encode('%PDF-1.7 Probe 2026-0001')
const hash = createHash('sha256').update(contents).digest('hex')

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'file-store-'))
  store = new FileStore(root)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** Every file under the root, as paths relative to it. */
function everything(): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(root.length + 1)
        .replaceAll('\\', '/'),
    )
}

describe('the file store', () => {
  it('keeps a file under its hash, two directories deep', async () => {
    const stored = await store.put(contents)

    expect(stored).toEqual({ sha256: hash, sizeBytes: contents.byteLength })
    expect(everything()).toEqual([`${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}`])
  })

  it('gives the same bytes back', async () => {
    await store.put(contents)

    expect(await store.get(hash)).toEqual(contents)
  })

  it('stores the same file once, however often it is put', async () => {
    await store.put(contents)
    await store.put(contents)
    await store.put(new Uint8Array(contents))

    expect(everything()).toHaveLength(1)
  })

  it('stores it once when it is put many times in the same moment', async () => {
    for (let round = 0; round < 10; round += 1) {
      const bytes = new TextEncoder().encode(`Round ${String(round)}`)
      const stored = await Promise.all(Array.from({ length: 8 }, () => store.put(bytes)))

      expect(new Set(stored.map((blob) => blob.sha256)).size).toBe(1)
      await expect(store.get(stored[0]?.sha256 ?? '')).resolves.toEqual(bytes)
    }

    // No temporary file of a put that came second stays either.
    expect(everything()).toHaveLength(10)
  })

  it('leaves no temporary file behind', async () => {
    await store.put(contents)
    await store.put(new TextEncoder().encode('ein anderes Dokument'))

    // The restore check looks at every file and verifies the ones named like
    // a hash. A stray temporary file would be counted and never checked.
    expect(everything().every((path) => /\/[0-9a-f]{64}$/.test(path))).toBe(true)
  })

  it('refuses a file that was changed on disk, rather than handing it out', async () => {
    await store.put(contents)
    const path = join(root, hash.slice(0, 2), hash.slice(2, 4), hash)
    writeFileSync(path, readFileSync(path).toString().replace('0001', '0002'))

    await expect(store.get(hash)).rejects.toThrow(StoredFileDamagedError)
  })

  it('says which file is missing when it is not there', async () => {
    await expect(store.get(hash)).rejects.toThrow(StoredFileMissingError)
    await expect(store.get(hash)).rejects.toThrow(hash)
  })

  it('does not take a name that is not a hash, so nothing walks out of the store', async () => {
    await expect(store.get('../../etc/passwd')).rejects.toThrow('Not a SHA-256')
    await expect(store.get(hash.toUpperCase())).rejects.toThrow('Not a SHA-256')
  })
})

/**
 * The sweep of the store (#657): what no tenant holds any more goes once it
 * is older than the grace, and nothing else. `held` stands in for the
 * database, which answers for every tenant.
 */
describe('the sweep of the file store', () => {
  const day = 24 * 60 * 60 * 1000
  const before = () => new Date(Date.now() - day)

  /** Stores bytes and makes them as old as a week. */
  async function oldFile(text: string): Promise<string> {
    const { sha256 } = await store.put(new TextEncoder().encode(text))
    const week = new Date(Date.now() - 7 * day)

    utimesSync(join(root, sha256.slice(0, 2), sha256.slice(2, 4), sha256), week, week)

    return sha256
  }

  const holding =
    (...names: string[]) =>
    async (asked: readonly string[]) =>
      new Set(asked.filter((name) => names.includes(name)))

  it('keeps a file as new as the last put of the same bytes', async () => {
    const sha256 = await oldFile('Rechnung')
    const path = join(root, sha256.slice(0, 2), sha256.slice(2, 4), sha256)

    await store.put(new TextEncoder().encode('Rechnung'))

    expect(statSync(path).mtime.getTime()).toBeGreaterThan(before().getTime())
  })

  it('takes out an old file nobody holds, and keeps one a tenant holds', async () => {
    const orphan = await oldFile('Verwaist')
    const kept = await oldFile('Gehalten')

    expect(await store.sweep(holding(kept), before())).toBe(1)
    await expect(store.get(orphan)).rejects.toThrow(StoredFileMissingError)
    expect(new TextDecoder().decode(await store.get(kept))).toBe('Gehalten')
  })

  it('keeps a file nobody holds yet while it is younger than the grace, and does not ask about it', async () => {
    const { sha256 } = await store.put(new TextEncoder().encode('Gerade gekommen'))
    const asked: string[] = []

    expect(
      await store.sweep(async (names) => {
        asked.push(...names)

        return new Set<string>()
      }, before()),
    ).toBe(0)
    expect(asked).toEqual([])
    expect(new TextDecoder().decode(await store.get(sha256))).toBe('Gerade gekommen')
  })

  it('keeps a file put again while the sweep asked about it', async () => {
    const sha256 = await oldFile('Noch einmal')

    // The same bytes arrive between the answer and the removal: the upload
    // that brings them writes its row a moment later.
    const removed = await store.sweep(async () => {
      await store.put(new TextEncoder().encode('Noch einmal'))

      return new Set<string>()
    }, before())

    expect(removed).toBe(0)
    expect(new TextDecoder().decode(await store.get(sha256))).toBe('Noch einmal')
    expect(everything()).toEqual([`${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}`])
  })

  it('takes out what an unfinished write left behind once it is old', async () => {
    const sha256 = await oldFile('Daneben')
    const folder = join(root, sha256.slice(0, 2), sha256.slice(2, 4))
    const week = new Date(Date.now() - 7 * day)

    writeFileSync(join(folder, `${sha256}.1234.part`), 'halb')
    utimesSync(join(folder, `${sha256}.1234.part`), week, week)
    writeFileSync(join(folder, `${sha256}.9999.part`), 'gerade')

    await store.sweep(holding(sha256), before())

    expect(everything().sort()).toEqual(
      [`${sha256}`, `${sha256}.9999.part`].map(
        (name) => `${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${name}`,
      ),
    )
  })

  /** What a sweep leaves that is cut off between moving a file aside and the end. */
  function cutOff(sha256: string): string {
    const path = join(root, sha256.slice(0, 2), sha256.slice(2, 4), sha256)

    renameSync(path, `${path}.5678.gone`)

    return path
  }

  it('puts back a file a sweep was cut off over, since a tenant may hold it by now (opengewerk#1388)', async () => {
    const sha256 = await oldFile('Unterbrochen')

    cutOff(sha256)
    await expect(store.get(sha256)).rejects.toThrow(StoredFileMissingError)

    expect(await store.sweep(holding(sha256), before())).toBe(0)
    expect(new TextDecoder().decode(await store.get(sha256))).toBe('Unterbrochen')
    expect(everything()).toHaveLength(1)
  })

  it('lets the row of a file it puts back come, and takes the file later where none does', async () => {
    const sha256 = await oldFile('Niemandes')
    const path = cutOff(sha256)

    expect(await store.sweep(holding(), before())).toBe(0)
    expect(statSync(path).mtime.getTime()).toBeGreaterThan(before().getTime())

    // A day and more later.
    expect(await store.sweep(holding(), new Date(Date.now() + 1000))).toBe(1)
    expect(everything()).toEqual([])
  })

  it('puts nothing back that is damaged, so that the bytes can be stored again', async () => {
    const sha256 = await oldFile('Beschädigt')

    writeFileSync(`${cutOff(sha256)}.5678.gone`, 'halb')
    await store.sweep(holding(sha256), before())
    expect(everything()).toEqual([])

    await store.put(new TextEncoder().encode('Beschädigt'))
    expect(new TextDecoder().decode(await store.get(sha256))).toBe('Beschädigt')
  })

  it('goes on to its end past one that cannot be read, and says so then', async () => {
    const [unreadable = '', aside = '', orphan = ''] = (
      await Promise.all(['Erste', 'Zweite', 'Dritte'].map(oldFile))
    ).sort()
    const path = cutOff(unreadable)

    // A folder under that name: reading it fails for everybody, root as well.
    rmSync(`${path}.5678.gone`)
    mkdirSync(`${path}.5678.gone`)
    cutOff(aside)

    await expect(store.sweep(holding(unreadable, aside), before())).rejects.toThrow(/EISDIR/)

    // The one behind it is back, what nobody holds is gone, itself it stays.
    expect((await store.get(aside)).length).toBeGreaterThan(0)
    await expect(store.get(orphan)).rejects.toThrow(StoredFileMissingError)
    expect(existsSync(`${path}.5678.gone`)).toBe(true)
  })

  it('lets go of what lies aside where the same bytes were stored again', async () => {
    const sha256 = await oldFile('Neu gekommen')

    const path = cutOff(sha256)

    // Damaged, so that it shows which of the two stays.
    writeFileSync(`${path}.5678.gone`, 'halb')
    await store.put(new TextEncoder().encode('Neu gekommen'))

    expect(await store.sweep(holding(sha256), before())).toBe(0)
    expect(new TextDecoder().decode(await store.get(sha256))).toBe('Neu gekommen')
    expect(everything()).toHaveLength(1)
  })
})
