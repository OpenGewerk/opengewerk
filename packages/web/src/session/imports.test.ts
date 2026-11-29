import { RequestRefused } from '@opengewerk/platform-web/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { uploadImportFile } from './imports.js'

/** An upload that the server answers with the given status and body, at once. */
function answeringUploads(status: number, body: string): void {
  class Answering {
    status = 0
    responseText = ''
    withCredentials = false
    upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null

    open(): void {}

    setRequestHeader(): void {}

    send(): void {
      this.status = status
      this.responseText = body
      this.onload?.()
    }
  }

  vi.stubGlobal('XMLHttpRequest', Answering)
}

async function refusedUpload(): Promise<RequestRefused> {
  const refused: unknown = await uploadImportFile(
    's-1',
    'a'.repeat(64),
    new Blob(['x']),
    () => {},
  ).catch((error: unknown) => error)

  expect(refused).toBeInstanceOf(RequestRefused)

  return refused as RequestRefused
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * The upload of an import goes up with `XMLHttpRequest`, past `request`, and
 * read the sentence of a refusal on its own: a failure of the server without a
 * sentence stood on the screen as "Internal Server Error" (opengewerk#1145).
 */
describe('a refused upload of an import', () => {
  it('says in German what Nest said in English', async () => {
    answeringUploads(500, '{"statusCode":500,"message":"Internal Server Error"}')

    expect((await refusedUpload()).message).toBe('Auf dem Server ist ein Fehler aufgetreten.')
  })

  it('keeps the sentence the route wrote', async () => {
    answeringUploads(422, '{"message":"Die Datei ist kein DATANORM."}')

    expect((await refusedUpload()).message).toBe('Die Datei ist kein DATANORM.')
  })
})
