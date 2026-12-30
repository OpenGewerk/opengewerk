import 'fake-indexeddb/auto'

import { createHash } from 'node:crypto'

import {
  fileDamaged,
  fileNotChecked,
  fileSentAgainAfterDays,
  syncRules,
  unfiledFileDays,
} from '@opengewerk/platform-domain'
import type { Operation, OperationId, RecordState } from '@opengewerk/platform-domain'
import { probePolicies } from '@opengewerk/platform-domain/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { largestTransmission, mostTransmittedOperations, SyncClient } from './client.js'
import { type LocalStore, openLocalStore } from './store.js'
import { TestServer } from './test-server.js'
import { RequestRefused } from './transport.js'

/**
 * The files of #77 on their way through the sync client: kept on the device,
 * sent ahead of the record that names them, and kept waiting without a
 * network like everything else made in a cellar.
 */

const rules = syncRules(probePolicies)

let server: TestServer
let counter = 0

async function start(name = `files${String((counter += 1))}`) {
  return await startWith(await openLocalStore(name))
}

async function startWith(store: LocalStore) {
  return await SyncClient.start({
    store,
    transport: server,
    writer: server,
    rules,
    deviceId: 'phone',
    entities: ['notes', 'parcels'],
    onSignedOut: () => {},
  })
}

const photo = new TextEncoder().encode('a photo of a label').buffer as ArrayBuffer

function hashOf(bytes: ArrayBuffer): string {
  return createHash('sha256').update(new Uint8Array(bytes)).digest('hex')
}

/** A note and a parcel that names the file, the way a screen makes two records for one photo. */
async function attach(client: SyncClient, sha256: string, sizeBytes: number) {
  const note = await client.create('notes', { title: 'Label' })

  if (note.outcome !== 'queued') {
    throw new Error('The note was refused on the device.')
  }

  await client.create('parcels', {
    noteId: note.id,
    sha256,
    fileName: 'label.jpg',
    mediaType: 'image/jpeg',
    sizeBytes,
  })
}

/** What the device noted of a file, for each person; null where it noted nothing. */
async function notedFor(store: LocalStore, sha256: string): Promise<unknown> {
  const noted = await store.readMeta(`sent:${sha256}`)

  return noted === null ? null : JSON.parse(String(noted))
}

beforeEach(() => {
  server = new TestServer()
})

describe('a file made on the device', () => {
  it('is named by its SHA-256, the name the server stores it under', async () => {
    const client = await start()

    expect(await client.keepFile(photo, 'image/jpeg')).toEqual({
      sha256: hashOf(photo),
      sizeBytes: photo.byteLength,
    })
  })

  it('goes up ahead of the record that names it', async () => {
    const client = await start()
    const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')

    await attach(client, sha256, sizeBytes)
    await client.synchronise()

    expect(server.log[0]).toBe(`upload ${sha256.slice(0, 8)}`)
    expect(server.log.slice(1).every((entry) => entry.startsWith('push '))).toBe(true)
    expect(new Uint8Array(server.uploaded.get(sha256)?.bytes ?? new ArrayBuffer(0))).toEqual(
      new Uint8Array(photo),
    )
    expect(client.status().pending).toBe(0)
  })

  it('goes up ahead of its record also when it was kept while the upload before it ran (opengewerk-haustechnik#451)', async () => {
    const client = await start()
    const first = await client.keepFile(photo, 'image/jpeg')
    const second = new TextEncoder().encode('a second photo of the label').buffer as ArrayBuffer
    const upload = server.upload.bind(server)
    const push = server.push.bind(server)
    const early: string[] = []
    let taken = false

    // The second photo is taken and named while the first goes up, as when
    // several come from the gallery at once on a slow network.
    server.upload = async (sha256, bytes, mediaType) => {
      await upload(sha256, bytes, mediaType)

      if (!taken) {
        taken = true

        const made = await client.keepFile(second, 'image/jpeg')

        await attach(client, made.sha256, made.sizeBytes)
      }
    }
    server.push = (deviceId, operations) => {
      for (const operation of operations) {
        for (const patch of operation.patches) {
          if (patch.field === 'sha256' && typeof patch.to === 'string') {
            if (!server.uploaded.has(patch.to)) {
              early.push(patch.to.slice(0, 8))
            }
          }
        }
      }

      return push(deviceId, operations)
    }

    await attach(client, first.sha256, first.sizeBytes)
    await client.synchronise()

    expect(early).toEqual([])
    expect(server.all('parcels').map((parcel) => parcel['sha256'])).toEqual([
      first.sha256,
      hashOf(second),
    ])
    expect(client.status().pending).toBe(0)
  })

  it('lets nothing recorded after it go up ahead of it, of any record (opengewerk#939)', async () => {
    const client = await start()
    const first = await client.keepFile(photo, 'image/jpeg')
    const second = new TextEncoder().encode('a photo taken during the upload').buffer as ArrayBuffer
    const upload = server.upload.bind(server)
    const push = server.push.bind(server)
    const arrived: string[] = []
    let taken = false
    let transmission = 0

    // While the first goes up, a note is written, a second photo is taken and
    // named, and then a record of its own that relies on it, as a signature.
    server.upload = async (sha256, bytes, mediaType) => {
      await upload(sha256, bytes, mediaType)

      if (!taken) {
        taken = true

        await client.create('notes', { title: 'Vorher' })

        const made = await client.keepFile(second, 'image/jpeg')

        await attach(client, made.sha256, made.sizeBytes)
        await client.create('notes', { title: 'Unterschrift' })
      }
    }
    server.push = (deviceId, operations) => {
      transmission += 1

      for (const operation of operations) {
        for (const patch of operation.patches) {
          if (patch.field === 'sha256' && typeof patch.to === 'string') {
            arrived.push(`${String(transmission)}: parcel ${patch.to.slice(0, 8)}`)
          } else if (patch.field === 'title' && patch.to !== 'Label') {
            arrived.push(`${String(transmission)}: ${String(patch.to)}`)
          }
        }
      }

      return push(deviceId, operations)
    }

    await attach(client, first.sha256, first.sizeBytes)
    await client.synchronise()

    // What was recorded before the waiting photo goes up at once.
    expect(arrived).toEqual([
      `1: parcel ${first.sha256.slice(0, 8)}`,
      '1: Vorher',
      `2: parcel ${hashOf(second).slice(0, 8)}`,
      '2: Unterschrift',
    ])
    expect(client.status().pending).toBe(0)
  })

  it('lets go what was recorded before, of the record that waits as well (opengewerk#939)', async () => {
    const client = await start()
    const second = new TextEncoder().encode('the label once more').buffer as ArrayBuffer
    const upload = server.upload.bind(server)
    const push = server.push.bind(server)
    const arrived: string[] = []
    let transmission = 0
    let taken = false

    // Without a network: a photo with its parcel, then a note.
    server.offline = true

    const first = await client.keepFile(photo, 'image/jpeg')
    const note = await client.create('notes', { title: 'Etikett' })

    if (note.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    const parcel = await client.create('parcels', {
      noteId: note.id,
      sha256: first.sha256,
      fileName: 'label.jpg',
      mediaType: 'image/jpeg',
      sizeBytes: first.sizeBytes,
    })

    if (parcel.outcome !== 'queued') {
      throw new Error('The parcel was refused on the device.')
    }

    await client.create('notes', { title: 'Davor' })

    // Back online, and while the first goes up the parcel names a new photo.
    server.offline = false
    server.upload = async (sha256, bytes, mediaType) => {
      await upload(sha256, bytes, mediaType)

      if (!taken) {
        taken = true

        const made = await client.keepFile(second, 'image/jpeg')

        await client.update('parcels', parcel.id, {
          sha256: made.sha256,
          sizeBytes: made.sizeBytes,
        })
      }
    }
    server.push = (deviceId, operations) => {
      transmission += 1

      for (const operation of operations) {
        for (const patch of operation.patches) {
          if (patch.field === 'sha256' && typeof patch.to === 'string') {
            arrived.push(`${String(transmission)}: parcel ${patch.to.slice(0, 8)}`)
          } else if (patch.field === 'title') {
            arrived.push(`${String(transmission)}: ${String(patch.to)}`)
          }
        }
      }

      return push(deviceId, operations)
    }

    await client.synchronise()

    expect(arrived).toEqual([
      '1: Etikett',
      `1: parcel ${first.sha256.slice(0, 8)}`,
      '1: Davor',
      `2: parcel ${hashOf(second).slice(0, 8)}`,
    ])
    expect(client.status().pending).toBe(0)
  })

  it('ends a change as settling once a pull brought its row back, even where a later page failed (opengewerk#937)', async () => {
    const client = await start()
    const made = await client.create('notes', { title: 'Vorher' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    await client.synchronise()
    await client.update('notes', made.id, { title: 'Nachher' })

    const pull = server.pull.bind(server)
    let pages = 0

    // The first page brings the row back, the second does not come.
    server.pull = async () => {
      pages += 1

      if (pages === 1) {
        return { ...(await pull()), hasMore: true }
      }

      throw new TypeError('Failed to fetch')
    }

    await client.synchronise().catch(() => undefined)

    expect(pages).toBeGreaterThanOrEqual(2)
    expect(client.isSettling('notes', made.id)).toBe(false)
  })

  it('ends a create as settling once a pull brought its row back, even where a later page failed (opengewerk#937)', async () => {
    const client = await start()
    const made = await client.create('notes', { title: 'Neu' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    const pull = server.pull.bind(server)
    let pages = 0

    // The first page brings the new row, the second does not come.
    server.pull = async () => {
      pages += 1

      if (pages === 1) {
        return { ...(await pull()), hasMore: true }
      }

      throw new TypeError('Failed to fetch')
    }

    await client.synchronise().catch(() => undefined)

    expect(pages).toBeGreaterThanOrEqual(2)
    expect(client.isSettling('notes', made.id)).toBe(false)
  })

  it('keeps a change settling when the row that came back carries only an earlier change (opengewerk#937)', async () => {
    const client = await start()
    const made = await client.create('notes', { title: 'Vorher' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    await client.synchronise()
    await client.update('notes', made.id, { title: 'Erste' })

    const pull = server.pull.bind(server)
    let entered!: () => void
    let release!: () => void
    const pulling = new Promise<void>((resolve) => {
      entered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    // The pull after the first change waits until the second is queued and
    // then brings the first back; the pull after the second does not come.
    let pages = 0

    server.pull = async () => {
      pages += 1

      if (pages > 1) {
        throw new TypeError('Failed to fetch')
      }

      entered()
      await gate

      return pull()
    }

    const exchange = client.synchronise().catch(() => undefined)

    await pulling
    await client.update('notes', made.id, { title: 'Zweite' })
    release()
    await exchange

    expect(pages).toBeGreaterThanOrEqual(2)
    expect(client.get('notes', made.id)?.['title']).toBe('Zweite')
    expect(client.isPending('notes', made.id)).toBe(false)
    expect(client.isSettling('notes', made.id)).toBe(true)
  })

  it('tells which of two waiting records this device changed after the other (opengewerk#937)', async () => {
    const client = await start()

    server.push = () => Promise.reject(new TypeError('Failed to fetch'))

    const first = await client.create('notes', { title: 'Erste' })
    const second = await client.create('notes', { title: 'Zweite' })

    if (first.outcome !== 'queued' || second.outcome !== 'queued') {
      throw new Error('A note was refused on the device.')
    }

    expect(client.isRecordedAfter('notes', second.id, 'notes', first.id)).toBe(true)
    expect(client.isRecordedAfter('notes', first.id, 'notes', second.id)).toBe(false)
    // Against a record that waits for nothing, nothing came after.
    expect(client.isRecordedAfter('notes', second.id, 'notes', 'not-waiting')).toBe(false)

    await client.update('notes', first.id, { title: 'Erste, danach' })

    // Its last change counts for the one it is measured against, the first
    // change for the one measured.
    expect(client.isRecordedAfter('notes', second.id, 'notes', first.id)).toBe(false)
    expect(client.isRecordedAfter('notes', first.id, 'notes', second.id)).toBe(false)
  })

  it('keeps the order things were queued in, with the clock of the device put back (opengewerk#937, opengewerk#955)', async () => {
    const client = await start()
    const gone = await client.create('notes', { title: 'Gesendet' })

    if (gone.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    // It goes, the pull after it does not come.
    server.pull = () => Promise.reject(new TypeError('Failed to fetch'))
    await client.synchronise().catch(() => undefined)
    expect(client.isSettling('notes', gone.id)).toBe(true)

    vi.useFakeTimers({ toFake: ['Date'] })

    try {
      vi.setSystemTime(new Date(Date.now() - 60 * 60 * 1000))

      const waits = await client.create('notes', { title: 'Wartet' })

      if (waits.outcome !== 'queued') {
        throw new Error('The note was refused on the device.')
      }

      expect(client.isRecordedAfter('notes', waits.id, 'notes', gone.id)).toBe(true)
      expect(client.isRecordedAfter('notes', gone.id, 'notes', waits.id)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lays what the server took in the order it went, with the clock of the device put back (opengewerk#950)', async () => {
    const client = await start()
    const made = await client.create('notes', { title: 'Vorher' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    // Each change goes, the pull after it does not come.
    server.pull = () => Promise.reject(new TypeError('Failed to fetch'))
    await client.synchronise().catch(() => undefined)

    vi.useFakeTimers({ toFake: ['Date'] })

    try {
      vi.setSystemTime(new Date(Date.now() - 60 * 60 * 1000))
      await client.update('notes', made.id, { title: 'Nachher' })
      await client.synchronise().catch(() => undefined)

      expect(client.status().pending).toBe(0)
      // The server took the change after the note was made, whatever the
      // clock said, and holds it so.
      expect(client.get('notes', made.id)?.['title']).toBe('Nachher')

      vi.setSystemTime(new Date(Date.now() - 60 * 60 * 1000))
      await client.remove('notes', made.id)
      await client.synchronise().catch(() => undefined)

      expect(client.status().pending).toBe(0)
      expect(client.get('notes', made.id)).toBeNull()
      expect(client.binned('notes').map((row) => row['id'])).toContain(made.id)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows what waits as it will land, with the clock of the device put back between two changes (opengewerk#950)', async () => {
    const client = await start()
    const made = await client.create('notes', { title: 'Vorher' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    await client.synchronise()

    const push = server.push.bind(server)

    server.push = () => Promise.reject(new TypeError('Failed to fetch'))

    vi.useFakeTimers({ toFake: ['Date'] })

    try {
      await client.update('notes', made.id, { title: 'A' })
      vi.setSystemTime(new Date(Date.now() - 60 * 60 * 1000))
      await client.update('notes', made.id, { title: 'B' })

      // Both wait, in the order the outbox hands them over: what the screen
      // shows now is what the server holds once they went, and that is the
      // change made last (opengewerk#955).
      const waiting = client.get('notes', made.id)?.['title']

      server.push = push
      await client.synchronise()

      expect(client.status().pending).toBe(0)
      expect(waiting).toBe('B')
      expect(server.row('notes', made.id)?.['title']).toBe('B')
      expect(client.get('notes', made.id)?.['title']).toBe('B')
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['update', 'remove'] as const)(
    'lays what the server took before an answer was lost ahead of what it took after, with the clock put back (opengewerk#950, %s)',
    async (kind) => {
      const client = await start()
      const made = await client.create('notes', { title: 'Vorher' })

      if (made.outcome !== 'queued') {
        throw new Error('The note was refused on the device.')
      }

      await client.synchronise()

      // The server takes the change, and its answer does not come back.
      const push = server.push.bind(server)

      server.push = (deviceId, operations) =>
        push(deviceId, operations).then(() => Promise.reject(new TypeError('Failed to fetch')))
      await client.update('notes', made.id, { title: 'X' })
      await client.synchronise().catch(() => undefined)

      server.push = push
      server.pull = () => Promise.reject(new TypeError('Failed to fetch'))
      vi.useFakeTimers({ toFake: ['Date'] })

      try {
        vi.setSystemTime(new Date(Date.now() - 60 * 60 * 1000))

        if (kind === 'update') {
          await client.update('notes', made.id, { title: 'Y' })
        } else {
          await client.remove('notes', made.id)
        }

        await client.synchronise().catch(() => undefined)

        expect(client.status().pending).toBe(0)

        if (kind === 'update') {
          expect(server.row('notes', made.id)?.['title']).toBe('Y')
          expect(client.get('notes', made.id)?.['title']).toBe('Y')
        } else {
          expect(server.row('notes', made.id)?.['deletedAt']).not.toBeNull()
          expect(client.get('notes', made.id)).toBeNull()
          expect(client.list('notes').map((row) => row['id'])).not.toContain(made.id)
          expect(client.binned('notes').map((row) => row['id'])).toContain(made.id)
        }
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('lays what went in the order the server took it, with two answers lost in a row and the clock put back (opengewerk#950)', async () => {
    const client = await start()
    const made = await client.create('notes', { title: 'Vorher' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    await client.synchronise()

    const push = server.push.bind(server)
    const lost: typeof server.push = (deviceId, operations) =>
      push(deviceId, operations).then(() => Promise.reject(new TypeError('Failed to fetch')))

    server.push = lost
    await client.update('notes', made.id, { title: 'X' })
    await client.synchronise().catch(() => undefined)

    server.pull = () => Promise.reject(new TypeError('Failed to fetch'))
    vi.useFakeTimers({ toFake: ['Date'] })

    try {
      vi.setSystemTime(new Date(Date.now() - 60 * 60 * 1000))
      // Goes ahead of the change before it and is taken; the answer is lost again.
      await client.update('notes', made.id, { title: 'Y' })
      await client.synchronise().catch(() => undefined)

      server.push = push
      await client.synchronise().catch(() => undefined)

      expect(client.status().pending).toBe(0)
      expect(server.row('notes', made.id)?.['title']).toBe('Y')
      expect(client.get('notes', made.id)?.['title']).toBe('Y')
    } finally {
      vi.useRealTimers()
    }
  })

  it('lays what the server took before an answer was lost ahead of what it took after it, across parts (opengewerk#950)', async () => {
    const client = await start()
    const made = await client.create('notes', { title: 'Vorher' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    await client.synchronise()

    const push = server.push.bind(server)

    server.push = (deviceId, operations) =>
      push(deviceId, operations).then(() => Promise.reject(new TypeError('Failed to fetch')))
    await client.update('notes', made.id, { title: 'X' })
    await client.synchronise().catch(() => undefined)

    server.push = () => Promise.reject(new TypeError('Failed to fetch'))
    server.pull = () => Promise.reject(new TypeError('Failed to fetch'))
    vi.useFakeTimers({ toFake: ['Date'] })

    try {
      const now = Date.now()

      // By the clock the notes and the change go before the change taken
      // already, as many notes as fill the first part with the change in the
      // second; by their places they go after it (opengewerk#955).
      vi.setSystemTime(new Date(now - 60 * 60 * 1000))

      for (let note = 1; note < mostTransmittedOperations; note += 1) {
        await client.create('notes', { title: `Notiz ${String(note)}` })
      }

      vi.setSystemTime(new Date(now - 2 * 60 * 60 * 1000))
      await client.update('notes', made.id, { title: 'Y' })

      server.push = push
      await client.synchronise().catch(() => undefined)

      expect(server.sent.at(-2)).toHaveLength(mostTransmittedOperations)
      expect(server.sent.at(-2)?.[0]?.patches[0]?.to).toBe('X')
      expect(server.sent.at(-1)?.map((operation) => operation.patches[0]?.to)).toEqual(['Y'])
      expect(client.status().pending).toBe(0)
      expect(server.row('notes', made.id)?.['title']).toBe('Y')
      expect(client.get('notes', made.id)?.['title']).toBe('Y')
    } finally {
      vi.useRealTimers()
    }
  }, 60_000)

  it('keeps the order things were queued in when the device starts again, with the clock put back (opengewerk#955)', async () => {
    const name = `files${String((counter += 1))}`
    const begin = async () =>
      await SyncClient.start({
        store: await openLocalStore(name),
        transport: server,
        writer: server,
        rules,
        deviceId: 'phone',
        entities: ['notes', 'parcels'],
        onSignedOut: () => {},
      })
    const before = await begin()
    const made = await before.create('notes', { title: 'Vorher' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    await before.synchronise()

    const push = server.push.bind(server)

    server.push = () => Promise.reject(new TypeError('Failed to fetch'))
    vi.useFakeTimers({ toFake: ['Date'] })

    try {
      await before.update('notes', made.id, { title: 'A' })
      vi.setSystemTime(new Date(Date.now() - 60 * 60 * 1000))
      await before.update('notes', made.id, { title: 'B' })
      await before.synchronise().catch(() => undefined)
      before.stop()

      // Read back from the store, where the outbox lies by the ids of its
      // operations, and those follow the clock.
      const after = await begin()

      expect(after.status().pending).toBe(2)
      expect(after.get('notes', made.id)?.['title']).toBe('B')

      server.push = push
      await after.synchronise()

      expect(server.row('notes', made.id)?.['title']).toBe('B')
      expect(after.get('notes', made.id)?.['title']).toBe('B')
      after.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows what the server put in a record made here, once its row came back, though a later page failed (opengewerk#956)', async () => {
    const client = await start()
    const made = await client.create('notes', { title: 'Hier angelegt' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    const pull = server.pull.bind(server)
    let pages = 0

    // The server takes it and gives it a number of its own; the first page of
    // the pull brings the row, the next one fails.
    server.pull = async () => {
      pages += 1

      if (pages > 1) {
        throw new TypeError('Failed to fetch')
      }

      server.put('notes', { ...server.row('notes', made.id), number: 'N-1' })

      return { ...(await pull()), hasMore: true }
    }
    await client.synchronise().catch(() => undefined)

    // The exchange the note began on its own asks as well.
    expect(pages).toBeGreaterThanOrEqual(2)
    expect(client.isSettling('notes', made.id)).toBe(false)
    expect(client.get('notes', made.id)?.['number']).toBe('N-1')
    expect(client.get('notes', made.id)?.['title']).toBe('Hier angelegt')
  })

  it('keeps what the server took over a row read before it took it, laid in by another tab afterwards (opengewerk#959)', async () => {
    const client = await start()
    const made = await client.create('notes', { title: 'Vorher' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    await client.synchronise()

    // Somebody else changed it, and another tab read the row of then.
    server.put('notes', { ...server.row('notes', made.id), title: 'Anderswo', version: 2 })

    const read = { ...server.row('notes', made.id) } as RecordState
    const pull = server.pull.bind(server)
    let pages = 0

    // The first page brings the row the other tab read, the next one fails.
    server.pull = async () => {
      pages += 1

      if (pages > 1) {
        throw new TypeError('Failed to fetch')
      }

      return { ...(await pull()), changes: [{ entity: 'notes', rows: [read] }], hasMore: true }
    }
    await client.update('notes', made.id, { title: 'X' })
    await client.synchronise().catch(() => undefined)

    expect(server.row('notes', made.id)?.['version']).toBe(3)
    expect(client.isSettling('notes', made.id)).toBe(true)
    expect(client.get('notes', made.id)?.['title']).toBe('X')
  })

  it('keeps what the server took while a pull stops at the limit of its pages (opengewerk#960)', async () => {
    const client = await start()
    const made = await client.create('notes', { title: 'Vorher' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    await client.synchronise()

    const pull = server.pull.bind(server)

    // A server that has more on every page, none of it the note.
    server.pull = async () => ({ ...(await pull()), changes: [], hasMore: true })
    await client.update('notes', made.id, { title: 'X' })
    await client.synchronise().catch(() => undefined)

    expect(server.row('notes', made.id)?.['title']).toBe('X')
    expect(client.isSettling('notes', made.id)).toBe(true)
    expect(client.get('notes', made.id)?.['title']).toBe('X')
  })

  it('keeps the order a transmission went in once the server took it (opengewerk#937)', async () => {
    const client = await start()
    const push = server.push.bind(server)

    server.push = () => Promise.reject(new TypeError('Failed to fetch'))
    server.pull = () => Promise.reject(new TypeError('Failed to fetch'))

    const earlier = await client.create('notes', { title: 'Zuerst eingereiht' })

    vi.useFakeTimers({ toFake: ['Date'] })

    try {
      vi.setSystemTime(new Date(Date.now() - 60 * 60 * 1000))

      const later = await client.create('notes', { title: 'Mit zurückgestellter Uhr' })

      if (earlier.outcome !== 'queued' || later.outcome !== 'queued') {
        throw new Error('A note was refused on the device.')
      }

      // Queued later, it goes later, whatever the clock said, and so the
      // server stamps it.
      const before = client.isRecordedAfter('notes', later.id, 'notes', earlier.id)

      server.push = push
      await client.synchronise().catch(() => undefined)

      expect(client.status().pending).toBe(0)
      expect(before).toBe(true)
      expect(server.sent.at(-1)?.map((operation) => operation.recordId)).toEqual([
        earlier.id,
        later.id,
      ])
      expect(client.isRecordedAfter('notes', later.id, 'notes', earlier.id)).toBe(true)
      expect(client.isRecordedAfter('notes', earlier.id, 'notes', later.id)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a record made and removed on the device among the binned, as it stood before (opengewerk#937)', async () => {
    const client = await start()

    server.push = () => Promise.reject(new TypeError('Failed to fetch'))

    const made = await client.create('notes', { title: 'Nur hier' })

    if (made.outcome !== 'queued') {
      throw new Error('The note was refused on the device.')
    }

    await client.update('notes', made.id, { title: 'Nur hier, geändert' })
    await client.remove('notes', made.id)

    expect(client.get('notes', made.id)).toBeNull()
    expect(client.binned('notes').map((row) => row['title'])).toEqual(['Nur hier, geändert'])
  })

  it('measures the first change of a kind where one is asked for (opengewerk#937)', async () => {
    const client = await start()

    server.push = () => Promise.reject(new TypeError('Failed to fetch'))

    const note = await client.create('notes', { title: 'Vorher' })
    const other = await client.create('notes', { title: 'Dazwischen' })

    if (note.outcome !== 'queued' || other.outcome !== 'queued') {
      throw new Error('A note was refused on the device.')
    }

    await client.remove('notes', note.id)

    expect(client.isRecordedAfter('notes', note.id, 'notes', other.id)).toBe(false)
    expect(client.isRecordedAfter('notes', note.id, 'notes', other.id, 'delete')).toBe(true)
  })

  it('waits on the device without a network, and goes up once there is one', async () => {
    const client = await start()

    server.offline = true

    const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')

    await attach(client, sha256, sizeBytes)
    await client.synchronise()

    expect(server.uploaded.size).toBe(0)
    expect(server.sent).toEqual([])
    expect(client.status().pending).toBe(2)

    server.offline = false
    await client.synchronise()

    expect([...server.uploaded.keys()]).toEqual([sha256])
    expect(client.status().pending).toBe(0)

    // Sent once and not again: the next exchange has nothing left to upload.
    await client.synchronise()
    expect(server.log.filter((entry) => entry.startsWith('upload'))).toHaveLength(1)
  })

  describe('that was sent long ago and is named only now (opengewerk#1388)', () => {
    const day = 24 * 60 * 60 * 1000
    const start0 = Date.UTC(2026, 11, 1)

    afterEach(() => {
      vi.restoreAllMocks()
    })

    /** How often the photo went up. */
    const uploads = () => server.log.filter((entry) => entry.startsWith('upload')).length

    /** Sends a photo with nothing that names it, and names it after so many days. */
    async function namedAfter(days: number) {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const client = await start()
      const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')

      await client.synchronise()
      expect(uploads()).toBe(1)

      clock.mockReturnValue(start0 + days * day)
      await attach(client, sha256, sizeBytes)
      await client.synchronise()
      expect(client.status().pending).toBe(0)

      return { client, clock, sha256, sizeBytes }
    }

    it('goes up again ahead of the record, before the server lets go of it', async () => {
      expect(fileSentAgainAfterDays).toBeLessThan(unfiledFileDays)

      const { client, sha256, sizeBytes } = await namedAfter(fileSentAgainAfterDays + 1)
      const parcel = server.log.findIndex((entry) => entry.includes('parcels'))

      expect(uploads()).toBe(2)
      expect(server.log.lastIndexOf(`upload ${sha256.slice(0, 8)}`)).toBeLessThan(parcel)

      // It counts as sent just now: naming it once more sends nothing.
      await attach(client, sha256, sizeBytes)
      await client.synchronise()
      expect(uploads()).toBe(2)
    })

    it('goes up again when the tab slept between the answer of the server and the note of it', async () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const client = await start()
      const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')
      const upload = server.upload.bind(server)

      server.upload = async (...sent) => {
        await upload(...sent)
        clock.mockReturnValue(start0 + (unfiledFileDays + 1) * day)
      }
      await client.synchronise()
      server.upload = upload
      expect(uploads()).toBe(1)

      await attach(client, sha256, sizeBytes)
      await client.synchronise()
      expect(uploads()).toBe(2)
      expect(client.status().pending).toBe(0)
    })

    it('goes up again ahead of a record made while another file was going up', async () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const client = await start()
      const old = await client.keepFile(photo, 'image/jpeg')

      await client.synchronise()
      clock.mockReturnValue(start0 + (fileSentAgainAfterDays + 1) * day)

      const other = new TextEncoder().encode('another photo').buffer as ArrayBuffer
      const upload = server.upload.bind(server)
      let made = false

      await client.keepFile(other, 'image/jpeg')
      server.upload = async (sha256, bytes, mediaType) => {
        await upload(sha256, bytes, mediaType)

        // While it was going up: a record that names the file of long ago.
        if (!made) {
          made = true
          await attach(client, old.sha256, old.sizeBytes)
        }
      }
      await client.synchronise()

      const parcel = server.log.findIndex((entry) => entry.includes('parcels'))

      expect(client.status().pending).toBe(0)
      expect(uploads()).toBe(3)
      expect(server.log.lastIndexOf(`upload ${old.sha256.slice(0, 8)}`)).toBeLessThan(parcel)
    })

    it.each([
      ['the tab slept for days', unfiledFileDays + 1],
      ['the clock was turned back', -1],
    ])('goes up again when %s between two parts of the push', async (_what, then) => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const client = await start()
      const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')

      await client.synchronise()
      expect(uploads()).toBe(1)

      // Named a day before it would go up again, behind a note that fills the
      // first part alone.
      clock.mockReturnValue(start0 + (fileSentAgainAfterDays - 1) * day)
      server.offline = true
      await client.create('notes', { title: 'x'.repeat(largestTransmission) })
      await attach(client, sha256, sizeBytes)
      // The rounds the changes asked for end here, so that nothing but the
      // one below is left to ask for the next.
      await client.synchronise()
      server.offline = false

      const push = server.push.bind(server)
      let slept = false

      server.push = async (deviceId, operations) => {
        const receipts = await push(deviceId, operations)

        if (!slept) {
          slept = true
          clock.mockReturnValue(start0 + then * day)
        }

        return receipts
      }
      await client.synchronise()

      expect(uploads()).toBe(2)
      expect(server.log.lastIndexOf(`upload ${sha256.slice(0, 8)}`)).toBeLessThan(
        server.log.findIndex((entry) => entry.includes('parcels')),
      )
      expect(client.status().pending).toBe(0)
      // The first part went once: what the server answered is not sent again.
      expect(server.operations()).toHaveLength(3)
    })

    it('counts a refusal as no sending, and sends the file once somebody picks it anew', async () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const store = await openLocalStore(`files${String((counter += 1))}`)
      const client = await SyncClient.start({
        store,
        transport: server,
        writer: server,
        rules,
        deviceId: 'phone',
        entities: ['notes', 'parcels'],
        onSignedOut: () => {},
      })

      server.refuseUploads = new RequestRefused(413, 'Die Datei ist größer als 25 MB.', {})

      const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')

      await client.synchronise()
      server.refuseUploads = null

      // Not sent, however long ago the refusal was.
      clock.mockReturnValue(start0 + (fileSentAgainAfterDays + 1) * day)
      expect(await store.sendAgain([sha256], Date.now())).toBe(0)
      await attach(client, sha256, sizeBytes)
      await client.synchronise()
      expect(uploads()).toBe(0)
      expect(client.status().pending).toBe(0)

      await client.keepFile(photo, 'image/jpeg')
      await client.synchronise()
      expect(uploads()).toBe(1)
    })

    it('goes once more when somebody picks it anew while the refusal is on its way', async () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const client = await start()
      const upload = server.upload.bind(server)
      let asked = 0

      await client.keepFile(photo, 'image/jpeg')
      server.upload = async (...sent) => {
        asked += 1

        if (asked === 1) {
          clock.mockReturnValue(start0 + 1000)
          await client.keepFile(photo, 'image/jpeg')

          throw new RequestRefused(422, 'In der Datei steckt ein Virus.', {})
        }

        await upload(...sent)
      }
      await client.synchronise()
      await client.synchronise()

      expect(asked).toBe(2)
      expect(uploads()).toBe(1)

      await client.synchronise()
      expect(asked).toBe(2)
    })

    /**
     * A round with a file and its record made just now, stopped between the
     * look for files sent long ago and the push, where `then` happens.
     */
    async function beforeThePush(
      then: (
        client: SyncClient,
        old: { sha256: string; sizeBytes: number },
        store: LocalStore,
      ) => Promise<void>,
    ) {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const store = await openLocalStore(`files${String((counter += 1))}`)
      const client = await SyncClient.start({
        store,
        transport: server,
        writer: server,
        rules,
        deviceId: 'phone',
        entities: ['notes', 'parcels'],
        onSignedOut: () => {},
      })
      const old = await client.keepFile(photo, 'image/jpeg')

      await client.synchronise()
      clock.mockReturnValue(start0 + (fileSentAgainAfterDays + 1) * day)
      server.offline = true

      const other = new TextEncoder().encode('another photo').buffer as ArrayBuffer
      const made = await client.keepFile(other, 'image/jpeg')

      await attach(client, made.sha256, made.sizeBytes)
      await client.synchronise()
      server.offline = false

      const sendAgain = store.sendAgain.bind(store)
      let done = false

      store.sendAgain = async (hashes, sentBefore) => {
        const waiting = await sendAgain(hashes, sentBefore)

        if (!done && server.uploaded.has(made.sha256)) {
          done = true
          await then(client, old, store)
        }

        return waiting
      }
      await client.synchronise()
      expect(done).toBe(true)
      expect(client.status().pending).toBe(0)

      return { old }
    }

    it('goes up again ahead of a record made just before the push', async () => {
      const { old } = await beforeThePush((client, { sha256, sizeBytes }) =>
        attach(client, sha256, sizeBytes),
      )
      const naming = server
        .operations()
        .filter((operation) => operation.patches.some((patch) => patch.to === old.sha256))

      expect(naming).toHaveLength(1)
      expect(uploads()).toBe(3)
      expect(server.log.lastIndexOf(`upload ${old.sha256.slice(0, 8)}`)).toBeLessThan(
        server.log.findLastIndex((entry) => entry.includes('parcels')),
      )
    })

    it('sends nothing that was let go of just before the push', async () => {
      await beforeThePush(async (client, _old, store) => {
        const parcel = (await store.readOutbox()).find(
          (operation) => operation.entity === 'parcels',
        )

        if (parcel === undefined) {
          throw new Error('No parcel waits.')
        }

        // Not awaited: it ends with a round of its own, after this one.
        void client.discard(parcel.id)
        await vi.waitFor(async () => {
          expect(await store.readOutbox()).toHaveLength(1)
          expect(client.status().pending).toBe(1)
        })
      })

      expect(server.operations().map((operation) => operation.entity)).toEqual(['notes'])
    })

    it('goes up again when the clock was turned back past the time it was sent', async () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const client = await start()
      const kept = await client.keepFile(photo, 'image/jpeg')

      await client.synchronise()
      clock.mockReturnValue(start0 - day)
      await attach(client, kept.sha256, kept.sizeBytes)
      await client.synchronise()

      expect(uploads()).toBe(2)
    })

    it('leaves nothing behind of when it was sent once it is dropped', async () => {
      const store = await openLocalStore(`files${String((counter += 1))}`)
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }

      // From the server first, which never goes up, then dropped and made here.
      await store.keepFile(file, false)
      expect(await store.sendAgain([sha256], Date.now() + day)).toBe(0)
      expect(await store.dropFile(sha256)).toBe(true)
      expect(await store.readMeta(`sent:${sha256}`)).toBeNull()

      await store.keepFile(file, true)
      await store.fileSent(sha256)
      expect(await notedFor(store, sha256)).toEqual({ '': expect.any(Number) as number })
      store.close()
    })

    it('keeps when another tab sent it over a refusal that comes later', async () => {
      const store = await openLocalStore(`files${String((counter += 1))}`, 'anna')
      const sha256 = hashOf(photo)

      await store.keepFile({ sha256, bytes: photo, mediaType: 'image/jpeg' }, true)

      const [listed] = await store.waitingFiles()

      // The other tab sent it, and has the answer.
      await store.fileSent(sha256)
      await store.fileRefused(sha256, listed?.since ?? 0)

      expect(await notedFor(store, sha256)).toEqual({ anna: expect.any(Number) as number })
      expect(await store.sendAgain([sha256], Date.now() + day)).toBe(1)
      store.close()
    })

    it('keeps when another tab sent it over a later refusal, also while it waits for somebody else', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const berts = await openLocalStore(name, 'bert')

      await berts.keepFile(file, true)
      berts.close()

      const annas = await openLocalStore(name, 'anna')

      await annas.keepFile(file, true)

      const [listed] = await annas.waitingFiles()

      // The row stays for Bert, with the same time.
      await annas.fileSent(sha256)
      await annas.fileRefused(sha256, listed?.since ?? 0)

      expect(await notedFor(annas, sha256)).toEqual({ anna: expect.any(Number) as number })
      annas.close()
    })

    it('counts a refusal although somebody else picked the same file meanwhile', async () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const annas = await openLocalStore(name, 'anna')

      await annas.keepFile(file, true)

      const [annasFile] = await annas.waitingFiles()
      const berts = await openLocalStore(name, 'bert')

      clock.mockReturnValue(start0 + 1000)
      await berts.keepFile(file, true)
      clock.mockReturnValue(start0 + 2000)
      await annas.fileRefused(sha256, annasFile?.since ?? 0)

      expect(await annas.waitingFiles()).toEqual([])
      expect(await notedFor(berts, sha256)).toEqual({ anna: 'refused' })

      // His still goes, and an answer for it from before he picked it again
      // does not count.
      const [bertsFile] = await berts.waitingFiles()

      await berts.keepFile(file, true)
      await berts.fileRefused(sha256, bertsFile?.since ?? 0)

      expect((await berts.waitingFiles()).map((each) => each.since)).toEqual([start0 + 2000])
      expect(await notedFor(berts, sha256)).toEqual({ anna: 'refused' })
      annas.close()
      berts.close()
    })

    it('waits for whoever is left since they picked it, not since the other did', async () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const berts = await openLocalStore(name, 'bert')

      await berts.keepFile(file, true)

      const [listed] = await berts.waitingFiles()
      const annas = await openLocalStore(name, 'anna')

      clock.mockReturnValue(start0 + 1000)
      await annas.keepFile(file, true)

      const carlas = await openLocalStore(name, 'carla')
      const since = async (store: LocalStore) =>
        (await store.waitingFiles()).map((each) => each.since)

      clock.mockReturnValue(start0 + 2000)
      await carlas.keepFile(file, true)

      // One of three done, then one of two.
      await annas.fileSent(sha256)
      expect([await since(berts), await since(carlas)]).toEqual([[start0], [start0 + 2000]])
      await carlas.fileSent(sha256)
      expect(await since(berts)).toEqual([start0])

      // The answer Bert's tab waited for all the while is the one for this row.
      await berts.fileRefused(sha256, listed?.since ?? 0)

      expect(await berts.waitingFiles()).toEqual([])
      expect(await notedFor(carlas, sha256)).toEqual({
        anna: start0 + 2000,
        bert: 'refused',
        carla: start0 + 2000,
      })
      annas.close()
      berts.close()
      carlas.close()
    })

    it('keeps apart for each account what became of the same file', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const refusedFor = async (person: string) => {
        const store = await openLocalStore(name, person)

        await store.keepFile(file, true)
        await store.queue({
          id: person as Operation['id'],
          deviceId: 'phone',
          entity: 'parcels',
          recordId: `parcel-${person}`,
          kind: 'create',
          baseVersion: null,
          recordedAt: new Date(start0),
          patches: [{ field: 'sha256', from: null, to: sha256 }],
        })

        const [listed] = await store.waitingFiles()

        await store.fileRefused(sha256, listed?.since ?? 0)
        store.close()
      }

      await refusedFor('anna')
      await refusedFor('bert')

      // Refused for both: what came for Bert does not have Anna's sent again.
      const back = await openLocalStore(name, 'anna')

      expect(await back.sendAgain([sha256], Date.now() + day)).toBe(0)

      // Picked anew by her, it goes for her, and stays refused for Bert.
      await back.keepFile(file, true)
      expect((await back.waitingFiles()).map((each) => each.sha256)).toEqual([sha256])
      await back.fileSent(sha256)
      back.close()

      const berts = await openLocalStore(name, 'bert')

      expect(await berts.sendAgain([sha256], Date.now() + day)).toBe(0)
      berts.close()
    })

    it('goes up for an account of which nothing is noted, whatever is noted of another', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const annas = await openLocalStore(name, 'anna')

      await annas.keepFile({ sha256, bytes: photo, mediaType: 'image/jpeg' }, true)
      await annas.queue({
        id: 'annas' as Operation['id'],
        deviceId: 'phone',
        entity: 'parcels',
        recordId: 'parcel-anna',
        kind: 'create',
        baseVersion: null,
        recordedAt: new Date(start0),
        patches: [{ field: 'sha256', from: null, to: sha256 }],
      })
      await annas.fileSent(sha256)
      expect(await annas.sendAgain([sha256], Date.now() - day)).toBe(0)
      annas.close()

      // Bert's was sent by a build of before, which noted nothing.
      const berts = await openLocalStore(name, 'bert')

      expect(await berts.sendAgain([sha256], Date.now() - day)).toBe(1)
      berts.close()
    })

    it('takes the time it was sent along when another account takes the store over or leaves', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const annas = await openLocalStore(name, 'anna')

      await annas.keepFile(file, true)
      await annas.fileSent(sha256)
      annas.close()

      const berts = await openLocalStore(name, 'bert')

      expect(await berts.readFile(sha256)).toBeNull()
      expect(await berts.readMeta(`sent:${sha256}`)).toBeNull()

      // Sent, back on the list for a change of theirs, and gone with them.
      await berts.keepFile(file, true)
      await berts.fileSent(sha256)
      expect(await berts.sendAgain([sha256], Date.now() + day)).toBe(1)
      berts.close()

      // A tab of the account signed in since, which `leave` asks for by name.
      const carlas = await openLocalStore(name, 'carla')

      expect(await notedFor(carlas, sha256)).toEqual({ bert: expect.any(Number) as number })
      expect(await carlas.leave('bert', 'carla')).toBe(true)
      expect(await carlas.readMeta(`sent:${sha256}`)).toBeNull()
      carlas.close()
    })

    /**
     * Sent, but the change that names it did not go before the next account
     * signed in on the device: taken off here as well, it was gone on both
     * sides once the server had let go of it.
     */
    it('stays for the change that names it while another account uses the store, and goes with it', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const naming = (id: string): Operation => ({
        deviceId: 'phone',
        id: id as Operation['id'],
        entity: 'parcels',
        recordId: `parcel-${id}`,
        kind: 'create',
        baseVersion: null,
        recordedAt: new Date(start0),
        patches: [{ field: 'sha256', from: null, to: sha256 }],
      })
      const annas = await openLocalStore(name, 'anna')

      await annas.keepFile({ sha256, bytes: photo, mediaType: 'image/jpeg' }, true)
      await annas.fileSent(sha256)
      await annas.queue(naming('annas'))
      annas.close()

      const berts = await openLocalStore(name, 'bert')

      await berts.queue(naming('berts'))
      berts.close()

      // Back again: the bytes are here, and go up again ahead of the change.
      const back = await openLocalStore(name, 'anna')

      expect((await back.readFile(sha256))?.bytes.byteLength).toBe(photo.byteLength)
      expect(await back.sendAgain([sha256], Date.now() + day)).toBe(1)
      await back.fileSent(sha256)
      back.close()

      // Anna signs out for good, and later Bert: it goes with the last who needs it.
      const carlas = await openLocalStore(name, 'carla')

      expect(await carlas.leave('anna', 'carla')).toBe(true)
      expect(await carlas.readFile(sha256)).not.toBeNull()
      // What was noted for Anna went with her.
      expect(await carlas.readMeta(`sent:${sha256}`)).toBeNull()
      expect(await carlas.leave('bert', 'carla')).toBe(true)
      expect(await carlas.readFile(sha256)).toBeNull()
      expect(await carlas.readMeta(`sent:${sha256}`)).toBeNull()
      carlas.close()
    })

    /**
     * The same bytes, wanted by both: Anna's change names them, and Bert
     * looked at them. Taken with Anna's sign out, Bert's tab in the cellar had
     * nothing to show.
     */
    it('stays for the account that fetched it when the one whose change names it signs out', async () => {
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const left = async (name: string) => {
        const annas = await openLocalStore(name, 'anna')

        await annas.keepFile(file, true)
        await annas.fileSent(sha256)
        await annas.queue({
          id: 'annas' as Operation['id'],
          deviceId: 'phone',
          entity: 'parcels',
          recordId: 'parcel-anna',
          kind: 'create',
          baseVersion: null,
          recordedAt: new Date(start0),
          patches: [{ field: 'sha256', from: null, to: sha256 }],
        })
        annas.close()

        const berts = await openLocalStore(name, 'bert')

        await berts.keepFile(file, false)

        return berts
      }

      const berts = await left(`files${String((counter += 1))}`)

      expect(await berts.leave('anna', 'bert')).toBe(true)
      expect(await berts.readFile(sha256)).not.toBeNull()
      // Still as one from the server, which does not go up again.
      expect(await berts.sendAgain([sha256], Date.now() + day)).toBe(0)
      berts.close()

      // With Bert gone from the device it is nobody's but Anna's again.
      const name = `files${String((counter += 1))}`

      ;(await left(name)).close()

      const carlas = await openLocalStore(name, 'carla')

      expect(await carlas.leave('anna', 'carla')).toBe(true)
      expect(await carlas.readFile(sha256)).toBeNull()
      carlas.close()
    })

    it('stays for the account that fetched it when the answer to an upload of the one before comes late', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const annas = await openLocalStore(name, 'anna')

      await annas.keepFile(file, true)
      await annas.queue({
        id: 'annas' as Operation['id'],
        deviceId: 'phone',
        entity: 'parcels',
        recordId: 'parcel-anna',
        kind: 'create',
        baseVersion: null,
        recordedAt: new Date(start0),
        patches: [{ field: 'sha256', from: null, to: sha256 }],
      })

      // Bert signs in in another tab while the photo is on its way.
      const berts = await openLocalStore(name, 'bert')

      await berts.keepFile(file, false)
      await annas.fileSent(sha256)
      expect(await annas.countWaitingFiles()).toBe(0)
      annas.close()

      expect(await berts.leave('anna', 'bert')).toBe(true)
      expect(await berts.readFile(sha256)).not.toBeNull()
      expect(await berts.sendAgain([sha256], Date.now() + day)).toBe(0)
      berts.close()
    })

    it('goes with the one who sent it when the answer to their change comes late as well', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const annas = await openLocalStore(name, 'anna')
      const id = 'annas' as Operation['id']

      await annas.keepFile({ sha256, bytes: photo, mediaType: 'image/jpeg' }, true)
      await annas.queue({
        id,
        deviceId: 'phone',
        entity: 'parcels',
        recordId: 'parcel-anna',
        kind: 'create',
        baseVersion: null,
        recordedAt: new Date(start0),
        patches: [{ field: 'sha256', from: null, to: sha256 }],
      })

      // Bert signs in in another tab while both are on their way.
      const berts = await openLocalStore(name, 'bert')

      await annas.fileSent(sha256)
      await annas.dequeue([id])
      annas.close()

      expect(await berts.readFile(sha256)).not.toBeNull()
      expect(await berts.leave('anna', 'bert')).toBe(true)
      expect(await berts.readFile(sha256)).toBeNull()
      berts.close()
    })

    it('stays for the account that has yet to send it when the one who sent the same signs out', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const annas = await openLocalStore(name, 'anna')

      await annas.keepFile(file, true)

      // Bert picks the same photo while hers is on its way.
      const berts = await openLocalStore(name, 'bert')

      await berts.keepFile(file, true)
      await annas.fileSent(sha256)
      annas.close()

      expect(await berts.leave('anna', 'bert')).toBe(true)
      expect((await berts.waitingFiles()).map((each) => each.sha256)).toEqual([sha256])
      berts.close()
    })

    /**
     * Only who stored a file may name it, and once the server let go of
     * Anna's nothing says any more that she did. What Bert did with the same
     * bytes on this device does not send hers.
     */
    it.each([
      ['sent it', true, true],
      ['fetched it', false, false],
      ['has it waiting', true, false],
    ])('goes up again for its person when somebody else %s a moment ago', async (_, made, sent) => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const annas = await openLocalStore(name, 'anna')

      await annas.keepFile(file, true)
      await annas.fileSent(sha256)
      await annas.queue({
        id: 'annas' as Operation['id'],
        deviceId: 'phone',
        entity: 'parcels',
        recordId: 'parcel-anna',
        kind: 'create',
        baseVersion: null,
        recordedAt: new Date(start0),
        patches: [{ field: 'sha256', from: null, to: sha256 }],
      })
      annas.close()
      clock.mockReturnValue(start0 + (unfiledFileDays + 1) * day)

      const berts = await openLocalStore(name, 'bert')

      await berts.keepFile(file, made)

      if (sent) {
        await berts.fileSent(sha256)
      }

      berts.close()

      const back = await openLocalStore(name, 'anna')

      expect(await back.waitingHashes()).toEqual(new Set())
      expect(await back.sendAgain([sha256], start0 + day)).toBe(1)
      expect(await back.waitingHashes()).toEqual(new Set([sha256]))
      expect((await back.waitingFiles()).map((each) => each.sha256)).toEqual([sha256])
      await back.fileSent(sha256)
      expect(await back.countWaitingFiles()).toBe(0)
      // Noted as hers, over what Bert noted, so not once more in every round.
      expect(await back.sendAgain([sha256], start0 + day)).toBe(0)
      back.close()

      // Hers went up, and one of Bert's that waited still does.
      const again = await openLocalStore(name, 'bert')

      expect(await again.countWaitingFiles()).toBe(made && !sent ? 1 : 0)
      again.close()
    })

    it('waits for each of two people who made the same one, until each sent or left it', async () => {
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const made = async (name: string) => {
        for (const person of ['anna', 'bert', 'anna']) {
          const store = await openLocalStore(name, person)

          await store.keepFile(file, true)
          expect(await store.countWaitingFiles()).toBe(1)
          store.close()
        }

        const store = await openLocalStore(name, 'carla')

        expect([await store.waitingOf('anna'), await store.waitingOf('bert')]).toEqual([1, 1])
        expect(await store.countWaitingFiles()).toBe(0)

        return store
      }

      for (const [first, second] of [
        ['anna', 'bert'],
        ['bert', 'anna'],
      ] as const) {
        const carlas = await made(`files${String((counter += 1))}`)

        expect(await carlas.leave(first, 'carla')).toBe(true)
        expect([await carlas.waitingOf(first), await carlas.waitingOf(second)]).toEqual([0, 1])
        expect(await carlas.readFile(sha256)).not.toBeNull()
        expect(await carlas.leave(second, 'carla')).toBe(true)
        expect(await carlas.waitingOf(second)).toBe(0)
        expect(await carlas.readFile(sha256)).toBeNull()
        carlas.close()
      }
    })

    it('is waited for as well when another tab put it back on the list', async () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const name = `files${String((counter += 1))}`
      const store = await openLocalStore(name)
      const otherTab = await openLocalStore(name)
      const sha256 = hashOf(photo)

      await store.keepFile({ sha256, bytes: photo, mediaType: 'image/jpeg' }, true)
      await store.fileSent(sha256)
      clock.mockReturnValue(start0 + 2 * day)

      expect(await otherTab.sendAgain([sha256], start0 + day)).toBe(1)
      expect(await store.sendAgain([sha256, hashOf(new ArrayBuffer(1))], start0 + day)).toBe(1)
      expect(await store.countWaitingFiles()).toBe(1)
      store.close()
      otherTab.close()
    })

    it('does not go up again while the server still has it for certain', async () => {
      await namedAfter(fileSentAgainAfterDays - 1)

      expect(uploads()).toBe(1)
    })

    it('does not go up when it came from the server', async () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start0)
      const client = await start()

      await client.rememberFile(hashOf(photo), photo, 'image/jpeg')
      clock.mockReturnValue(start0 + 2 * unfiledFileDays * day)
      await attach(client, hashOf(photo), photo.byteLength)
      await client.synchronise()

      expect(uploads()).toBe(0)
      expect(client.status().pending).toBe(0)
    })

    it('goes up again when its person sent it once and opened it since', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const annas = await openLocalStore(name, 'anna')

      vi.spyOn(Date, 'now').mockReturnValue(start0)
      await annas.keepFile(file, true)
      await annas.fileSent(sha256)
      await annas.keepFile(file, false)
      expect(await annas.sendAgain([sha256], start0 + day)).toBe(1)
      annas.close()
    })

    it('goes up again when an earlier build sent it and kept no time', async () => {
      const name = `files${String((counter += 1))}`
      const store = await openLocalStore(name)

      await store.keepFile({ sha256: hashOf(photo), bytes: photo, mediaType: 'image/jpeg' }, true)
      // What a build before did when the server had it: off the list and nothing else.
      await new Promise<void>((resolve, reject) => {
        const opening = indexedDB.open(`opengewerk.${name}`)

        opening.onerror = () => {
          reject(new Error('The store did not open.'))
        }
        opening.onsuccess = () => {
          const transaction = opening.result.transaction(['uploads'], 'readwrite')

          transaction.objectStore('uploads').clear()
          transaction.oncomplete = () => {
            opening.result.close()
            resolve()
          }
        }
      })

      const client = await SyncClient.start({
        store,
        transport: server,
        writer: server,
        rules,
        deviceId: 'phone',
        entities: ['notes', 'parcels'],
        onSignedOut: () => {},
      })

      await client.synchronise()
      expect(uploads()).toBe(0)

      await attach(client, hashOf(photo), photo.byteLength)
      await client.synchronise()
      expect(uploads()).toBe(1)
    })
  })

  it('is let go when the server refuses it, and the rest of the outbox still goes', async () => {
    const client = await start()

    server.refuseUploads = new RequestRefused(413, 'Die Datei ist größer als 25 MB.', {})

    const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')

    await attach(client, sha256, sizeBytes)
    await client.synchronise()

    expect(server.operations().map((operation) => operation.entity)).toEqual(['notes', 'parcels'])

    // Not tried again: the answer would be the same.
    server.refuseUploads = null
    await client.synchronise()
    expect(server.uploaded.size).toBe(0)
  })

  it('names the account it waits for, and stays over a 409 that says another is signed in', async () => {
    const client = await SyncClient.start({
      store: await openLocalStore(`files${String((counter += 1))}`, 'anna'),
      transport: server,
      writer: server,
      rules,
      deviceId: 'phone',
      entities: ['notes', 'parcels'],
      onSignedOut: () => {},
    })
    const accounts: (string | undefined)[] = []
    const upload = server.upload.bind(server)

    server.upload = (sha256: string, bytes: ArrayBuffer, mediaType: string, account?: string) => {
      accounts.push(account)

      return upload(sha256, bytes, mediaType)
    }
    server.refuseUploads = new RequestRefused(409, 'Diese Datei gehört zu einem anderen Konto.', {})

    const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')

    await attach(client, sha256, sizeBytes)
    await client.synchronise()

    expect(server.sent).toEqual([])

    server.refuseUploads = null
    await client.synchronise()

    expect([...server.uploaded.keys()]).toEqual([sha256])
    expect(new Set(accounts)).toEqual(new Set(['anna']))
  })

  it('stays on the device over a 403, which refuses the request and not the file (#254)', async () => {
    const client = await start()

    server.refuseUploads = new RequestRefused(403, 'Kein Zugang zu diesem Mandanten.', {})

    const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')

    await attach(client, sha256, sizeBytes)
    await client.synchronise()

    expect(client.status().trouble).toBe('Kein Zugang zu diesem Mandanten.')
    expect(server.sent).toEqual([])

    server.refuseUploads = null
    await client.synchronise()

    expect([...server.uploaded.keys()]).toEqual([sha256])
    expect(client.status().pending).toBe(0)
  })

  it('stays on the device while the server says not now, over a 429, a 507 or a 500', async () => {
    const client = await start()
    const answers = [
      [429, 'Von diesem Konto ist in der letzten Stunde schon so viel abgelegt worden.'],
      [507, 'Auf dem Speicher für Dateien ist kaum noch Platz frei.'],
      [500, 'Der Server hat die Anfrage abgelehnt (500).'],
    ] as const

    // Refused before the file is kept: making the records asks for an
    // exchange of its own, and that one must not find the server willing.
    server.refuseUploads = new RequestRefused(answers[0][0], answers[0][1], {})

    const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')

    await attach(client, sha256, sizeBytes)

    // The exchange goes on around the file (opengewerk#340): what names no
    // waiting file goes up, and the pull comes down; the version that names
    // the file waits for it.
    const pull = server.pull.bind(server)
    let pulls = 0

    server.pull = (...args: Parameters<typeof pull>) => {
      pulls += 1

      return pull(...args)
    }

    for (const [status, sentence] of answers) {
      server.refuseUploads = new RequestRefused(status, sentence, {})
      const before = pulls

      await client.synchronise()

      expect(client.status().trouble).toBe(sentence)
      expect(JSON.stringify(server.sent)).not.toContain(sha256)
      expect(pulls).toBeGreaterThan(before)
    }

    server.refuseUploads = null
    await client.synchronise()

    expect([...server.uploaded.keys()]).toEqual([sha256])
    expect(client.status().pending).toBe(0)
  })

  it('sends no further file in a round once the server said not now to one (opengewerk#340)', async () => {
    const client = await start()

    server.refuseUploads = new RequestRefused(503, 'Der Virenscanner startet noch.', {})

    for (const text of ['eins', 'zwei', 'drei']) {
      await client.keepFile(new TextEncoder().encode(text).buffer, 'text/plain')
    }

    const upload = server.upload.bind(server)
    let tried = 0

    server.upload = (...args: Parameters<typeof upload>) => {
      tried += 1

      return upload(...args)
    }

    await client.synchronise()

    expect(tried).toBe(1)
    expect(client.status().trouble).toBe('Der Virenscanner startet noch.')
    // An open page sends it again by itself (#1460).
    expect(client.status().passes).toBe(true)

    server.refuseUploads = null
    await client.synchronise()

    expect(server.uploaded.size).toBe(3)
    expect(client.status().passes).toBe(false)
  })

  it('goes on with the next file when the scanner could not check one, and sends that one last (#1285)', async () => {
    const client = await start()
    const files = ['eins', 'zwei', 'drei'].map(
      (text) => new TextEncoder().encode(text).buffer as ArrayBuffer,
    )

    // Kept one after the other, so that the one the scanner fails on is
    // first in the order the files go up in.
    const clock = vi.spyOn(Date, 'now')

    for (const [index, bytes] of files.entries()) {
      clock.mockReturnValue(1_000 + index)
      await client.keepFile(bytes, 'text/plain')
    }

    clock.mockRestore()

    const [stuck, second, third] = files.map(hashOf) as [string, string, string]
    const upload = server.upload.bind(server)
    const tried: string[] = []
    let refusing = true

    server.upload = (...args: Parameters<typeof upload>) => {
      tried.push(args[0])

      // The first file is the one the scanner fails on, every time.
      return refusing && args[0] === stuck
        ? Promise.reject(
            new RequestRefused(503, 'Der Virenscanner konnte die Datei nicht prüfen.', {
              statusCode: 503,
              code: fileNotChecked,
            }),
          )
        : upload(...args)
    }

    await client.synchronise()

    // The ones after it went up, and the one refused waits on the device.
    expect(tried).toEqual([stuck, second, third])
    expect([...server.uploaded.keys()].sort()).toEqual([second, third].sort())
    expect(client.status().trouble).toBe('Der Virenscanner konnte die Datei nicht prüfen.')

    // A file kept after it goes ahead of it in the next round.
    const later = new TextEncoder().encode('vier').buffer as ArrayBuffer

    await client.keepFile(later, 'text/plain')
    tried.length = 0
    refusing = false
    await client.synchronise()

    expect(tried).toEqual([hashOf(later), stuck])
    expect(server.uploaded.size).toBe(4)
  })

  it('ends the round at a second file the scanner cannot check, as it then fails on every file (#1285)', async () => {
    const client = await start()

    for (const text of ['eins', 'zwei', 'drei', 'vier']) {
      await client.keepFile(new TextEncoder().encode(text).buffer, 'text/plain')
    }

    let tried = 0

    server.upload = () => {
      tried += 1

      return Promise.reject(
        new RequestRefused(503, 'Der Virenscanner konnte die Datei nicht prüfen.', {
          statusCode: 503,
          code: fileNotChecked,
        }),
      )
    }

    await client.synchronise()
    expect(tried).toBe(2)

    // The next round alike: one let pass, the second ends it.
    tried = 0
    await client.synchronise()
    expect(tried).toBe(2)
    expect(server.uploaded.size).toBe(0)
  })

  it('puts the second file the scanner could not check behind the others as well (#1285)', async () => {
    const client = await start()
    const files = ['eins', 'zwei', 'drei', 'vier'].map(
      (text) => new TextEncoder().encode(text).buffer as ArrayBuffer,
    )
    const clock = vi.spyOn(Date, 'now')

    for (const [index, bytes] of files.entries()) {
      clock.mockReturnValue(1_000 + index)
      await client.keepFile(bytes, 'text/plain')
    }

    clock.mockRestore()

    // The first three are files the scanner fails on, the fourth goes.
    const [first, second, third, fine] = files.map(hashOf) as [string, string, string, string]
    const upload = server.upload.bind(server)
    const tried: string[] = []

    server.upload = (...args: Parameters<typeof upload>) => {
      tried.push(args[0])

      return args[0] === fine
        ? upload(...args)
        : Promise.reject(
            new RequestRefused(503, 'Der Virenscanner konnte die Datei nicht prüfen.', {
              statusCode: 503,
              code: fileNotChecked,
            }),
          )
    }

    await client.synchronise()
    expect(tried).toEqual([first, second])

    // Both refused go behind the two not tried yet, and the fourth goes up.
    tried.length = 0
    await client.synchronise()
    expect(tried).toEqual([third, fine, first])
    expect([...server.uploaded.keys()]).toEqual([fine])
  })

  it('takes turns among the files the scanner could not check, so that two always refused hold back no third (#1285)', async () => {
    const client = await start()
    const files = ['eins', 'zwei', 'drei'].map(
      (text) => new TextEncoder().encode(text).buffer as ArrayBuffer,
    )
    const clock = vi.spyOn(Date, 'now')

    for (const [index, bytes] of files.entries()) {
      clock.mockReturnValue(1_000 + index)
      await client.keepFile(bytes, 'text/plain')
    }

    clock.mockRestore()

    const [first, second, third] = files.map(hashOf) as [string, string, string]
    const upload = server.upload.bind(server)
    const tried: string[] = []
    // The first two the scanner fails on every time, the third for a while.
    let thirdFails = true

    server.upload = (...args: Parameters<typeof upload>) => {
      tried.push(args[0])

      return args[0] === third && !thirdFails
        ? upload(...args)
        : Promise.reject(
            new RequestRefused(503, 'Der Virenscanner konnte die Datei nicht prüfen.', {
              statusCode: 503,
              code: fileNotChecked,
            }),
          )
    }

    await client.synchronise()
    expect(tried).toEqual([first, second])

    tried.length = 0
    await client.synchronise()
    expect(tried).toEqual([third, first])

    // Now each of the three has been refused; the one refused longest ago
    // goes first, and the third gets its turn.
    thirdFails = false
    tried.length = 0
    await client.synchronise()
    expect(tried).toEqual([second, third, first])
    expect([...server.uploaded.keys()]).toEqual([third])
  })

  describe('that comes in damaged at the server (opengewerk#1435)', () => {
    const damaged = () =>
      Promise.reject(
        new RequestRefused(422, 'Der Inhalt passt nicht zu seiner Prüfsumme.', {
          statusCode: 422,
          code: fileDamaged,
        }),
      )

    /** What the server got of the changes, by their kind of record. */
    const sent = () => server.operations().map((operation) => operation.entity)

    /** The uploads the server was asked for; as long as `fails` says so, a photo comes in damaged. */
    function triedWhile(fails: () => boolean, which: readonly ArrayBuffer[] = [photo]): string[] {
      const upload = server.upload.bind(server)
      const tried: string[] = []

      server.upload = (...args: Parameters<typeof upload>) => {
        if (server.offline) {
          return upload(...args)
        }

        tried.push(args[0])

        return which.some((bytes) => hashOf(bytes) === args[0]) && fails()
          ? damaged()
          : upload(...args)
      }

      return tried
    }

    /** Does this without a connection, so that every exchange after it is one the test asks for. */
    async function withoutConnection(
      client: SyncClient,
      work: () => Promise<unknown>,
    ): Promise<void> {
      server.offline = true
      await work()
      // The exchange the work asked for has ended before the connection is back.
      await client.synchronise()
      server.offline = false
    }

    it('goes once more with the next exchange, ahead of what names it, and the others go meanwhile', async () => {
      let fails = true
      const tried = triedWhile(() => fails)
      const client = await start()
      const sha256 = hashOf(photo)
      const other = new TextEncoder().encode('Plan').buffer as ArrayBuffer

      await withoutConnection(client, async () => {
        const { sizeBytes } = await client.keepFile(photo, 'image/jpeg')

        await client.keepFile(other, 'text/plain')
        await attach(client, sha256, sizeBytes)
      })
      await client.synchronise()

      expect(tried.toSorted()).toEqual([sha256, hashOf(other)].toSorted())
      expect([...server.uploaded.keys()]).toEqual([hashOf(other)])
      expect(sent()).toEqual(['notes'])
      // Its few tries are not spent on a page that merely stands open (#1460).
      expect(client.status()).toMatchObject({ troubleKind: 'exchange_refused', passes: false })

      fails = false
      await client.synchronise()

      expect(tried).toHaveLength(3)
      expect(server.uploaded.has(sha256)).toBe(true)
      expect(sent()).toEqual(['notes', 'parcels'])
    })

    it('spends no try on an exchange nobody asked for, however much others change (#1460)', async () => {
      const tried = triedWhile(() => true)
      const client = await start()

      await withoutConnection(client, () => client.keepFile(photo, 'image/jpeg'))
      await client.synchronise()
      expect(tried).toHaveLength(1)

      for (const files of ['new', 'again', 'new', 'again'] as const) {
        await client.synchronise({ files })
      }

      // Nor on the network coming back, which the browser says by itself.
      globalThis.dispatchEvent(new Event('online'))
      await client.synchronise({ files: 'new' })
      expect(tried).toHaveLength(1)
      expect(client.status()).toMatchObject({
        trouble: 'Der Inhalt passt nicht zu seiner Prüfsumme.',
        passes: false,
      })

      await client.synchronise()
      expect(tried).toHaveLength(2)
    })

    it.each([
      ['came in damaged', 422],
      ['could not be taken just then', 503],
    ])(
      'is no trouble any more once another tab has sent one that %s (#1460)',
      async (_, status) => {
        const name = `tabs${String(status)}`
        let fails = true
        const upload = server.upload.bind(server)

        server.upload = (...args: Parameters<typeof upload>) => {
          if (!fails || server.offline) {
            return upload(...args)
          }

          return status === 422
            ? damaged()
            : Promise.reject(new RequestRefused(503, 'Der Virenscanner startet noch.', {}))
        }

        const client = await start(name)

        await withoutConnection(client, () => client.keepFile(photo, 'image/jpeg'))
        await client.synchronise()
        expect(client.status().troubleKind).toBe('exchange_refused')

        fails = false
        await (await start(name)).synchronise()
        expect(server.uploaded.has(hashOf(photo))).toBe(true)

        await client.synchronise({ files: 'new' })
        expect(client.status()).toMatchObject({ trouble: null, troubleKind: null })
      },
    )

    it('is not read again by an open page as long as nothing else waits (#1460)', async () => {
      const tried = triedWhile(() => true)
      const store = await openLocalStore('unread')
      const client = await startWith(store)

      await withoutConnection(client, () => client.keepFile(photo, 'image/jpeg'))
      await client.synchronise()

      const read = vi.spyOn(store, 'waitingFiles')

      await client.synchronise({ files: 'new' })
      await client.synchronise({ files: 'new' })
      expect(read).not.toHaveBeenCalled()
      expect(tried).toEqual([hashOf(photo)])
      expect(client.status().trouble).not.toBeNull()
    })

    it('does not keep an open page from sending one that another tab took on since (#1460)', async () => {
      const other = new TextEncoder().encode('Plan').buffer as ArrayBuffer
      const tried = triedWhile(() => true)
      const client = await start('since')

      await withoutConnection(client, () => client.keepFile(photo, 'image/jpeg'))
      await client.synchronise()

      const tab = await start('since')

      await withoutConnection(tab, () => tab.keepFile(other, 'text/plain'))
      await client.synchronise({ files: 'new' })
      expect(tried).toEqual([hashOf(photo), hashOf(other)])
      expect(server.uploaded.has(hashOf(other))).toBe(true)
    })

    it('does not keep an open page from sending one that was never tried behind two of them (#1460)', async () => {
      const contents = ['Plan', 'Skizze', 'Aufmaß'].map(
        (text) => new TextEncoder().encode(text).buffer as ArrayBuffer,
      )
      let damages = true
      const tried = triedWhile(() => damages, contents)
      const client = await start()

      await withoutConnection(client, async () => {
        for (const content of contents) {
          await client.keepFile(content, 'text/plain')
        }
      })
      await client.synchronise()
      expect(tried).toHaveLength(2)
      expect(client.status()).toMatchObject({ troubleKind: 'exchange_refused', passes: true })

      const damaged = [...tried]

      damages = false
      await client.synchronise({ files: 'again' })
      expect(tried).toHaveLength(3)
      expect(damaged).not.toContain(tried[2])
      expect([...server.uploaded.keys()]).toEqual([tried[2]])
      expect(client.status()).toMatchObject({ troubleKind: 'exchange_refused', passes: false })
    })

    it('stays behind where the page sends another one again that the scanner could not take (#1460)', async () => {
      const other = new TextEncoder().encode('Plan').buffer as ArrayBuffer
      const tried = triedWhile(() => true)
      const upload = server.upload.bind(server)
      let starting = true

      server.upload = async (...args: Parameters<typeof upload>) => {
        if (starting && !server.offline && args[0] === hashOf(other)) {
          throw new RequestRefused(503, 'Der Virenscanner startet noch.', {})
        }

        await upload(...args)
      }

      const client = await start()

      await withoutConnection(client, async () => {
        await client.keepFile(photo, 'image/jpeg')
        await client.keepFile(other, 'text/plain')
      })
      // Whichever went first: both are tried by the second round.
      await client.synchronise()
      await client.synchronise()
      expect(client.status()).toMatchObject({
        trouble: 'Der Virenscanner startet noch.',
        passes: true,
      })

      const before = tried.filter((sha256) => sha256 === hashOf(photo)).length

      starting = false
      await client.synchronise({ files: 'new' })
      expect(server.uploaded.has(hashOf(other))).toBe(false)

      await client.synchronise({ files: 'again' })
      expect(server.uploaded.has(hashOf(other))).toBe(true)
      expect(tried.filter((sha256) => sha256 === hashOf(photo))).toHaveLength(before)
      expect(client.status()).toMatchObject({
        trouble: 'Der Inhalt passt nicht zu seiner Prüfsumme.',
        passes: false,
      })
    })

    it('is given up after the third time, so that nothing waits behind it for ever', async () => {
      const tried = triedWhile(() => true)
      const client = await start()

      await withoutConnection(client, async () => {
        const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')

        await attach(client, sha256, sizeBytes)
      })

      await client.synchronise()
      await client.synchronise()
      expect(tried).toHaveLength(2)
      expect(sent()).toEqual(['notes'])

      await client.synchronise()
      expect(tried).toHaveLength(3)
      expect(sent()).toEqual(['notes', 'parcels'])

      await client.synchronise()
      expect(tried).toHaveLength(3)
    })

    it('is not refused a second time once it was given up, whoever has it waiting by then', async () => {
      triedWhile(() => true)

      const store = await openLocalStore(`files${String((counter += 1))}`)
      const refused = vi.spyOn(store, 'fileRefused')
      const client = await startWith(store)

      await withoutConnection(client, () => client.keepFile(photo, 'image/jpeg'))
      await client.synchronise()
      await client.synchronise()
      expect(await store.waitingFiles()).toHaveLength(1)
      await client.synchronise()

      expect(await store.waitingFiles()).toEqual([])
      expect(refused).not.toHaveBeenCalled()
    })

    it('is given up after the third time as well when the page is loaded anew each time', async () => {
      const name = `files${String((counter += 1))}`
      const tried = triedWhile(() => true)
      const first = await start(name)

      await withoutConnection(first, async () => {
        const { sha256, sizeBytes } = await first.keepFile(photo, 'image/jpeg')

        await attach(first, sha256, sizeBytes)
      })

      for (const times of [1, 2]) {
        const client = await start(name)

        await client.synchronise()
        expect(tried).toHaveLength(times)
        expect(sent()).toEqual(['notes'])
      }

      const last = await start(name)

      await last.synchronise()
      await last.synchronise()
      expect(tried).toHaveLength(3)
      expect(sent()).toEqual(['notes', 'parcels'])
    })

    it('counts for each person apart, and anew once somebody picks it anew', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const clock = vi.spyOn(Date, 'now')
      const since = async (store: LocalStore) => (await store.waitingFiles())[0]?.since ?? 0

      try {
        clock.mockReturnValue(1_000)
        let store = await openLocalStore(name, 'mia')

        await store.keepFile(file, true)
        expect(await store.fileCameInDamaged(sha256, 1_000, 4)).toBe(1)
        expect(await store.fileCameInDamaged(sha256, 1_000, 4)).toBe(2)
        store.close()

        // Nina has the same file, since the same moment, and begins at one.
        store = await openLocalStore(name, 'nina')
        await store.keepFile(file, true)
        expect(await store.fileCameInDamaged(sha256, await since(store), 4)).toBe(1)
        await store.fileSent(sha256)
        store.close()

        // Done for her, and mia's count is still there.
        store = await openLocalStore(name, 'mia')
        expect(await store.fileCameInDamaged(sha256, await since(store), 4)).toBe(3)

        // Picked anew within the same millisecond, and twice after the clock
        // was set back: no answer for a time before is ever taken for this one.
        for (const back of [0, 1, 1]) {
          const before = await since(store)

          clock.mockReturnValue(before - back)
          await store.keepFile(file, true)
          expect(await since(store)).toBeGreaterThan(before)
          expect(await store.fileCameInDamaged(sha256, before, 4)).toBe(0)
          await store.fileRefused(sha256, before)
          expect(await store.fileCameInDamaged(sha256, await since(store), 4)).toBe(1)
        }

        // Picked anew: an answer for the time before counts no longer.
        clock.mockReturnValue(3_000)
        await store.keepFile(file, true)
        expect(await store.fileCameInDamaged(sha256, 1_000, 4)).toBe(0)
        expect(await store.fileCameInDamaged(sha256, await since(store), 4)).toBe(1)
        store.close()
      } finally {
        clock.mockRestore()
      }
    })

    it('leaves the list with the count that was its last, for that person alone', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const file = { sha256, bytes: photo, mediaType: 'image/jpeg' }
      const since = async (store: LocalStore) => (await store.waitingFiles())[0]?.since ?? 0
      let store = await openLocalStore(name, 'nina')

      await store.keepFile(file, true)
      store.close()
      store = await openLocalStore(name, 'mia')
      await store.keepFile(file, true)

      const listed = await since(store)

      expect(await store.fileCameInDamaged(sha256, listed, 2)).toBe(1)
      expect(await store.waitingFiles()).toHaveLength(1)
      expect(await store.fileCameInDamaged(sha256, listed, 2)).toBe(2)

      // Nothing after it is needed, which a page that is closed now would not do.
      expect(await store.waitingFiles()).toEqual([])
      expect(await store.sendAgain([sha256], Date.now() + 1_000)).toBe(0)
      store.close()

      store = await openLocalStore(name, 'nina')
      expect(await store.waitingFiles()).toHaveLength(1)
      store.close()
    })

    it('keeps its count as well when taking it off the list fails', async () => {
      const sha256 = hashOf(photo)
      const store = await openLocalStore(`files${String((counter += 1))}`, 'mia')

      await store.keepFile({ sha256, bytes: photo, mediaType: 'image/jpeg' }, true)

      const listed = (await store.waitingFiles())[0]?.since ?? 0

      expect(await store.fileCameInDamaged(sha256, listed, 2)).toBe(1)

      // As when the page is closed right then: written, and never committed.
      const remove = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (
        this: IDBObjectStore,
      ) {
        this.transaction.abort()

        throw new Error('The page is closed.')
      })

      try {
        await expect(store.fileCameInDamaged(sha256, listed, 2)).rejects.toThrow()
        expect(remove).toHaveBeenCalled()
      } finally {
        remove.mockRestore()
      }

      expect(await store.waitingFiles()).toHaveLength(1)
      // Counted once and not twice: the count went with the rest.
      expect(await store.fileCameInDamaged(sha256, listed, 4)).toBe(2)
      store.close()
    })

    it('counts from the beginning once it came through', async () => {
      const answers = [true, true, false, true, true]
      const tried = triedWhile(() => answers.shift() ?? false)
      const client = await start()

      await withoutConnection(client, () => client.keepFile(photo, 'image/jpeg'))
      await client.synchronise()
      await client.synchronise()
      await client.synchronise()
      expect(server.uploaded.size).toBe(1)

      // Picked anew, and damaged twice again: it still goes once more.
      await withoutConnection(client, () => client.keepFile(photo, 'image/jpeg'))
      await client.synchronise()
      await client.synchronise()
      expect(tried).toHaveLength(5)
      await client.synchronise()
      expect(tried).toHaveLength(6)
    })

    it('is given up at once where it lies damaged on the device', async () => {
      const name = `files${String((counter += 1))}`
      const sha256 = hashOf(photo)
      const store = await openLocalStore(name)
      const tried = triedWhile(() => true)

      await store.keepFile(
        {
          sha256,
          bytes: new TextEncoder().encode('halb').buffer as ArrayBuffer,
          mediaType: 'image/jpeg',
        },
        true,
      )
      store.close()

      const client = await start(name)

      await client.synchronise()
      await client.synchronise()
      expect(tried).toEqual([sha256])
    })
  })

  it('stays on the device over a 401 as well, and the session is asked for again', async () => {
    let signedOut = 0
    const client = await SyncClient.start({
      store: await openLocalStore(`files${String((counter += 1))}`),
      transport: server,
      writer: server,
      rules,
      deviceId: 'phone',
      entities: ['notes', 'parcels'],
      onSignedOut: () => {
        signedOut += 1
      },
    })

    server.refuseUploads = new RequestRefused(401, 'Keine gültige Anmeldung.', {})

    const { sha256, sizeBytes } = await client.keepFile(photo, 'image/jpeg')

    await attach(client, sha256, sizeBytes)
    await client.synchronise()

    expect(signedOut).toBeGreaterThan(0)
    expect(server.sent).toEqual([])

    server.refuseUploads = null
    await client.synchronise()

    expect([...server.uploaded.keys()]).toEqual([sha256])
  })

  it('is read back from the device, made here or fetched once', async () => {
    const client = await start()
    const { sha256 } = await client.keepFile(photo, 'image/jpeg')
    const preview = new TextEncoder().encode('a small picture').buffer as ArrayBuffer

    await client.rememberFile(hashOf(preview), preview, 'image/jpeg')

    expect(new Uint8Array((await client.readFile(sha256))?.bytes ?? new ArrayBuffer(0))).toEqual(
      new Uint8Array(photo),
    )
    expect((await client.readFile(hashOf(preview)))?.mediaType).toBe('image/jpeg')
    expect(await client.readFile('0'.repeat(64))).toBeNull()

    // A fetched file is nothing to upload.
    await client.synchronise()
    expect(server.uploaded.has(hashOf(preview))).toBe(false)
  })
})

describe('a file fetched to stay on the device (opengewerk-haustechnik#348)', () => {
  const manual = new TextEncoder().encode('%PDF-1.7 Betriebsanleitung').buffer as ArrayBuffer

  it('is kept only with the bytes its hash names', async () => {
    const client = await start()

    expect(await client.rememberChecked(hashOf(manual), manual, 'application/pdf')).toBe(true)
    expect((await client.readFile(hashOf(manual)))?.mediaType).toBe('application/pdf')

    const damaged = new TextEncoder().encode('%PDF-1.7 Betriebsanl').buffer as ArrayBuffer

    expect(await client.rememberChecked('b'.repeat(64), damaged, 'application/pdf')).toBe(false)
    expect(await client.readFile('b'.repeat(64))).toBeNull()
  })

  it('leaves the device when it is no longer wanted, and a file made here never before it is up', async () => {
    const client = await start()
    const { sha256 } = await client.keepFile(photo, 'image/jpeg')

    await client.rememberFile(hashOf(manual), manual, 'application/pdf')

    expect(await client.forgetFile(hashOf(manual))).toBe(true)
    expect(await client.readFile(hashOf(manual))).toBeNull()
    expect(await client.forgetFile(hashOf(manual))).toBe(false)

    // Made here and still waiting: it stays, whoever asks.
    expect(await client.forgetFile(sha256)).toBe(false)
    expect(await client.readFile(sha256)).not.toBeNull()

    // Up on the server, but not the change that names it: it stays as well,
    // since the server may let go of it before that gets there (opengewerk#1388).
    await client.synchronise()
    expect(server.uploaded.has(sha256)).toBe(true)
    server.offline = true
    await attach(client, sha256, photo.byteLength)
    await client.synchronise()
    expect(client.status().pending).toBeGreaterThan(0)
    expect(await client.forgetFile(sha256)).toBe(false)
    expect(await client.readFile(sha256)).not.toBeNull()

    // Once that is through, it may go like any other.
    server.offline = false
    await client.synchronise()
    expect(client.status().pending).toBe(0)
    expect(await client.forgetFile(sha256)).toBe(true)
    expect(await client.readFile(sha256)).toBeNull()
  })
})

describe('the store on a device from before the files', () => {
  it('keeps its records and gains the files', async () => {
    const name = 'before-the-files'

    // Version 1 as it was: records, outbox, conflicts and the meta store.
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(`opengewerk.${name}`, 1)

      request.onupgradeneeded = () => {
        const database = request.result
        const records = database.createObjectStore('records', { keyPath: 'key' })

        records.createIndex('entity', 'entity', { unique: false })
        database.createObjectStore('outbox', { keyPath: 'id' })
        database.createObjectStore('conflicts', { keyPath: 'id' })
        database.createObjectStore('meta', { keyPath: 'key' })
        records.put({
          key: 'shelves::s-1',
          entity: 'shelves',
          id: 's-1',
          values: { id: 's-1', name: 'Hall', version: 1, deletedAt: null },
        })
      }
      request.onsuccess = () => {
        request.result.close()
        resolve()
      }
      request.onerror = () => {
        reject(request.error ?? new Error('version 1 did not open'))
      }
    })

    const store = await openLocalStore(name)

    expect(await store.readAll('shelves')).toEqual([
      { id: 's-1', name: 'Hall', version: 1, deletedAt: null },
    ])

    await store.keepFile({ sha256: hashOf(photo), bytes: photo, mediaType: 'image/jpeg' }, true)

    expect((await store.waitingFiles()).map((file) => file.sha256)).toEqual([hashOf(photo)])

    store.close()
  })
})

describe('the stores on a device', () => {
  it('are named after the tenant, under the name every installation already has', async () => {
    // The name is what a device finds its outbox under after an update. One
    // that changed would leave what somebody wrote in a cellar behind in a
    // database nothing opens any more.
    const store = await openLocalStore('named-tenant')

    await store.writeMeta('cursor', 3)
    store.close()

    const opened = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('opengewerk.named-tenant')

      request.onsuccess = () => {
        resolve(request.result)
      }
      request.onerror = () => {
        reject(request.error ?? new Error('the store did not open'))
      }
    })

    expect([...opened.objectStoreNames]).toContain('outbox')
    opened.close()
  })
})

describe('a photo and its record that waited for nobody', () => {
  it('goes up ahead of its record once the person signed in takes them on', async () => {
    const tenant = `files${String((counter += 1))}`
    const sha256 = hashOf(photo)
    const before = await openLocalStore(tenant)
    const recordedAt = new Date('2026-10-12T08:14:00Z')

    // As a version before 0.5.0 left them: kept and queued for nobody.
    await before.keepFile({ sha256, bytes: photo, mediaType: 'image/jpeg' }, true)
    await before.queue({
      id: '01a1c10c-0000-7000-8000-000000000001' as OperationId,
      entity: 'notes',
      recordId: '01a1c10c-0000-7000-8000-0000000000a1',
      kind: 'create',
      baseVersion: null,
      patches: [{ field: 'title', from: null, to: 'Label' }],
      recordedAt,
      deviceId: 'phone',
    })
    await before.queue({
      id: '01a1c10c-0000-7000-8000-000000000002' as OperationId,
      entity: 'parcels',
      recordId: '01a1c10c-0000-7000-8000-0000000000b1',
      kind: 'create',
      baseVersion: null,
      patches: [
        { field: 'noteId', from: null, to: '01a1c10c-0000-7000-8000-0000000000a1' },
        { field: 'sha256', from: null, to: sha256 },
        { field: 'fileName', from: null, to: 'label.jpg' },
        { field: 'mediaType', from: null, to: 'image/jpeg' },
        { field: 'sizeBytes', from: null, to: photo.byteLength },
      ],
      recordedAt: new Date(recordedAt.getTime() + 1),
      deviceId: 'phone',
    })
    before.close()

    const client = await SyncClient.start({
      store: await openLocalStore(tenant, 'anna'),
      transport: server,
      writer: server,
      rules,
      deviceId: 'phone',
      entities: ['notes', 'parcels'],
      onSignedOut: () => {},
    })

    await client.synchronise()
    expect(server.log.filter((entry) => !entry.startsWith('pull'))).toEqual([])

    await client.adoptUnowned()

    expect(server.log.filter((entry) => !entry.startsWith('pull'))[0]).toBe(
      `upload ${sha256.slice(0, 8)}`,
    )
    expect(server.all('parcels').map((parcel) => parcel['sha256'])).toEqual([sha256])
    expect(client.status().pending).toBe(0)
  })

  it('keeps what stands behind an older change taken on during a round behind it (opengewerk#1388)', async () => {
    const tenant = `files${String((counter += 1))}`
    const before = await openLocalStore(tenant)

    await before.queue({
      deviceId: 'phone',
      id: '01a1c10c-0000-7000-8000-000000000011' as OperationId,
      entity: 'notes',
      recordId: '01a1c10c-0000-7000-8000-0000000000c1',
      kind: 'create',
      baseVersion: null,
      recordedAt: new Date('2026-10-12T08:14:00Z'),
      patches: [{ field: 'title', from: null, to: 'Older' }],
    })
    before.close()

    const store = await openLocalStore(tenant, 'anna')
    const client = await SyncClient.start({
      store,
      transport: server,
      writer: server,
      rules,
      deviceId: 'phone',
      entities: ['notes', 'parcels'],
      onSignedOut: () => {},
    })
    const push = server.push.bind(server)
    const arrived: unknown[] = []

    server.offline = true
    await client.create('notes', { title: 'Newer' })
    await client.synchronise()
    // A file that waits, so that the round asks the store before it pushes.
    await client.keepFile(photo, 'image/jpeg')
    await client.synchronise()
    server.offline = false
    server.push = (deviceId, operations) => {
      arrived.push(...operations.flatMap((each) => each.patches.map((patch) => patch.to)))

      return push(deviceId, operations)
    }

    const waitingHashes = store.waitingHashes.bind(store)
    const readUnowned = store.readUnowned.bind(store)
    let adopting: Promise<void> | undefined

    server.upload = () =>
      Promise.reject(new RequestRefused(503, 'Der Server ist gerade ausgelastet.', {}))
    store.waitingHashes = async () => {
      if (adopting === undefined) {
        adopting = client.adoptUnowned()
        adopting.catch(() => undefined)
        await vi.waitFor(() => {
          expect(client.status().pending).toBe(2)
        })
      }

      return waitingHashes()
    }
    // The list cannot be read again: the next round comes all the same.
    store.readUnowned = () => {
      store.readUnowned = readUnowned

      return Promise.reject(new Error('not read'))
    }
    await client.synchronise()
    expect(adopting).toBeDefined()
    await expect(adopting).rejects.toThrow('not read')

    expect(arrived).toEqual(['Older', 'Newer'])
    expect(client.status().pending).toBe(0)
  })

  it('keeps the next part of a push behind an older change taken on during the first (opengewerk#1388)', async () => {
    const tenant = `files${String((counter += 1))}`
    const before = await openLocalStore(tenant)

    await before.queue({
      deviceId: 'phone',
      id: '01a1c10c-0000-7000-8000-000000000021' as OperationId,
      entity: 'notes',
      recordId: '01a1c10c-0000-7000-8000-0000000000d1',
      kind: 'create',
      baseVersion: null,
      recordedAt: new Date('2026-10-12T08:14:00Z'),
      patches: [{ field: 'title', from: null, to: 'Older' }],
    })
    before.close()

    const client = await SyncClient.start({
      store: await openLocalStore(tenant, 'anna'),
      transport: server,
      writer: server,
      rules,
      deviceId: 'phone',
      entities: ['notes', 'parcels'],
      onSignedOut: () => {},
    })

    server.offline = true
    // Fills the first part alone.
    await client.create('notes', { title: 'x'.repeat(largestTransmission) })
    await client.create('notes', { title: 'Newer' })
    await client.synchronise()
    server.offline = false

    const push = server.push.bind(server)
    let adopting: Promise<void> | undefined

    server.push = async (deviceId, operations) => {
      if (adopting === undefined) {
        adopting = client.adoptUnowned()
        await vi.waitFor(() => {
          expect(client.status().pending).toBe(3)
        })
      }

      return push(deviceId, operations)
    }
    await client.synchronise()
    await adopting

    const titles = server.operations().map((each) => each.patches[0]?.to)

    expect(titles.slice(1)).toEqual(['Older', 'Newer'])
    expect(client.status().pending).toBe(0)
  })

  it('stays when let go of while a change of somebody still names it (opengewerk#1388)', async () => {
    const sha256 = hashOf(photo)
    const naming = (id: string): Operation => ({
      deviceId: 'phone',
      id: id as OperationId,
      entity: 'parcels',
      recordId: `parcel-${id}`,
      kind: 'create',
      baseVersion: null,
      recordedAt: new Date('2026-10-12T08:14:00Z'),
      patches: [{ field: 'sha256', from: null, to: sha256 }],
    })
    const dropped = async (annas: boolean) => {
      const name = `files${String((counter += 1))}`
      const before = await openLocalStore(name)

      await before.keepFile({ sha256, bytes: photo, mediaType: 'image/jpeg' }, true)
      await before.queue(naming('nobodys'))
      before.close()

      const store = await openLocalStore(name, 'anna')

      if (annas) {
        await store.queue(naming('annas'))
      }

      await store.dropUnowned(['nobodys' as OperationId], [sha256])
      expect(await store.readUnowned()).toEqual({ operations: [], files: [] })

      const kept = await store.readFile(sha256)

      store.close()

      return kept !== null
    }

    expect(await dropped(true)).toBe(true)
    expect(await dropped(false)).toBe(false)
  })
})
