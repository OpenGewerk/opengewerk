import type { TenantId } from '@opengewerk/domain'
import {
  type FileScanner,
  type FileStorage,
  newId,
  uploadAllowance,
  UploadLimits,
} from '@opengewerk/platform-server'
import { describe, expect, it } from 'vitest'

import { IncomingFiles } from './incoming-file.js'

/** What the server fetched itself (#1461), on a volume with as much room as a test gives it. */

const scanner: FileScanner = {
  switchedOn: false,
  available: () => Promise.resolve(true),
  scan: () => Promise.resolve({ state: 'clean' }),
}
const identity = {
  tenantId: newId<'tenant'>() as TenantId,
  userId: 'u-1',
} as Parameters<IncomingFiles['takeFetched']>[0]

/** Stores files of six bytes, with this much room above what has to stay free. */
async function taken(room: number, texts: readonly string[] = ['<one/>', '<two/>']) {
  const stored: number[] = []
  const store: FileStorage = {
    put: (bytes) => {
      stored.push(bytes.byteLength)

      return Promise.resolve({ sha256: 'x', sizeBytes: bytes.byteLength } as never)
    },
    get: () => Promise.reject(new Error('Nothing is read here.')),
    freeBytes: () =>
      Promise.resolve(
        uploadAllowance.keptFreeBytes + room - stored.reduce((sum, size) => sum + size, 0),
      ),
  }
  const files = new IncomingFiles(store, new UploadLimits(store), scanner, {})
  const documents = texts.map((text) => new TextEncoder().encode(text))
  const answer = await files
    .takeFetched(identity, documents, 'application/xml', () => null)
    .then(
      () => 'taken',
      (error: { getStatus?: () => number }) => error.getStatus?.(),
    )

  return { answer, stored }
}

describe('files the server fetched at once', () => {
  it('are stored where there is room for all of them, and otherwise none is', async () => {
    // Each of them alone would fit.
    expect(await taken(11)).toEqual({ answer: 507, stored: [] })
    expect(await taken(12)).toEqual({ answer: 'taken', stored: [6, 6] })
  })

  it('need no room where the bank had none', async () => {
    expect(await taken(-1, [])).toEqual({ answer: 'taken', stored: [] })
  })
})
