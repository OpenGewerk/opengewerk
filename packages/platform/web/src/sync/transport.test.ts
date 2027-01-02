import {
  changeHeader,
  type DeviceId,
  fileDamaged,
  fileNotChecked,
  givenUpHeader,
  mostGivenUp,
  type Operation,
  type OperationId,
  workingAsHeader,
} from '@opengewerk/platform-domain'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  accountChanged,
  accountTurn,
  answerWithinMs,
  AnsweredForAnotherAccount,
  directWrite,
  httpTransport,
  isFileDamaged,
  isFileNotChecked,
  isOtherAccount,
  onOtherAccount,
  refusalOf,
  request,
  RequestRefused,
  requestFile,
  stillTurn,
  unreachable,
  workAs,
  workingInHeaders,
} from './transport.js'

/**
 * What a route answers that has nothing to say: a removal answers 200 with no
 * body at all, and a request that read it as JSON failed after the server had
 * done what was asked (opengewerk/opengewerk-haustechnik#346). A page then
 * stayed on a record that was gone and said it had no connection.
 */

function answering(body: string, status: number): void {
  vi.stubGlobal('fetch', () =>
    Promise.resolve(
      new Response(status === 204 ? null : body, {
        status,
        headers: body === '' ? {} : { 'Content-Type': 'application/json' },
      }),
    ),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('an answer of the server', () => {
  it('with nothing in it is no answer, and no failure', async () => {
    answering('', 200)

    await expect(request('/roles/own-1', { method: 'DELETE' })).resolves.toBeUndefined()

    answering('', 204)

    await expect(request('/roles/own-1', { method: 'DELETE' })).resolves.toBeUndefined()
  })

  it('with something in it is read as it was sent, and a refusal stays one', async () => {
    answering('{"key":"own-1"}', 200)

    await expect(request('/roles')).resolves.toEqual({ key: 'own-1' })

    answering('{"message":"Die Rolle ist noch 1 Zugang zugeordnet."}', 409)

    await expect(request('/roles/own-1', { method: 'DELETE' })).rejects.toBeInstanceOf(
      RequestRefused,
    )
  })
})

/**
 * A route that throws a NotFoundException without a sentence of its own gets
 * the English word of Nest in its answer, and a screen that shows the refusal
 * would show it as it is (opengewerk#1145).
 */
describe('a refusal without a sentence of the route', () => {
  async function refusedWith(body: string, status: number): Promise<RequestRefused> {
    answering(body, status)

    const refused: unknown = await request('/roles/own-1').catch((error: unknown) => error)

    expect(refused).toBeInstanceOf(RequestRefused)

    return refused as RequestRefused
  }

  it('says in German what Nest said in English, also for a path with no route', async () => {
    for (const [status, nest, said] of [
      [404, 'Not Found', 'Das gibt es hier nicht mehr.'],
      [404, 'Cannot GET /roles/own-1', 'Das gibt es hier nicht mehr.'],
      [403, 'Forbidden', 'Dafür fehlt das Recht.'],
      [500, 'Internal Server Error', 'Auf dem Server ist ein Fehler aufgetreten.'],
    ] as const) {
      const refused = await refusedWith(
        JSON.stringify({ statusCode: status, message: nest }),
        status,
      )

      expect(refused.message, nest).toBe(said)
      expect(refused.status, nest).toBe(status)
    }
  })

  it('keeps the sentence a route wrote, and the word of Nest under another status', async () => {
    const own = await refusedWith('{"message":"Dieses Konto gibt es nicht mehr."}', 404)

    expect(own.message).toBe('Dieses Konto gibt es nicht mehr.')

    const elsewhere = await refusedWith('{"message":"Not Found"}', 409)

    expect(elsewhere.message).toBe('Not Found')
  })
})

/**
 * The server applies a transmission in the order of the outbox, by the place
 * each operation has there (opengewerk#955), and so the place has to reach
 * it. The fake servers of the other tests take the operations as objects and
 * never saw that it did not.
 */
describe('a transmission of the outbox', () => {
  it('carries the place of each operation to the server, and none for one queued before there were places', async () => {
    const bodies: unknown[] = []

    vi.stubGlobal('fetch', (_path: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))

      return Promise.resolve(
        new Response('{"receipts":[]}', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    })

    const operation = (id: string, place?: number): Operation => ({
      id: id as OperationId,
      entity: 'notes',
      recordId: 'n-1',
      kind: 'update',
      baseVersion: 1,
      patches: [{ field: 'text', from: 'Vorher', to: id }],
      recordedAt: new Date('2026-11-16T12:00:00.000Z'),
      deviceId: 'device-1' as DeviceId,
      ...(place === undefined ? {} : { place }),
    })

    await httpTransport.push('device-1', [operation('A'), operation('B', 0), operation('C', 1)])

    const sent = (bodies[0] as { operations: Record<string, unknown>[] }).operations

    expect(sent.map((wire) => [wire['id'], wire['place']])).toEqual([
      ['A', undefined],
      ['B', 0],
      ['C', 1],
    ])
    expect('place' in (sent[0] ?? {})).toBe(false)
  })
})

/**
 * Signing out empties the stores of the device, and the HTTP cache of the
 * browser is out of its reach (opengewerk-haustechnik#360). So nothing the
 * server answers goes there: every request asks past it, whatever its caller
 * asked for, a file included.
 */
describe('a request to the server', () => {
  it('goes past the HTTP cache of the browser, there and back', async () => {
    const sent: (RequestInit | undefined)[] = []

    vi.stubGlobal('fetch', (_path: string, init?: RequestInit) => {
      sent.push(init)

      return Promise.resolve(new Response('[]', { status: 200 }))
    })

    await request('/staff')
    await request('/sync?since=0', { cache: 'default' })
    await request('/roles/own-1', { method: 'DELETE' })
    await requestFile('/staff/table', 'text/csv')

    expect(sent.map((init) => init?.cache)).toEqual([
      'no-store',
      'no-store',
      'no-store',
      'no-store',
    ])
  })
})

/**
 * The account a page works for (opengewerk#882): every request names it, the
 * ones that do not go through `request` included, and the sync client names
 * the person its store was opened for in its place. The server holds either
 * against the session.
 */
describe('the account a request names', () => {
  let sent: { path: string; headers: Record<string, string> }[]

  beforeEach(() => {
    sent = []
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      sent.push({ path, headers: (init?.headers ?? {}) as Record<string, string> })

      return Promise.resolve(
        new Response('{"receipts":[],"changes":[]}', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    })
  })

  afterEach(() => {
    workAs(null)
  })

  /** The account a request named, however the name of its header was written. */
  function namedBy(index: number): string[] {
    return Object.entries(sent[index]?.headers ?? {})
      .filter(([name]) => name.toLowerCase() === workingAsHeader)
      .map(([, value]) => value)
  }

  it('is the one of the page once it knows it, on every request, and none before', async () => {
    await request('/auth/tenants')
    workAs('anna')
    await request('/staff')
    await request('/staff/s-1', { method: 'PATCH', body: '{}' })
    await requestFile('/staff/table', 'text/csv')

    expect(namedBy(0)).toEqual([])
    expect(namedBy(1)).toEqual(['anna'])
    expect(namedBy(2)).toEqual(['anna'])
    expect(namedBy(3)).toEqual(['anna'])
    expect(workingInHeaders()[workingAsHeader]).toBe('anna')
  })

  it('is the person of the store for the sync client, once and in place of the one of the page', async () => {
    workAs('bert')

    await httpTransport.push('device', [], 'anna')
    await httpTransport.pull(0, 'anna')
    await httpTransport.upload?.('a'.repeat(64), new ArrayBuffer(1), 'image/png', 'anna')
    await directWrite.patch('contacts', 'c-1', { name: 'Neu' }, 'anna')
    await directWrite.remove('contacts', 'c-1', 'anna')

    for (const index of [0, 1, 2, 3, 4]) {
      expect(namedBy(index)).toEqual(['anna'])
    }

    // A store that names nobody leaves the one of the page.
    await httpTransport.pull(0)
    expect(namedBy(5)).toEqual(['bert'])
  })

  it('heard as another account signed in tells whoever listens, and no other refusal does', async () => {
    let heard = 0
    const stop = onOtherAccount(() => {
      heard += 1
    })
    let code = 'in_use'

    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        new Response(JSON.stringify({ code, message: 'Abgelehnt.' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    await expect(request('/staff', { method: 'POST' })).rejects.toBeInstanceOf(RequestRefused)
    expect(heard).toBe(0)

    code = 'other_account'
    await expect(request('/staff', { method: 'POST' })).rejects.toBeInstanceOf(RequestRefused)
    await expect(requestFile('/staff/table', 'text/csv')).rejects.toBeInstanceOf(RequestRefused)
    expect(heard).toBe(2)

    stop()
    await expect(request('/staff')).rejects.toBeInstanceOf(RequestRefused)
    expect(heard).toBe(2)
  })

  it('knows the 503 of an upload the scanner had and could not check, as the server sends it (#1285)', async () => {
    const answer = (status: number, body: unknown) => () =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    const refusedBy = async (status: number, body: unknown) => {
      vi.stubGlobal('fetch', answer(status, body))

      return httpTransport.upload?.('a'.repeat(64), new ArrayBuffer(1), 'text/plain').then(
        () => null,
        (error: unknown) => error,
      )
    }

    const message = 'Der Virenscanner konnte die Datei nicht prüfen.'

    expect(
      isFileNotChecked(await refusedBy(503, { statusCode: 503, code: fileNotChecked, message })),
    ).toBe(true)
    // Nest's own 503 and any other status with the code are about the server.
    expect(isFileNotChecked(await refusedBy(503, { statusCode: 503, message }))).toBe(false)
    expect(
      isFileNotChecked(await refusedBy(429, { statusCode: 429, code: fileNotChecked, message })),
    ).toBe(false)

    // Bytes that came in damaged, and not every 422 of an upload (opengewerk#1435).
    expect(
      isFileDamaged(await refusedBy(422, { statusCode: 422, code: fileDamaged, message })),
    ).toBe(true)
    expect(isFileDamaged(await refusedBy(422, { statusCode: 422, message }))).toBe(false)
    expect(
      isFileDamaged(await refusedBy(400, { statusCode: 400, code: fileDamaged, message })),
    ).toBe(false)
  })

  it('heard as another account signed in past `request` tells whoever listens as well', () => {
    let heard = 0
    const stop = onOtherAccount(() => {
      heard += 1
    })

    // An upload over XMLHttpRequest reads status and body itself (`refusalOf`).
    expect(refusalOf(409, { code: 'in_use', message: 'Abgelehnt.' }).message).toBe('Abgelehnt.')
    expect(refusalOf(500, null).message).toBe('Der Server hat die Anfrage abgelehnt (500).')
    expect(heard).toBe(0)

    const refused = refusalOf(409, { code: 'other_account', message: 'Abgelehnt.' })

    expect(isOtherAccount(refused)).toBe(true)
    expect(heard).toBe(1)

    stop()
  })
})

/**
 * An answer that arrives after another account took the page over belongs to
 * the one before. Handed to a screen, it went into the emptied cache under a
 * key that names no account, and the next screen read it there.
 */
describe('an answer after another account took the page over', () => {
  /** A fetch that answers only when the test says so. */
  function heldAnswer(): () => void {
    let answer = (): void => undefined

    vi.stubGlobal(
      'fetch',
      () =>
        new Promise<Response>((resolve) => {
          answer = () => {
            resolve(
              new Response('{"entries":["Eintrag von Anna"]}', {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            )
          }
        }),
    )

    return () => {
      answer()
    }
  }

  it('reaches no screen, and one asked afterwards is answered as ever', async () => {
    const answer = heldAnswer()
    const asked = request('/records')

    accountChanged()
    answer()

    await expect(asked).rejects.toBeInstanceOf(AnsweredForAnotherAccount)

    const again = heldAnswer()
    const afterwards = request('/records')

    again()

    await expect(afterwards).resolves.toEqual({ entries: ['Eintrag von Anna'] })
  })

  it('reaches no screen as a refusal either, with the sentence of the server about the one before', async () => {
    let answer = (): void => undefined

    vi.stubGlobal(
      'fetch',
      () =>
        new Promise<Response>((resolve) => {
          answer = () => {
            resolve(
              new Response('{"message":"Der Eintrag von Anna ist schon festgeschrieben."}', {
                status: 409,
                headers: { 'Content-Type': 'application/json' },
              }),
            )
          }
        }),
    )

    const before = request('/records')

    answer()
    await expect(before).rejects.toBeInstanceOf(RequestRefused)

    const asked = request('/records')

    accountChanged()
    answer()
    await expect(asked).rejects.toBeInstanceOf(AnsweredForAnotherAccount)
  })

  it('reaches no screen as a file either', async () => {
    const answer = heldAnswer()
    const asked = requestFile('/records/export', 'text/csv')

    accountChanged()
    answer()

    await expect(asked).rejects.toBeInstanceOf(AnsweredForAnotherAccount)
  })

  it('is known past `request` by the turn taken when the work was asked for', () => {
    const turn = accountTurn()

    expect(stillTurn(turn)).toBe(true)

    accountChanged()

    expect(stillTurn(turn)).toBe(false)
    expect(stillTurn(accountTurn())).toBe(true)
  })
})

describe('a change nobody answered', () => {
  let sent: Record<string, string>[]
  let answer: () => Promise<Response>

  /** An answer of a server that has settled every given up change it was told of. */
  const settled = () =>
    Promise.resolve(
      new Response('{}', {
        status: 200,
        headers: { [givenUpHeader]: sent.at(-1)?.[givenUpHeader] ?? '' },
      }),
    )
  const lost = () => Promise.reject(new TypeError('Failed to fetch'))
  const save = () => request('/customers/1', { method: 'PATCH', body: '{}' }).catch(() => undefined)

  beforeEach(async () => {
    sent = []
    answer = settled
    vi.stubGlobal('fetch', (_path: string, init?: RequestInit) => {
      sent.push(init?.headers as Record<string, string>)

      return answer()
    })
    // What an earlier test left open is settled first.
    await request('/customers')
    sent = []
  })

  it('is named with the next request, until the server has settled it', async () => {
    answer = lost
    await save()
    const change = sent[0]?.[changeHeader]

    expect(change).toMatch(/^[0-9a-f-]{36}$/)
    expect(sent[0]?.[givenUpHeader]).toBeUndefined()

    // An answer of a server that says nothing about it leaves it open.
    answer = () => Promise.resolve(new Response('{}', { status: 200 }))
    await request('/customers')
    answer = settled
    await save()
    await save()

    expect(sent.map((headers) => headers[givenUpHeader])).toEqual([
      undefined,
      change,
      change,
      undefined,
    ])
    expect(sent[1]?.[changeHeader]).toBeUndefined()
    expect(new Set(sent.map((headers) => headers[changeHeader])).size).toBe(4)
  })

  it('is one as well where a proxy answers for the server, and not where the server refuses', async () => {
    answer = () => Promise.resolve(new Response('', { status: 504 }))
    await save()
    answer = () => Promise.resolve(new Response('{"message":"Nein."}', { status: 400 }))
    await save()
    answer = () => Promise.resolve(new Response('', { status: 500 }))
    await save()
    answer = settled
    await save()

    expect(sent[3]?.[givenUpHeader]).toBe(sent[0]?.[changeHeader])
  })

  it('is not pushed out by attempts the server held off, however many', async () => {
    answer = lost

    for (let n = 0; n < mostGivenUp; n += 1) {
      await save()
    }

    const open = sent.map((headers) => headers[changeHeader])

    // What the server says while one of them still runs: this one never began.
    answer = () =>
      Promise.resolve(
        new Response('{}', {
          status: 503,
          headers: { [givenUpHeader]: sent.at(-1)?.[changeHeader] ?? '' },
        }),
      )
    await save()
    await save()
    answer = settled
    await save()

    expect(sent.at(-1)?.[givenUpHeader]?.split(',')).toEqual(open)
  })

  it('is one as well where the server was to make a file', async () => {
    answer = lost
    await requestFile('/reports/1', 'application/pdf', 'POST').catch(() => undefined)
    await requestFile('/reports/1', 'application/pdf').catch(() => undefined)
    answer = settled
    await save()

    expect(sent[0]?.[changeHeader]).toBeDefined()
    expect(sent[2]?.[givenUpHeader]).toBe(sent[0]?.[changeHeader])
  })

  it('is no request that only reads', async () => {
    answer = lost
    await request('/customers', { method: 'GET' }).catch(() => undefined)
    answer = settled
    await save()

    expect(sent[1]?.[givenUpHeader]).toBeUndefined()
  })

  it('goes, the oldest first, where there are too many to name', async () => {
    answer = lost

    for (let n = 0; n <= mostGivenUp; n += 1) {
      await save()
    }

    answer = settled
    await save()

    const named = sent.at(-1)?.[givenUpHeader]?.split(',')

    expect(named).toEqual(sent.slice(1, mostGivenUp + 1).map((headers) => headers[changeHeader]))
  })

  describe('in time (opengewerk#1537)', () => {
    /** What became of a request by the time a change is given up, on a line that brings nothing. */
    async function afterTheTime(asking: Promise<unknown>): Promise<unknown> {
      let became: unknown = 'still waiting'

      asking.then(
        () => {
          became = 'answered'
        },
        (error: unknown) => {
          became = error
        },
      )
      await vi.advanceTimersByTimeAsync(answerWithinMs - 1)
      expect(became).toBe('still waiting')
      await vi.advanceTimersByTimeAsync(1)

      return became
    }

    /** As a browser does it: silent, until whoever asked calls it off. */
    const silent = (init?: RequestInit) =>
      new Promise<never>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'))
        })
      })

    beforeEach(() => {
      vi.useFakeTimers()
      vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
        sent.push(init?.headers as Record<string, string>)

        return path === '/silent' ? silent(init) : answer()
      })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('is given up like one on a lost connection, and named with the next request', async () => {
      const became = await afterTheTime(request('/silent', { method: 'PATCH', body: '{}' }))

      expect(unreachable(became)).toBe(true)
      await request('/customers')
      expect(sent[1]?.[givenUpHeader]).toBe(sent[0]?.[changeHeader])
    })

    it('is given up as well where the answer begins and does not go on, with nothing to name', async () => {
      vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
        sent.push(init?.headers as Record<string, string>)

        return path === '/silent'
          ? Promise.resolve({
              ok: true,
              status: 200,
              headers: new Headers(),
              text: () => silent(init),
            })
          : answer()
      })

      expect(unreachable(await afterTheTime(request('/silent', { method: 'DELETE' })))).toBe(true)
      // The server answers when it is through with a change, so this one overtakes nothing.
      await request('/customers')
      expect(sent[0]?.[changeHeader]).toBeDefined()
      expect(sent[1]?.[givenUpHeader]).toBeUndefined()
    })

    it.each([
      ['one that only reads', () => request('/silent')],
      [
        'one that may take long',
        () => request('/silent', { method: 'POST', body: '{}', patient: true }),
      ],
      [
        'a file on its way there',
        () => request('/silent', { method: 'PUT', body: new Blob(['a']) }),
      ],
      ['a file the server makes', () => requestFile('/silent', 'application/zip', 'POST')],
    ])('does not hold for %s', async (_, ask) => {
      expect(await afterTheTime(ask())).toBe('still waiting')
    })

    it('leaves no timer behind once the answer is there', async () => {
      await save()
      expect(vi.getTimerCount()).toBe(0)
    })

    it('leaves a refusal as it is', async () => {
      answer = () => Promise.resolve(new Response('{"message":"Nein."}', { status: 400 }))
      await expect(request('/customers/1', { method: 'PATCH', body: '{}' })).rejects.toThrow(
        'Nein.',
      )
    })
  })
})
