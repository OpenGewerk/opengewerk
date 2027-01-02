import type { RoleKey } from '@opengewerk/domain'
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import type { ChartView } from '../../session/chart.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { ChartScreen } from './chart.js'

/**
 * The chart of accounts of a business (#320) on its screen: the owner
 * chooses and keeps own accounts, the office sees the same without anything
 * to press, and what the server refuses stands on the screen in its words.
 */

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
}

let calls: Call[]
let answers: Map<string, { status: number; body: unknown }>

function serverSays(method: string, path: string, body: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body })
}

function signedInAs(...roles: RoleKey[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'chefin@nord.example.de', name: 'Christa Chefin' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(roles)])
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  render(
    <QueryClientProvider client={client}>
      <InRouter>
        <ChartScreen />
      </InRouter>
    </QueryClientProvider>,
  )
}

/** What the screen says while reading the chart again fails. */
const stale = 'Der Kontenrahmen ließ sich nicht neu laden; was hier steht, kann veraltet sein.'

/** The tab comes back into view, and the screen reads again what may have changed meanwhile. */
function readOnReturn() {
  focusManager.setFocused(false)
  focusManager.setFocused(true)
}

const kept: ChartView = {
  chart: 'skr03',
  accounts: [
    {
      number: '8400',
      name: 'Erlöse 19 % USt',
      kind: 'Ertrag',
      euer: 'Umsatzsteuerpflichtige Betriebseinnahmen',
      vat: 'Umsätze zum allgemeinen Steuersatz',
      bwa: 'Umsatzerlöse',
    },
    { number: '1200', name: 'Bank', kind: 'Aktivkonto', euer: null, vat: null, bwa: null },
  ],
  own: [
    {
      id: 'a-1',
      number: '4986',
      name: 'Arbeitskleidung',
      kind: 'Aufwand',
      euer: 'Übrige Betriebsausgaben',
      vat: null,
      bwa: 'Sonstige Kosten',
    },
  ],
}

beforeEach(() => {
  calls = []
  answers = new Map()
  serverSays('GET', '/settings/chart', kept)

  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    })

    const answer = answers.get(`${method} ${path}`) ?? { status: 200, body: {} }

    return Promise.resolve(
      new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  focusManager.setFocused(undefined)
  onlineManager.setOnline(true)
})

/** The screen, and a button that leaves it for another page and comes back. */
function Leaving() {
  const [open, setOpen] = useState(true)

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(!open)
        }}
      >
        Seite wechseln
      </button>
      {open ? <ChartScreen /> : <p>Steuern</p>}
    </>
  )
}

/** Whether a button cannot be pressed, by its attribute or, while focused, by its state. */
function unpressable(button: HTMLElement): boolean {
  return button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true'
}

/** Whether a choice cannot be changed, by its own attribute or by its group. */
function locked(element: HTMLElement): boolean {
  return element.hasAttribute('disabled') || element.closest('fieldset')?.disabled === true
}

describe('a business without a chart', () => {
  it('chooses one, and only then sees the accounts', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { chart: null, accounts: [], own: [] })
    serverSays('PUT', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    mount()

    expect(await screen.findByText('Noch kein Kontenrahmen gewählt.')).toBeTruthy()
    expect(screen.queryByRole('table', { name: 'Konten, die OpenGewerk bebucht' })).toBeNull()

    await userEvent.click(screen.getByRole('radio', { name: 'SKR04' }))
    // What the server holds once the choice is made, read again after it.
    serverSays('GET', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    expect(await screen.findByText('Gewählt: SKR04.')).toBeTruthy()
    expect(calls.find((call) => call.method === 'PUT')).toMatchObject({
      path: '/settings/chart',
      body: { chart: 'skr04' },
    })
    expect(
      await screen.findByRole('table', { name: 'Konten, die OpenGewerk bebucht' }),
    ).toBeTruthy()
  })
})

describe('a choice on its way', () => {
  it('holds the chart where it is, so that no newer choice is lost when it lands', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { chart: null, accounts: [], own: [] })

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(JSON.stringify({ ...kept, chart: 'skr04', own: [] }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            }
          })
        : answered(path, init),
    )
    mount()

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    const skr03 = screen.getByRole('radio', { name: 'SKR03' })

    await waitFor(() => {
      expect(skr03.hasAttribute('disabled') || skr03.closest('fieldset')?.disabled).toBe(true)
    })
    land?.()
  })

  it('holds the lock when the screen is left and opened again before the choice lands', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { chart: null, accounts: [], own: [] })

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(JSON.stringify({ ...kept, chart: 'skr04', own: [] }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            }
          })
        : answered(path, init),
    )

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <InRouter>
          <Leaving />
        </InRouter>
      </QueryClientProvider>,
    )

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    // Away to another page of the settings and back, while the choice is on its way.
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))
    expect(screen.queryByRole('radio', { name: 'SKR03' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))

    expect(locked(await screen.findByRole('radio', { name: 'SKR03' }))).toBe(true)

    serverSays('GET', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    land?.()

    expect(await screen.findByText('Gewählt: SKR04.')).toBeTruthy()
    await waitFor(() => {
      expect(locked(screen.getByRole('radio', { name: 'SKR03' }))).toBe(false)
    })
  })

  it('keeps the choice the server took when the screen is opened again and reading fails', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(JSON.stringify({ ...kept, chart: 'skr04', own: [] }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            }
          })
        : answered(path, init),
    )
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <InRouter>
          <Leaving />
        </InRouter>
      </QueryClientProvider>,
    )

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))

    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)
    land?.()

    expect(await screen.findByText(stale)).toBeTruthy()
    await waitFor(() => {
      expect(locked(screen.getByRole('radio', { name: 'SKR03' }))).toBe(false)
    })
    // The panel opened again knows what the server took, though the panel that saved it is gone.
    expect(screen.getByRole('radio', { name: 'SKR04', checked: true })).toBeTruthy()
    expect(unpressable(screen.getByRole('button', { name: 'Speichern' }))).toBe(true)
  })

  it('reads the chart again when the choice lands while the screen is left, so that a later choice of another tab stands', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(JSON.stringify({ ...kept, chart: 'skr04', own: [] }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            }
          })
        : answered(path, init),
    )

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <InRouter>
          <Leaving />
        </InRouter>
      </QueryClientProvider>,
    )

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))

    // While the screen is left, another tab chooses SKR03 back, after this choice.
    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    land?.()
    await waitFor(() => {
      expect(client.isMutating()).toBe(0)
    })

    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))

    expect(await screen.findByText(stale)).toBeTruthy()
    // The reading after the change came through while the screen was left, and it speaks for
    // the server, not the answer to the change.
    expect(screen.getByRole('radio', { name: 'SKR03', checked: true })).toBeTruthy()
  })

  it('lets the choice the server took go once a reading comes through, with the same chart as before', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(JSON.stringify({ ...kept, chart: 'skr04', own: [] }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            }
          })
        : answered(path, init),
    )

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <InRouter>
          <Leaving />
        </InRouter>
      </QueryClientProvider>,
    )

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    // Away before the answer, and reading again after it fails, so what the server took is kept.
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))
    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)
    land?.()
    await waitFor(() => {
      expect(client.isMutating()).toBe(0)
    })
    expect(client.getQueryData(['chart-took'])).toBe('skr04')

    // Back on the screen, the reading brings SKR03 again, the same as the chart read before:
    // another tab chose it back meanwhile. It speaks for the server.
    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'SKR03', checked: true })).toBeTruthy()
    })
  })

  it('lets the choice the server took go when a reading lands while the screen is left', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(JSON.stringify({ ...kept, chart: 'skr04', own: [] }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            }
          })
        : answered(path, init),
    )

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <InRouter>
          <Leaving />
        </InRouter>
      </QueryClientProvider>,
    )

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))
    // Reading again after the change fails, so what the server took is kept.
    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)
    land?.()
    await waitFor(() => {
      expect(client.isMutating()).toBe(0)
    })
    expect(client.getQueryData(['chart-took'])).toBe('skr04')

    // A reading lands while nothing shows the chart: another tab chose SKR03 back meanwhile.
    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    await client.refetchQueries({ queryKey: ['chart'], exact: true, type: 'all' })

    // Back on the screen, the next reading fails; the one that came through speaks for the server.
    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))

    expect(await screen.findByText(stale)).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'SKR03', checked: true })).toBeTruthy()
  })

  it('keeps the choice the server took when a reading begun before it lands afterwards', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })

    const answered = globalThis.fetch
    let land: (() => void) | undefined
    let late: (() => void) | undefined
    let holding = false

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return new Promise<Response>((resolve) => {
          land = () => {
            resolve(
              new Response(JSON.stringify({ ...kept, chart: 'skr04', own: [] }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            )
          }
        })
      }

      if (holding && path === '/settings/chart') {
        holding = false

        // The chart as it was before the change, held back until after it.
        return new Promise<Response>((resolve) => {
          late = () => {
            resolve(
              new Response(JSON.stringify({ ...kept, own: [] }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            )
          }
        })
      }

      return answered(path, init)
    })

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <InRouter>
          <Leaving />
        </InRouter>
      </QueryClientProvider>,
    )

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    // A reading begins before the change and is held back.
    holding = true
    void client.refetchQueries({ queryKey: ['chart'], exact: true })
    await waitFor(() => {
      expect(late).toBeDefined()
    })
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))
    // Reading again after the change fails, so what the server took stands.
    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)
    land?.()
    await waitFor(() => {
      expect(client.isMutating()).toBe(0)
    })

    // Only now the reading from before lands, with SKR03; it does not pass for a later one.
    late?.()
    await userEvent.click(screen.getByRole('button', { name: 'Seite wechseln' }))

    expect(await screen.findByText(stale)).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'SKR04', checked: true })).toBeTruthy()
  })

  it('keeps the choice and says the screen may be old when the chart cannot be read again', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    serverSays('PUT', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    mount()

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    expect(await screen.findByText(stale)).toBeTruthy()
    // Nothing tells whether the answer or the chart read before is newer, so the screen does not
    // claim either: the choice stays where it was made, and the screen says it may be old.
    expect(screen.getByRole('radio', { name: 'SKR04', checked: true })).toBeTruthy()
    expect(screen.getByText('Gespeichert.')).toBeTruthy()
    // The server has the choice already, so nothing offers to send it once more, also once the
    // change is done and the screen no longer locked.
    await waitFor(() => {
      expect(locked(screen.getByRole('radio', { name: 'SKR03' }))).toBe(false)
    })
    expect(unpressable(screen.getByRole('button', { name: 'Speichern' }))).toBe(true)

    // A later reading speaks for the server again, here after another tab chose SKR03 back:
    // the kept choice and the warning go, and nothing offers SKR04 to save once more. That
    // holds though the clock of the device went back meanwhile.
    const earlier = Date.now() - 3_600_000

    vi.spyOn(Date, 'now').mockReturnValue(earlier)
    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    readOnReturn()

    await waitFor(() => {
      expect(screen.queryByText(stale)).toBeNull()
    })
    expect(screen.getByRole('radio', { name: 'SKR03', checked: true })).toBeTruthy()
  })
})

describe('a choice the server took without a reading after it', () => {
  it('may go back to the chart before', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    serverSays('PUT', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    mount()

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText(stale)).toBeTruthy()
    await waitFor(() => {
      expect(locked(screen.getByRole('radio', { name: 'SKR03' }))).toBe(false)
    })

    // The server holds SKR04 now, so SKR03 is a change, though the chart read before said SKR03.
    await userEvent.click(screen.getByRole('radio', { name: 'SKR03' }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toEqual([
        { chart: 'skr04' },
        { chart: 'skr03' },
      ])
    })
  })

  it('stays when the reading waits for the network', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(JSON.stringify({ ...kept, chart: 'skr04', own: [] }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            }
          })
        : answered(path, init),
    )
    mount()

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(land).toBeDefined()
    })

    // The answer comes, the network goes: reading again waits, and nothing came through.
    onlineManager.setOnline(false)
    land?.()

    expect(await screen.findByText('Gespeichert.')).toBeTruthy()
    // Once the change is done, the choice the server took stands, not the draft before it.
    await waitFor(() => {
      expect(locked(screen.getByRole('radio', { name: 'SKR03' }))).toBe(false)
    })
    expect(screen.getByRole('radio', { name: 'SKR04', checked: true })).toBeTruthy()
    expect(unpressable(screen.getByRole('button', { name: 'Speichern' }))).toBe(true)
    // What the screen shows may be old until the reading comes through, and it says so.
    expect(await screen.findByText(stale)).toBeTruthy()

    serverSays('GET', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    onlineManager.setOnline(true)

    await waitFor(() => {
      expect(screen.queryByText(stale)).toBeNull()
    })
    expect(screen.getByText('Gewählt: SKR04.')).toBeTruthy()
  })
})

describe('a choice whose answer got lost (#1522)', () => {
  it('may be taken back where it came through all the same', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    serverSays('PUT', '/settings/chart', {}, 502)
    mount()

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    serverSays('GET', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText('Gewählt: SKR04.')).toBeTruthy()

    await waitFor(() => {
      expect(locked(screen.getByRole('radio', { name: 'SKR03' }))).toBe(false)
    })
    await userEvent.click(screen.getByRole('radio', { name: 'SKR03' }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toEqual([
        { chart: 'skr04' },
        { chart: 'skr03' },
      ])
    })
  })
})

describe('a choice whose answer got lost, and the reading after it too (#1522)', () => {
  it('may be taken back once the chart is asked for again', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    serverSays('PUT', '/settings/chart', {}, 502)
    mount()

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    serverSays('GET', '/settings/chart', { message: 'Das Lesen nicht.' }, 502)
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText(stale)).toBeTruthy()

    serverSays('GET', '/settings/chart', { ...kept, chart: 'skr04', own: [] })

    const again = screen.getByRole('button', { name: 'Noch einmal laden' })

    await waitFor(() => {
      expect(locked(again)).toBe(false)
    })
    await userEvent.click(again)
    expect(await screen.findByText('Gewählt: SKR04.')).toBeTruthy()
    expect(screen.queryByText(stale)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Noch einmal laden' })).toBeNull()

    await userEvent.click(screen.getByRole('radio', { name: 'SKR03' }))
    expect(locked(screen.getByRole('button', { name: 'Speichern' }))).toBe(false)
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toEqual([
        { chart: 'skr04' },
        { chart: 'skr03' },
      ])
    })
  })
})

describe('a choice the server refuses', () => {
  it('reads the chart again, so that the own account that holds it is seen', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    serverSays(
      'PUT',
      '/settings/chart',
      { message: 'Gerade ist ein eigenes Konto entstanden.' },
      409,
    )
    mount()

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    // Another tab kept an own account meanwhile, and this one has not read it yet.
    serverSays('GET', '/settings/chart', kept)
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    expect(await screen.findByText('Gerade ist ein eigenes Konto entstanden.')).toBeTruthy()
    expect((await screen.findAllByText('Arbeitskleidung')).length).toBeGreaterThan(0)
  })
})

describe('the accounts', () => {
  it('show where each goes in the reports, and "keine" where it has no place', async () => {
    signedInAs('owner')
    mount()

    const table = await screen.findByRole('table', { name: 'Konten, die OpenGewerk bebucht' })
    const revenue = within(table).getByRole('row', { name: /8400/ })
    const bank = within(table).getByRole('row', { name: /1200/ })

    expect(within(revenue).getByText('Umsätze zum allgemeinen Steuersatz')).toBeTruthy()
    expect(within(bank).getAllByText('keine')).toHaveLength(3)
  })

  it('show an own account among the automatic accounts with its group in the VAT return', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', {
      ...kept,
      own: [
        {
          id: 'a-2',
          number: '8401',
          name: 'Erlöse Montage',
          kind: 'Ertrag',
          euer: 'Umsatzsteuerpflichtige Betriebseinnahmen',
          vat: 'Umsätze zum allgemeinen Steuersatz',
          bwa: 'Umsatzerlöse',
        },
      ],
    })
    mount()

    const table = await screen.findByRole('table', { name: 'Eigene Konten' })
    const own = within(table).getByRole('row', { name: /8401/ })

    expect(within(own).getByText('Umsätze zum allgemeinen Steuersatz')).toBeTruthy()
  })
})

describe('the office', () => {
  it('sees the chart and the accounts with nothing to press', async () => {
    signedInAs('office')
    mount()

    expect(await screen.findByText('Gewählt: SKR03.')).toBeTruthy()
    expect(await screen.findByText('Arbeitskleidung')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Umbenennen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Entfernen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Konto anlegen' })).toBeNull()
    expect(
      screen.getByRole('radio', { name: 'SKR04' }).hasAttribute('disabled') ||
        screen.getByRole('radio', { name: 'SKR04' }).closest('fieldset')?.disabled,
    ).toBe(true)
  })
})

describe('an own account', () => {
  it('is sent with its number and name, and a refusal stands on the screen', async () => {
    signedInAs('owner')
    serverSays(
      'POST',
      '/settings/chart/accounts',
      { message: 'Das Konto 4986 gibt es schon.' },
      409,
    )
    mount()

    await userEvent.type(await screen.findByLabelText('Kontonummer'), '4986')
    await userEvent.type(screen.getByLabelText('Bezeichnung'), 'Schutzkleidung')
    await userEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Das Konto 4986 gibt es schon.')
    // Refused, nothing says it was created.
    expect(screen.queryByText(/ist angelegt/)).toBeNull()
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      path: '/settings/chart/accounts',
      body: { chart: 'skr03', number: '4986', name: 'Schutzkleidung' },
    })
  })

  it('reads the chart again when the server refuses it for a change meanwhile', async () => {
    signedInAs('owner')
    serverSays(
      'POST',
      '/settings/chart/accounts',
      { message: 'Der Kontenrahmen hat sich gerade geändert.' },
      409,
    )
    mount()

    await userEvent.type(await screen.findByLabelText('Kontonummer'), '4987')
    await userEvent.type(screen.getByLabelText('Bezeichnung'), 'Werkzeug')
    // Another tab chose SKR04 meanwhile, and this one has not read it yet.
    serverSays('GET', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    await userEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }))

    expect(await screen.findByText('Der Kontenrahmen hat sich gerade geändert.')).toBeTruthy()
    expect(await screen.findByText('Gewählt: SKR04.')).toBeTruthy()
  })

  it('is seen where the answer to creating it got lost (#1522)', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    serverSays('POST', '/settings/chart/accounts', { message: 'Gerade nicht.' }, 502)
    mount()

    await userEvent.type(await screen.findByLabelText('Kontonummer'), '4986')
    await userEvent.type(screen.getByLabelText('Bezeichnung'), 'Schutzkleidung')
    serverSays('GET', '/settings/chart', kept)
    await userEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }))

    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Umbenennen' })).toBeTruthy()
  })

  it.each([
    ['is gone where the answer to removing it got lost', 502, 1],
    ['is not read again where the server refused to remove it', 422, 0],
  ])('%s (#1522)', async (_, status, more) => {
    signedInAs('owner')
    serverSays('DELETE', '/settings/chart/accounts/a-1', { message: 'Gerade nicht.' }, status)
    mount()
    await userEvent.click(await screen.findByRole('button', { name: 'Entfernen' }))

    const reads = () =>
      calls.filter((call) => call.method === 'GET' && call.path === '/settings/chart').length
    const before = reads()

    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Entfernen' }),
    )
    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(reads()).toBe(before + more)
    await waitFor(() => {
      expect(screen.queryAllByRole('button', { name: 'Umbenennen' })).toHaveLength(1 - more)
    })
  })

  it('takes a new name and shows it in the list', async () => {
    signedInAs('owner')
    serverSays('PATCH', '/settings/chart/accounts/a-1', kept)
    mount()

    await userEvent.click(await screen.findByRole('button', { name: 'Umbenennen' }))

    const field = screen.getByLabelText('Neue Bezeichnung für 4986')

    await userEvent.clear(field)
    await userEvent.type(field, 'Arbeitskleidung und Schutzausrüstung')
    serverSays('GET', '/settings/chart', {
      ...kept,
      own: [{ ...kept.own[0]!, name: 'Arbeitskleidung und Schutzausrüstung' }],
    })
    await userEvent.click(within(field.closest('form')!).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PATCH')).toMatchObject({
        path: '/settings/chart/accounts/a-1',
        body: { name: 'Arbeitskleidung und Schutzausrüstung' },
      })
    })

    const own = screen.getByRole('table', { name: 'Eigene Konten' })

    expect(await within(own).findByText('Arbeitskleidung und Schutzausrüstung')).toBeTruthy()
    expect(within(own).queryByLabelText('Neue Bezeichnung für 4986')).toBeNull()
  })

  it('is removed only after the question', async () => {
    signedInAs('owner')
    serverSays('DELETE', '/settings/chart/accounts/a-1', { ...kept, own: [] })
    mount()

    await userEvent.click(await screen.findByRole('button', { name: 'Entfernen' }))

    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)

    const question = screen.getByRole('alertdialog', { name: 'Konto 4986 entfernen?' })

    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    await userEvent.click(within(question).getByRole('button', { name: 'Entfernen' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'DELETE')?.path).toBe(
        '/settings/chart/accounts/a-1',
      )
    })
  })

  it('is gone from the screen when another tab removed it already', async () => {
    signedInAs('owner')
    serverSays(
      'DELETE',
      '/settings/chart/accounts/a-1',
      { message: 'Dieses eigene Konto gibt es nicht mehr.' },
      404,
    )
    mount()

    await userEvent.click(await screen.findByRole('button', { name: 'Entfernen' }))

    const question = screen.getByRole('alertdialog', { name: 'Konto 4986 entfernen?' })

    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    await userEvent.click(within(question).getByRole('button', { name: 'Entfernen' }))

    expect(await screen.findByText('Dieses eigene Konto gibt es nicht mehr.')).toBeTruthy()
    await waitFor(() => {
      expect(screen.queryAllByText('Arbeitskleidung')).toEqual([])
    })
  })

  it('is kept, and the screen says it may be old, when the chart cannot be read again', async () => {
    signedInAs('owner')
    serverSays('POST', '/settings/chart/accounts', {
      ...kept,
      own: [
        ...kept.own,
        {
          id: 'a-2',
          number: '4987',
          name: 'Werkzeug',
          kind: 'Aufwand',
          euer: 'Übrige Betriebsausgaben',
          vat: null,
          bwa: 'Sonstige Kosten',
        },
      ],
    })
    mount()

    await userEvent.type(await screen.findByLabelText('Kontonummer'), '4987')
    await userEvent.type(screen.getByLabelText('Bezeichnung'), 'Werkzeug')
    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)
    await userEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }))

    expect(await screen.findByText(stale)).toBeTruthy()
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      body: { chart: 'skr03', number: '4987', name: 'Werkzeug' },
    })
    // Created, said apart from the list that may be old (#1147), until typed anew.
    expect(screen.getByText('Konto 4987 ist angelegt.')).toBeTruthy()

    await userEvent.type(screen.getByLabelText('Kontonummer'), '4')

    expect(screen.queryByText('Konto 4987 ist angelegt.')).toBeNull()
  })

  it('locks every other change on the screen while one is on its way', async () => {
    signedInAs('owner')

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    // The new account is on its way until the test lets its answer land.
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(JSON.stringify(kept), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            }
          })
        : answered(path, init),
    )
    mount()

    await userEvent.type(await screen.findByLabelText('Kontonummer'), '4987')
    await userEvent.type(screen.getByLabelText('Bezeichnung'), 'Werkzeug')
    await userEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }))

    // A control keeping the focus is locked with aria-disabled, one without it with disabled.
    const locked = (element: HTMLElement) =>
      element.hasAttribute('disabled') ||
      element.getAttribute('aria-disabled') === 'true' ||
      element.closest('fieldset')?.disabled === true
    const controls = () => [
      screen.getByRole('button', { name: 'Umbenennen' }),
      screen.getByRole('button', { name: 'Entfernen' }),
      screen.getByRole('radio', { name: 'SKR04' }),
    ]

    await waitFor(() => {
      expect(controls().map(locked)).toEqual([true, true, true])
    })

    land?.()

    await waitFor(() => {
      expect(controls().map(locked)).toEqual([false, false, false])
    })
  })

  it('is sent for the chart it was begun under, though another tab changed the chart meanwhile', async () => {
    signedInAs('owner')
    mount()

    await userEvent.type(await screen.findByLabelText('Kontonummer'), '4987')
    await userEvent.type(screen.getByLabelText('Bezeichnung'), 'Werkzeug')

    // Another tab chooses SKR04; this one reads it when it comes back into view.
    serverSays('GET', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    readOnReturn()
    expect(await screen.findByText('Gewählt: SKR04.')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')).toMatchObject({
        body: { chart: 'skr03', number: '4987', name: 'Werkzeug' },
      })
    })
  })
  it('is begun anew as well when no more than spaces are left in it', async () => {
    signedInAs('owner')
    mount()

    const number = await screen.findByLabelText('Kontonummer')
    const name = screen.getByLabelText('Bezeichnung')

    await userEvent.type(number, '4987')
    await userEvent.type(name, 'Werkzeug')
    await userEvent.clear(number)
    // The name goes over to a space at once, as when it is selected and typed over.
    await userEvent.tripleClick(name)
    await userEvent.keyboard(' ')

    serverSays('GET', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    readOnReturn()
    expect(await screen.findByText('Gewählt: SKR04.')).toBeTruthy()
    await userEvent.type(number, '6846')
    await userEvent.type(name, 'Arbeitskleidung')
    await userEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')).toMatchObject({
        body: { chart: 'skr04', number: '6846' },
      })
    })
  })

  it('is begun anew under the chart shown, once both fields are emptied', async () => {
    signedInAs('owner')
    mount()

    const number = await screen.findByLabelText('Kontonummer')
    const name = screen.getByLabelText('Bezeichnung')

    await userEvent.type(number, '4987')
    await userEvent.type(name, 'Werkzeug')

    // The chart changes; the draft is thrown away and a new one begun.
    serverSays('GET', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    readOnReturn()
    expect(await screen.findByText('Gewählt: SKR04.')).toBeTruthy()
    await userEvent.clear(number)
    await userEvent.clear(name)
    await userEvent.type(number, '6846')
    await userEvent.type(name, 'Arbeitskleidung')
    await userEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')).toMatchObject({
        body: { chart: 'skr04', number: '6846', name: 'Arbeitskleidung' },
      })
    })
  })
})
