import { QueryProvider } from '@opengewerk/platform-web/session'
import type * as Sync from '@opengewerk/platform-web/sync'
import {
  accountTurn,
  AnsweredForAnotherAccount,
  isOtherAccount,
  RequestRefused,
} from '@opengewerk/platform-web/sync'
import { QueryClient } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { uploadImportFile } from './imports.js'

/** Whether another account took the page over while a file went up, where a test says so. */
const takeover = vi.hoisted(() => ({ happened: false }))

vi.mock('@opengewerk/platform-web/sync', async (importOriginal) => {
  const original = await importOriginal<typeof Sync>()

  return {
    ...original,
    stillTurn: (turn: number) => !takeover.happened && original.stillTurn(turn),
  }
})

/** How many uploads went out to the server. */
let sent = 0

/**
 * An upload that the server answers with the given status and body, at once,
 * with `meanwhile` in between.
 */
function answeringUploads(status: number, body: string, meanwhile = (): void => undefined): void {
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
      sent += 1
      meanwhile()
      this.status = status
      this.responseText = body
      this.onload?.()
    }
  }

  vi.stubGlobal('XMLHttpRequest', Answering)
}

function uploaded(turn?: number): Promise<unknown> {
  return uploadImportFile('s-1', 'a'.repeat(64), new Blob(['x']), () => {}, turn).then(
    () => 'stored',
    (error: unknown) => error,
  )
}

async function refusedUpload(): Promise<RequestRefused> {
  const refused = await uploaded()

  expect(refused).toBeInstanceOf(RequestRefused)

  return refused as RequestRefused
}

afterEach(() => {
  vi.unstubAllGlobals()
  takeover.happened = false
  sent = 0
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

  it('names another account signed in, and the page asks again who is signed in, as for every request', async () => {
    const client = new QueryClient()
    const askedAgain = vi.spyOn(client, 'invalidateQueries')
    const view = render(createElement(QueryProvider, { client, children: null }))

    answeringUploads(
      409,
      '{"code":"other_account","message":"Hier ist jemand anderes angemeldet."}',
    )

    try {
      expect(isOtherAccount(await refusedUpload())).toBe(true)
      expect(askedAgain).toHaveBeenCalledWith({ queryKey: ['account'] }, { cancelRefetch: false })
    } finally {
      view.unmount()
    }
  })
})

/**
 * A queue of uploads ran on after another account took the page over, and the
 * files waiting in it went up under the one now, to the supplier of the
 * business before.
 */
describe('an upload of an import after another account took the page over', () => {
  it('sends nothing for a file queued before', async () => {
    answeringUploads(200, '{}')

    expect(await uploaded(accountTurn() - 1)).toBeInstanceOf(AnsweredForAnotherAccount)
    expect(sent).toBe(0)

    expect(await uploaded(accountTurn())).toBe('stored')
    expect(sent).toBe(1)
  })

  it('turns away the answer to a file that was going up meanwhile', async () => {
    answeringUploads(200, '{}', () => {
      takeover.happened = true
    })

    expect(await uploaded()).toBeInstanceOf(AnsweredForAnotherAccount)
  })

  it('turns away a refusal that came meanwhile, with its sentence about the one before', async () => {
    answeringUploads(422, '{"message":"Die Datei von Anna ist kein DATANORM."}', () => {
      takeover.happened = true
    })

    expect(await uploaded()).toBeInstanceOf(AnsweredForAnotherAccount)
  })
})
