import 'fake-indexeddb/auto'

import type { RoleKey } from '@opengewerk/domain'
import { SyncProvider, openLocalStore } from '@opengewerk/platform-web/sync'
import { TestServer } from '@opengewerk/platform-web/testing'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { anewForEachRecord } from '../../app/anew.js'
import type { SupplierArticlePage } from '../../session/articles.js'
import { SyncClient } from '../../sync/client.js'
import { EditSupplierScreen, NewSupplierScreen, SupplierList, SupplierScreen } from './suppliers.js'
import { aTenantChoice } from '../../session/test-tenants.js'

/**
 * The suppliers in the office (#296), as the boards `lieferanten_liste()`,
 * `lieferant()` and `neuer_lieferant()` draw them: master data on the device,
 * created through the outbox and changed at the route, and beside it the
 * articles each sells, which come from the server a page at a time.
 */

type Row = Record<string, unknown>

/** The stand in for the server, which also takes a change at the route. */
class Server extends TestServer {
  readonly patched: { entity: string; id: string; values: Row }[] = []
  readonly removed: { entity: string; id: string }[] = []

  override patch(entity: string, id: string, values: Readonly<Row>) {
    if (this.offline) {
      return Promise.reject(new TypeError('Failed to fetch'))
    }

    this.patched.push({ entity, id, values: { ...values } })

    const current = this.row(entity, id) ?? {}

    this.put(entity, { ...current, ...values, version: Number(current['version'] ?? 0) + 1 })

    return Promise.resolve(undefined)
  }

  override remove(entity: string, id: string) {
    this.removed.push({ entity, id })

    const current = this.row(entity, id) ?? {}

    this.put(entity, { ...current, deletedAt: '2026-09-28T08:00:00.000Z' })

    return Promise.resolve(undefined)
  }
}

interface Call {
  readonly path: string
  readonly method: string
  readonly body?: unknown
}

let calls: Call[]
let answers: {
  readonly method: string
  readonly test: RegExp
  readonly body: unknown
  readonly status: number
}[]
let server: Server
let client: SyncClient
let router: ReturnType<typeof makeRouter>
let counter = 0

function serverSays(method: string, test: RegExp, body: unknown, status = 200): void {
  answers.unshift({ method, test, body, status })
}

function signedInAs(...roles: RoleKey[]) {
  serverSays('GET', /^\/api\/auth\/get-session$/, {
    user: { id: 'u-1', email: 'britta@nord.example.de', name: 'Britta Büro' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', /^\/auth\/tenants$/, [aTenantChoice(roles)])
}

function makeRouter(path: string) {
  const root = createRootRoute()

  return createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/lieferanten', component: SupplierList }),
      createRoute({
        getParentRoute: () => root,
        path: '/lieferanten/neu',
        component: NewSupplierScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/lieferanten/$supplierId',
        component: SupplierScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/lieferanten/$supplierId/bearbeiten',
        component: EditSupplierScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/artikel/$articleId',
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    defaultRemountDeps: anewForEachRecord,
  })
}

let queries: QueryClient

async function mount(path: string, staleTime = 0) {
  queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } })
  client = await SyncClient.start({
    store: await openLocalStore(`lieferanten${String((counter += 1))}`),
    transport: server,
    writer: server,
    deviceId: 'office-computer',
    entities: ['suppliers', 'contacts'],
    onSignedOut: () => {},
  })

  await client.synchronise()
  router = makeRouter(path)

  render(
    <QueryClientProvider client={queries}>
      <SyncProvider client={client}>
        <RouterProvider router={router} />
      </SyncProvider>
    </QueryClientProvider>,
  )
}

/** What a supplier sells from the offset on, 30 in all. */
function sold(offset: number, purchase: boolean): SupplierArticlePage {
  const count = offset === 0 ? 25 : 5

  return {
    total: 30,
    rows: Array.from({ length: count }, (_, index) => ({
      supplierArticleId: `l-${String(offset + index)}`,
      supplierNumber: String(5700100 + offset + index),
      articleId: `a-${String(offset + index)}`,
      number: String(1000 + offset + index),
      designation: `Mantelleitung ${String(offset + index)}`,
      unit: 'metre' as const,
      frequent: false,
      main: index !== 1,
      purchase: purchase
        ? { unitPriceCents: 54, priceBase: 1 as const, validFrom: '2026-03-01' }
        : null,
    })),
  }
}

beforeEach(() => {
  calls = []
  answers = []
  server = new Server()
  server.put('suppliers', {
    id: 's-1',
    name: 'Elektro-Großhandel Rhein-Neckar GmbH',
    customerNumber: '448120',
    street: 'Industriestraße',
    houseNumber: '24',
    postalCode: '68169',
    city: 'Mannheim',
    country: 'DE',
    email: 'bestellung@egrn-elektro.de',
    phone: '0621 318 40-0',
    notes: 'Abholung bis 16 Uhr.',
  })
  server.put('suppliers', {
    id: 's-2',
    name: 'Kurpfalz Elektrohandel KG',
    postalCode: '69123',
    city: 'Heidelberg',
    country: 'DE',
  })
  // No articles unless a test names some, also for a supplier created in it.
  serverSays('GET', /^\/suppliers\/[^/]+\/articles\?/, { total: 0, rows: [] })
  // Nor a markup of its own.
  serverSays('GET', /^\/suppliers\/[^/]+\/markup$/, {
    basisPoints: null,
    business: 1500,
    pending: false,
  })
  // No metal prices unless a test names some (#462).
  serverSays('GET', /^\/suppliers\/[^/]+\/metal-prices\?/, { total: 0, current: [], rows: [] })
  // Nor any import (#297).
  serverSays('GET', /^\/suppliers\/[^/]+\/imports$/, [])
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: /min-width:\s*(37\.5|64)rem/.test(query),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    })

    const found = answers.find((entry) => entry.method === method && entry.test.test(path))

    return Promise.resolve(
      new Response(JSON.stringify(found?.body ?? {}), {
        status: found?.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  // The queries listen to the same event of the browser, once for all tests:
  // left offline, every later test would wait for a network forever.
  onlineManager.setOnline(true)
})

describe('the list of suppliers', () => {
  it('shows where each is, our number there and how many articles it sells, by name', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/article-counts$/, { 's-1': 214 })
    await mount('/lieferanten')

    const table = await screen.findByRole('table', { name: 'Alle Lieferanten des Betriebs' })
    const rows = within(table).getAllByRole('row').slice(1)

    expect(rows.map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual([
      'Elektro-Großhandel Rhein-Neckar GmbH',
      'Kurpfalz Elektrohandel KG',
    ])
    await waitFor(() => {
      expect(within(rows[0] as HTMLElement).getByText('214')).toBeTruthy()
    })
    expect(within(rows[0] as HTMLElement).getByText('448120')).toBeTruthy()
    expect(within(rows[1] as HTMLElement).getByText('nicht angegeben')).toBeTruthy()
    expect(within(rows[1] as HTMLElement).getByText('0')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Neuer Lieferant' })).toBeTruthy()
  })

  it('offers no new supplier to a technician', async () => {
    signedInAs('technician')
    await mount('/lieferanten')

    await screen.findByRole('table', { name: 'Alle Lieferanten des Betriebs' })
    expect(screen.queryByRole('button', { name: 'Neuer Lieferant' })).toBeNull()
  })
})

describe('a supplier', () => {
  it('shows its articles a page at a time, with the purchase price for the office', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?offset=0&limit=25$/, sold(0, true))
    serverSays('GET', /^\/suppliers\/s-1\/articles\?offset=25&limit=25$/, sold(25, true))
    await mount('/lieferanten/s-1')

    const table = await screen.findByRole('table', { name: 'Artikel des Lieferanten' })

    await waitFor(() => {
      expect(within(table).getByText('Einkaufspreis')).toBeTruthy()
    })
    expect(within(table).getAllByText('0,54 €')).toHaveLength(25)
    expect(screen.getByText('Unsere Kundennummer dort: 448120 · 30 Artikel')).toBeTruthy()
    expect(screen.getByText('Industriestraße 24, 68169 Mannheim')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Weiter' }))
    await screen.findByText('26 bis 30 von 30')
    expect(calls.some((call) => call.path === '/suppliers/s-1/articles?offset=25&limit=25')).toBe(
      true,
    )
  })

  it("has a markup of its own or the business's, which the office changes (#463)", async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', /^\/suppliers\/s-1\/markup$/, {
      basisPoints: null,
      business: 2500,
      pending: false,
    })
    serverSays('PUT', /^\/suppliers\/s-1\/markup$/, { basisPoints: 2200, pending: true })
    await mount('/lieferanten/s-1')

    expect(
      await screen.findByText(
        'Der Aufschlag des Betriebs, 25 %. Auf den Metallzuschlag wie im Betrieb: ohne Aufschlag.',
      ),
    ).toBeTruthy()

    const table = await screen.findByRole('table', { name: 'Artikel des Lieferanten' })

    // The second article has another main supplier.
    expect(within(table).getAllByText('Nein')).toHaveLength(1)

    await userEvent.click(screen.getByRole('button', { name: 'Ändern' }))
    await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), '22')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
        basisPoints: 2200,
        markupOnMetal: null,
      })
    })
  })

  it("goes back to the business's markup with an empty field (#463)", async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', /^\/suppliers\/s-1\/markup$/, {
      basisPoints: 2200,
      business: 2500,
      pending: true,
    })
    serverSays('PUT', /^\/suppliers\/s-1\/markup$/, { basisPoints: null, pending: true })
    await mount('/lieferanten/s-1')

    expect(
      await screen.findByText(
        '22 %, ein eigener Aufschlag. Auf den Metallzuschlag wie im Betrieb: ohne Aufschlag.',
      ),
    ).toBeTruthy()
    expect(screen.getByText('Die Verkaufspreise werden im Hintergrund neu gerechnet.')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Ändern' }))
    await userEvent.clear(screen.getByLabelText('Eigener Aufschlag'))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
        basisPoints: null,
        markupOnMetal: null,
      })
    })
  })

  it('is changed again after a save only once it is read anew (#1522)', async () => {
    const path = /^\/suppliers\/s-1\/markup$/
    const standing = (basisPoints: number) => ({ basisPoints, business: 2500, pending: false })

    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', path, standing(2200))
    serverSays('PUT', path, {})
    await mount('/lieferanten/s-1')

    const change = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Ändern' })
    const field = () => screen.getByLabelText<HTMLInputElement>('Eigener Aufschlag')
    const through = globalThis.fetch
    let read = () => {}
    const reading = new Promise<void>((resolve) => {
      read = resolve
    })

    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.clear(field())
    await userEvent.type(field(), '30')
    vi.stubGlobal('fetch', async (asked: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') {
        await reading
      }

      return through(asked, init)
    })
    serverSays('GET', path, standing(3000))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(change().disabled).toBe(true)
    })
    read()
    await waitFor(() => {
      expect(change().disabled).toBe(false)
    })
    await userEvent.click(change())
    expect(field().value).toBe('30')
    await userEvent.clear(field())
    await userEvent.type(field(), '22')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toEqual([
        { basisPoints: 3000, markupOnMetal: null },
        { basisPoints: 2200, markupOnMetal: null },
      ])
    })
  })

  it.each([
    ['sends what was typed, though it stood there for a while', '30', { basisPoints: 3000 }],
    ['leaves alone what somebody else set and nobody touched here', null, {}],
  ])('%s (#1522)', async (_, into, more) => {
    const standing = (basisPoints: number) => {
      serverSays('GET', /^\/suppliers\/s-1\/markup$/, {
        basisPoints,
        business: 2500,
        pending: false,
      })
    }

    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('PUT', /^\/suppliers\/s-1\/markup$/, {})
    standing(2200)
    await mount('/lieferanten/s-1')
    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))

    if (into !== null) {
      await userEvent.clear(screen.getByLabelText('Eigener Aufschlag'))
      await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), into)
    }

    standing(3000)
    await act(() => queries.invalidateQueries({ queryKey: ['supplier-markup', 's-1'] }))
    expect(await screen.findByText(/^Bisher 30 %/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toEqual([
        { markupOnMetal: null, ...more },
      ])
    })
  })

  it('sends a markup set back again where the answer to it got lost (#1522)', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', /^\/suppliers\/s-1\/markup$/, {
      basisPoints: 2200,
      business: 2500,
      pending: false,
    })
    await mount('/lieferanten/s-1')

    const through = globalThis.fetch
    const markup = () => screen.getByLabelText('Eigener Aufschlag')
    const puts = () => calls.filter((call) => call.method === 'PUT').map((call) => call.body)

    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.clear(markup())
    await userEvent.type(markup(), '30')
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText('Der Aufschlag ließ sich nicht speichern.')).toBeTruthy()

    vi.stubGlobal('fetch', through)
    serverSays('PUT', /^\/suppliers\/s-1\/markup$/, { basisPoints: 2200, pending: true })
    await userEvent.clear(markup())
    await userEvent.type(markup(), '22')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(puts()).toEqual([{ basisPoints: 2200, markupOnMetal: null }])
    })

    // Answered, it is known again, and a word on the metal goes alone.
    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.selectOptions(screen.getByLabelText('Aufschlag auf den Metallzuschlag'), 'off')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(puts().at(-1)).toEqual({ markupOnMetal: false })
    })
  })

  it('reads the articles again where the answer to a markup got lost, and not where it was refused (#1522)', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', /^\/suppliers\/s-1\/markup$/, {
      basisPoints: 2200,
      business: 2500,
      pending: false,
    })
    await mount('/lieferanten/s-1')
    await screen.findByRole('table', { name: 'Artikel des Lieferanten' })

    const reads = () =>
      calls.filter((call) => call.method === 'GET' && call.path.includes('/articles?')).length
    const before = reads()
    const save = async (status: number) => {
      serverSays('PUT', /^\/suppliers\/s-1\/markup$/, { message: `Nicht ${status}.` }, status)
      await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
      await screen.findByText(`Nicht ${status}.`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }

    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.clear(screen.getByLabelText('Eigener Aufschlag'))
    await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), '30')
    await save(422)
    expect(reads()).toBe(before)
    await save(502)
    expect(reads()).toBe(before + 1)
  })

  it('leaves the markup alone in a form opened again after a lost answer, and shows it as it stands (#1522)', async () => {
    const standing = (basisPoints: number) => {
      serverSays('GET', /^\/suppliers\/s-1\/markup$/, {
        basisPoints,
        business: 2500,
        pending: false,
      })
    }

    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    standing(2200)
    await mount('/lieferanten/s-1')

    const through = globalThis.fetch

    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.clear(screen.getByLabelText('Eigener Aufschlag'))
    await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), '30')
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('alert')
    vi.stubGlobal('fetch', through)

    // A colleague sets another one before the form is given up.
    standing(2800)
    serverSays('PUT', /^\/suppliers\/s-1\/markup$/, { pending: false })

    let read: (() => void) | undefined
    const reading = new Promise<void>((resolve) => {
      read = resolve
    })

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      await reading

      return through(path, init)
    })
    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }))
    // Not before the one that stands there by now is read.
    expect(screen.getByText(/^22 %, ein eigener Aufschlag/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ändern' })).toHaveProperty('disabled', true)
    read?.()
    expect(await screen.findByText(/^28 %, ein eigener Aufschlag/)).toBeTruthy()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Ändern' })).toHaveProperty('disabled', false)
    })
    await userEvent.click(screen.getByRole('button', { name: 'Ändern' }))
    await userEvent.selectOptions(screen.getByLabelText('Aufschlag auf den Metallzuschlag'), 'off')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PUT').at(-1)?.body).toEqual({
        markupOnMetal: false,
      })
    })
  })

  it('opens no form after a lost answer on a page left and come back to either, before it is read (#1522)', async () => {
    const standing = (basisPoints: number) => {
      serverSays('GET', /^\/suppliers\/s-1\/markup$/, {
        basisPoints,
        business: 2500,
        pending: false,
      })
    }

    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    standing(2200)
    // What was read counts as new for a while, as it does in the application.
    await mount('/lieferanten/s-1', 30_000)

    const through = globalThis.fetch

    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.clear(screen.getByLabelText('Eigener Aufschlag'))
    await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), '30')
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('alert')
    standing(3000)

    let read = () => {}
    const reading = new Promise<void>((resolve) => {
      read = resolve
    })

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      await reading

      return through(path, init)
    })
    await act(() => router.navigate({ to: '/lieferanten' }))
    await act(() => router.navigate({ to: '/lieferanten/s-1' }))
    expect(await screen.findByText(/^22 %, ein eigener Aufschlag/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ändern' })).toHaveProperty('disabled', true)
    read()
    expect(await screen.findByText(/^30 %, ein eigener Aufschlag/)).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Ändern' })).toHaveProperty('disabled', false)
    })
  })

  it('hands nothing typed for one supplier on to the next (#1530)', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-\d\/articles\?/, sold(0, true))
    serverSays('GET', /^\/suppliers\/s-\d\/markup$/, {
      basisPoints: 2200,
      business: 2500,
      pending: false,
    })
    await mount('/lieferanten/s-1')

    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.clear(screen.getByLabelText('Eigener Aufschlag'))
    await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), '30')
    await userEvent.click(await screen.findByRole('button', { name: 'Weiter' }))
    await screen.findByText('26 bis 30 von 30')
    await act(() => router.navigate({ to: '/lieferanten/s-2' }))

    expect(await screen.findByRole('heading', { name: 'Kurpfalz Elektrohandel KG' })).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Ändern' })).toBeTruthy()
    expect(screen.queryByLabelText('Eigener Aufschlag')).toBeNull()
    await screen.findByText('1 bis 25 von 30')
  })

  it('opens no form again without a connection before it is read what stands there (#1522)', async () => {
    const standing = (basisPoints: number) => {
      serverSays('GET', /^\/suppliers\/s-1\/markup$/, {
        basisPoints,
        business: 2500,
        pending: false,
      })
    }

    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    standing(2200)
    await mount('/lieferanten/s-1')

    const through = globalThis.fetch

    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.clear(screen.getByLabelText('Eigener Aufschlag'))
    await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), '30')
    act(() => {
      onlineManager.setOnline(false)
    })
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    // It says so at once, and waits for no connection.
    await screen.findByRole('alert')
    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(screen.getByRole('button', { name: 'Ändern' })).toHaveProperty('disabled', true)
    expect(screen.getAllByText(/^Der neue Stand ließ sich nicht laden/).length).toBeGreaterThan(0)

    vi.stubGlobal('fetch', through)
    standing(3000)
    act(() => {
      onlineManager.setOnline(true)
    })
    expect(await screen.findByText(/^30 %, ein eigener Aufschlag/)).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Ändern' })).toHaveProperty('disabled', false)
    })
  })

  it('is not given up while it is being saved, as its answer may still get lost (#1522)', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', /^\/suppliers\/s-1\/markup$/, {
      basisPoints: 2200,
      business: 2500,
      pending: false,
    })
    await mount('/lieferanten/s-1')

    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), '5')

    const giveUp = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Abbrechen' })

    expect(giveUp().disabled).toBe(false)

    let fail: (() => void) | undefined

    vi.stubGlobal(
      'fetch',
      () =>
        new Promise<Response>((_, reject) => {
          fail = () => {
            reject(new TypeError('Failed to fetch'))
          }
        }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(fail).toBeDefined()
    })
    expect(giveUp().disabled).toBe(true)
    fail?.()
    await waitFor(() => {
      expect(giveUp().disabled).toBe(false)
    })
  })

  it('sends a word on the metal alone, without the markup, so that nothing is worked out anew (#462)', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', /^\/suppliers\/s-1\/markup$/, {
      basisPoints: 2200,
      business: 2500,
      markupOnMetal: null,
      businessOnMetal: true,
      pending: false,
    })
    serverSays('PUT', /^\/suppliers\/s-1\/markup$/, { pending: false })
    await mount('/lieferanten/s-1')

    expect(
      await screen.findByText(
        '22 %, ein eigener Aufschlag. Auf den Metallzuschlag wie im Betrieb: mit Aufschlag.',
      ),
    ).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Ändern' }))
    await userEvent.selectOptions(screen.getByLabelText('Aufschlag auf den Metallzuschlag'), 'off')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ markupOnMetal: false })
    })
  })

  it("lists the supplier's metal prices and takes a new one (#462)", async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', /^\/suppliers\/s-1\/metal-prices\?offset=0&limit=25$/, {
      total: 2,
      current: ['m-2'],
      rows: [
        { id: 'm-2', metal: 'copper', validFrom: '2026-10-30', priceCents: 138_940 },
        { id: 'm-1', metal: 'copper', validFrom: '2026-10-29', priceCents: 139_510 },
      ],
    })
    serverSays('POST', /^\/suppliers\/s-1\/metal-prices$/, { id: 'm-3' })
    await mount('/lieferanten/s-1')

    const table = await screen.findByRole('table', { name: 'Metallpreise des Lieferanten' })

    await waitFor(() => {
      expect(within(table).getByText('1.389,40 €')).toBeTruthy()
    })
    expect(within(table).getByText('Gilt')).toBeTruthy()
    expect(within(table).getByText('Vorher')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Metallpreis eintragen' }))

    const form = screen.getByRole('form', { name: 'Neuer Metallpreis' })

    await userEvent.selectOptions(within(form).getByLabelText('Metall'), 'aluminium')
    await userEvent.type(within(form).getByLabelText('Preis in Euro je 100 kg'), '318,40')
    await userEvent.click(within(form).getByRole('button', { name: 'Preis anlegen' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
        metal: 'aluminium',
        priceCents: 31_840,
      })
    })
  })

  it.each([
    ['reads the metal prices again where the answer got lost', 502, 1],
    ['leaves them alone where the server refused', 422, 0],
  ])('%s (#1522)', async (_, status, more) => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', /^\/suppliers\/s-1\/metal-prices\?offset=0&limit=25$/, {
      total: 1,
      current: ['m-1'],
      rows: [{ id: 'm-1', metal: 'copper', validFrom: '2026-10-29', priceCents: 139_510 }],
    })
    serverSays('POST', /^\/suppliers\/s-1\/metal-prices$/, { message: 'Gerade nicht.' }, status)
    serverSays(
      'DELETE',
      /^\/suppliers\/s-1\/metal-prices\/m-1$/,
      { message: 'Auch nicht.' },
      status,
    )
    await mount('/lieferanten/s-1')

    const reads = () =>
      calls.filter((call) => call.method === 'GET' && call.path.includes('/metal-prices?')).length
    // With a price the selling prices change, which the list of its articles shows.
    const readsOfArticles = () =>
      calls.filter((call) => call.method === 'GET' && call.path.includes('/articles?')).length

    await screen.findByText('1.395,10 €')

    const before = reads()
    const articlesBefore = readsOfArticles()

    await userEvent.click(screen.getByRole('button', { name: 'Metallpreis eintragen' }))

    const form = screen.getByRole('form', { name: 'Neuer Metallpreis' })

    await userEvent.type(within(form).getByLabelText('Preis in Euro je 100 kg'), '318,40')
    await userEvent.click(within(form).getByRole('button', { name: 'Preis anlegen' }))
    expect(await within(form).findByText('Gerade nicht.')).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(reads()).toBe(before + more)
    expect(readsOfArticles()).toBe(articlesBefore + more)

    await userEvent.click(screen.getAllByRole('button', { name: /entfernen/i })[0]!)
    expect(await screen.findByText('Auch nicht.')).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(reads()).toBe(before + 2 * more)
    expect(readsOfArticles()).toBe(articlesBefore + 2 * more)
  })

  it('keeps the metal prices and the form where reading them again fails as well (#1522)', async () => {
    const path = /^\/suppliers\/s-1\/metal-prices\?offset=0&limit=25$/

    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', path, {
      total: 1,
      current: ['m-1'],
      rows: [{ id: 'm-1', metal: 'copper', validFrom: '2026-10-29', priceCents: 139_510 }],
    })
    serverSays('POST', /^\/suppliers\/s-1\/metal-prices$/, { message: 'Gerade nicht.' }, 502)
    serverSays('DELETE', /\/metal-prices\/m-1$/, { message: 'Auch nicht.' }, 502)
    await mount('/lieferanten/s-1')
    await screen.findByText('1.395,10 €')
    await userEvent.click(screen.getByRole('button', { name: 'Metallpreis eintragen' }))

    const price = screen.getByLabelText<HTMLInputElement>('Preis in Euro je 100 kg')

    await userEvent.type(price, '262,10')
    serverSays('GET', path, { message: 'Das Lesen nicht.' }, 502)
    await userEvent.click(screen.getByRole('button', { name: 'Preis anlegen' }))

    expect(
      await screen.findByText(/^Der neue Stand ließ sich nicht laden/, {}, { timeout: 4000 }),
    ).toBeTruthy()
    expect(screen.getByText('Gerade nicht.')).toBeTruthy()
    expect(price.isConnected).toBe(true)
    expect(price.value).toBe('262,10')

    await userEvent.click(screen.getAllByRole('button', { name: /entfernen/i })[0]!)
    expect(await screen.findByText('Auch nicht.')).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByText('Auch nicht.')).toBeTruthy()
    expect(screen.getByText('1.395,10 €')).toBeTruthy()
  })

  it('says on a phone too why a metal price could not be removed (#1531)', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', /\/metal-prices\?/, {
      total: 1,
      current: ['m-1'],
      rows: [{ id: 'm-1', metal: 'copper', validFrom: '2026-10-29', priceCents: 139_510 }],
    })
    serverSays('DELETE', /\/metal-prices\/m-1$/, { message: 'Gerade nicht.' }, 409)
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    await mount('/lieferanten/s-1')
    await screen.findByText('1.395,10 €')
    // Cards, and no table a message could stand in.
    expect(screen.queryByRole('table', { name: 'Metallpreise des Lieferanten' })).toBeNull()

    // Far down in the cards somebody would otherwise not see that there is a message.
    const shown: (string | null)[] = []

    Element.prototype.scrollIntoView = function (this: Element) {
      shown.push(this.textContent)
    }

    try {
      for (const times of [1, 2]) {
        await userEvent.click(screen.getByRole('button', { name: /^Kupfer ab .* entfernen$/ }))
        await waitFor(() => {
          expect(shown).toHaveLength(times)
        })
        expect(screen.getByRole('alert').textContent).toBe('Gerade nicht.')
      }
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }

    expect(shown).toEqual(['Gerade nicht.', 'Gerade nicht.'])
  })

  it('brings the message into sight for each of two prices that could not be removed (#1531)', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', /\/metal-prices\?/, {
      total: 2,
      current: ['m-1'],
      rows: [
        { id: 'm-1', metal: 'copper', validFrom: '2026-10-29', priceCents: 139_510 },
        { id: 'm-2', metal: 'copper', validFrom: '2026-10-01', priceCents: 131_000 },
      ],
    })
    serverSays('DELETE', /\/metal-prices\/m-\d$/, { message: 'Gerade nicht.' }, 409)

    // Both are asked for before the first is refused.
    const through = globalThis.fetch
    const refuse: (() => void)[] = []

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        await new Promise<void>((resolve) => {
          refuse.push(resolve)
        })
      }

      return through(path, init)
    })
    await mount('/lieferanten/s-1')

    const shown: (string | null)[] = []

    Element.prototype.scrollIntoView = function (this: Element) {
      shown.push(this.textContent)
    }

    try {
      for (const button of await screen.findAllByRole('button', {
        name: /^Kupfer ab .* entfernen$/,
      })) {
        await userEvent.click(button)
      }

      await waitFor(() => {
        expect(refuse).toHaveLength(2)
      })

      for (const [index, answer] of refuse.entries()) {
        answer()
        await waitFor(() => {
          expect(shown).toHaveLength(index + 1)
        })
      }
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }

    expect(shown).toEqual(['Gerade nicht.', 'Gerade nicht.'])
  })

  it('keeps its articles where reading them again after a lost answer fails (#1522)', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('POST', /^\/suppliers\/s-1\/metal-prices$/, { message: 'Gerade nicht.' }, 502)
    serverSays('GET', /\/metal-prices\?/, { total: 0, current: [], rows: [] })
    await mount('/lieferanten/s-1')

    const table = await screen.findByRole('table', { name: 'Artikel des Lieferanten' })

    await userEvent.click(screen.getByRole('button', { name: 'Metallpreis eintragen' }))
    await userEvent.type(screen.getByLabelText('Preis in Euro je 100 kg'), '262,10')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, { message: 'Das Lesen nicht.' }, 502)
    await userEvent.click(screen.getByRole('button', { name: 'Preis anlegen' }))

    expect(
      await screen.findByText(/^Der neue Stand ließ sich nicht laden/, {}, { timeout: 4000 }),
    ).toBeTruthy()
    expect(table.isConnected).toBe(true)
    expect(within(table).getByText('Mantelleitung 0')).toBeTruthy()
    expect(within(table).getAllByText(/^0,54 €/)).toHaveLength(25)
  })

  it('says so too where it had no article before, once for each part that could not be read (#1522)', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, { total: 0, rows: [] })
    serverSays('POST', /^\/suppliers\/s-1\/metal-prices$/, { message: 'Gerade nicht.' }, 502)
    serverSays('GET', /\/metal-prices\?/, { total: 0, current: [], rows: [] })
    await mount('/lieferanten/s-1')
    await screen.findByText(/^Noch kein Artikel von diesem Lieferanten/)
    await userEvent.click(await screen.findByRole('button', { name: 'Metallpreis eintragen' }))
    await userEvent.type(screen.getByLabelText('Preis in Euro je 100 kg'), '262,10')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, { message: 'Das Lesen nicht.' }, 502)
    serverSays('GET', /\/metal-prices\?/, { message: 'Das Lesen nicht.' }, 502)
    await userEvent.click(screen.getByRole('button', { name: 'Preis anlegen' }))

    await waitFor(
      () => {
        expect(screen.getAllByText(/^Der neue Stand ließ sich nicht laden/)).toHaveLength(2)
      },
      { timeout: 4000 },
    )
    expect(screen.getByText(/^Noch kein Artikel von diesem Lieferanten/)).toBeTruthy()

    // Each stays in sight with its own part alone, so that none covers another.
    const parts = screen
      .getAllByText(/^Der neue Stand ließ sich nicht laden/)
      .map((each) => each.closest('[role="status"]')?.parentElement)

    expect(parts[0]).not.toBe(parts[1])
  })

  it('reads the markup again for whoever left the page after its answer got lost (#1522)', async () => {
    const path = /^\/suppliers\/s-1\/markup$/
    const standing = (basisPoints: number) => ({ basisPoints, business: 2500, pending: false })

    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', path, standing(2200))
    serverSays('PUT', path, { message: 'Gerade nicht.' }, 502)
    // What was just read counts for a while, as in the application.
    await mount('/lieferanten/s-1', 30_000)
    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.clear(screen.getByLabelText('Eigener Aufschlag'))
    await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), '30')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText('Gerade nicht.')
    serverSays('GET', path, standing(3000))
    await act(() => router.navigate({ to: '/lieferanten' }))
    await act(() => router.navigate({ to: '/lieferanten/s-1' }))
    expect(await screen.findByText(/^30 %, ein eigener Aufschlag/)).toBeTruthy()
  })

  it('reads it again also where it was being read while the answer got lost (#1522)', async () => {
    const path = /^\/suppliers\/s-1\/markup$/
    const standing = (basisPoints: number) => ({ basisPoints, business: 2500, pending: false })

    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', path, standing(2200))
    serverSays('PUT', path, { message: 'Gerade nicht.' }, 502)
    await mount('/lieferanten/s-1', 30_000)
    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.clear(screen.getByLabelText('Eigener Aufschlag'))
    await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), '30')

    // Asked for before the save, and here only after it, with what stood there before.
    const through = globalThis.fetch
    let letGo = () => {}
    const held = new Promise<void>((resolve) => {
      letGo = resolve
    })
    let reading = false

    vi.stubGlobal('fetch', async (asked: string, init?: RequestInit) => {
      const answer = await through(asked, init)

      if (asked.endsWith('/suppliers/s-1/markup') && init?.method !== 'PUT') {
        reading = true
        await held
      }

      return answer
    })
    await act(() => {
      void queries.invalidateQueries({ queryKey: ['supplier-markup', 's-1'] })

      return Promise.resolve()
    })
    await waitFor(() => {
      expect(reading).toBe(true)
    })
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText('Gerade nicht.')
    vi.stubGlobal('fetch', through)
    serverSays('GET', path, standing(3000))
    letGo()
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    await act(() => router.navigate({ to: '/lieferanten' }))
    await act(() => router.navigate({ to: '/lieferanten/s-1' }))
    expect(await screen.findByText(/^30 %, ein eigener Aufschlag/)).toBeTruthy()
  })

  it('reads it again also where the answer gets lost only after coming back to the page (#1522)', async () => {
    const path = /^\/suppliers\/s-1\/markup$/
    const standing = (basisPoints: number) => ({ basisPoints, business: 2500, pending: false })

    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', path, standing(2200))
    serverSays('PUT', path, { message: 'Gerade nicht.' }, 502)
    await mount('/lieferanten/s-1', 30_000)
    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.clear(screen.getByLabelText('Eigener Aufschlag'))
    await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), '30')

    const through = globalThis.fetch
    let lose = () => {}
    const held = new Promise<void>((resolve) => {
      lose = resolve
    })

    vi.stubGlobal('fetch', async (asked: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        await held
      }

      return through(asked, init)
    })
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await act(() => router.navigate({ to: '/lieferanten' }))
    await act(() => router.navigate({ to: '/lieferanten/s-1' }))
    expect(await screen.findByText(/^22 %, ein eigener Aufschlag/)).toBeTruthy()

    const change = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Ändern' })

    expect(change().disabled).toBe(true)
    serverSays('GET', path, { message: 'Das Lesen nicht.' }, 502)
    lose()
    // Where the reading fails as well, it stays locked and says why.
    expect(
      await screen.findByText(/^Der neue Stand ließ sich nicht laden/, {}, { timeout: 4000 }),
    ).toBeTruthy()
    expect(change().disabled).toBe(true)
    serverSays('GET', path, standing(3000))
    await userEvent.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    expect(await screen.findByText(/^30 %, ein eigener Aufschlag/)).toBeTruthy()
    await waitFor(() => {
      expect(change().disabled).toBe(false)
    })
  })

  it('says why the markup stays locked where reading it again fails, and offers to (#1522)', async () => {
    const path = /^\/suppliers\/s-1\/markup$/
    const standing = (basisPoints: number) => ({ basisPoints, business: 2500, pending: false })

    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    serverSays('GET', path, standing(2200))
    serverSays('PUT', path, { message: 'Gerade nicht.' }, 502)
    await mount('/lieferanten/s-1')
    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.clear(screen.getByLabelText('Eigener Aufschlag'))
    await userEvent.type(screen.getByLabelText('Eigener Aufschlag'), '30')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText('Gerade nicht.')
    serverSays('GET', path, { message: 'Das Lesen nicht.' }, 502)
    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }))

    expect(
      await screen.findByText(/^Der neue Stand ließ sich nicht laden/, {}, { timeout: 4000 }),
    ).toBeTruthy()
    expect(screen.getByText(/^22 %, ein eigener Aufschlag/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ändern' })).toHaveProperty('disabled', true)

    serverSays('GET', path, standing(3000))
    await userEvent.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    expect(await screen.findByText(/^30 %, ein eigener Aufschlag/)).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Ändern' })).toHaveProperty('disabled', false)
    })
    expect(screen.queryByText(/^Der neue Stand ließ sich nicht laden/)).toBeNull()
  })

  it('reads the markup again when the form is given up after the word on the metal alone got lost (#1522)', async () => {
    const standing = (markupOnMetal: boolean | null) => {
      serverSays('GET', /^\/suppliers\/s-1\/markup$/, {
        basisPoints: 2200,
        business: 2500,
        markupOnMetal,
        businessOnMetal: false,
        pending: false,
      })
    }

    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    standing(null)
    serverSays('PUT', /^\/suppliers\/s-1\/markup$/, { message: 'Gerade nicht.' }, 502)
    await mount('/lieferanten/s-1')
    await userEvent.click(await screen.findByRole('button', { name: 'Ändern' }))
    await userEvent.selectOptions(screen.getByLabelText('Aufschlag auf den Metallzuschlag'), 'on')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText('Gerade nicht.')

    // The markup itself was never sent, and is not worked out anew for it.
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toEqual([
        { markupOnMetal: true },
        { markupOnMetal: true },
      ])
    })
    await screen.findByText('Gerade nicht.')
    standing(true)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Abbrechen' })).toHaveProperty('disabled', false)
    })
    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }))
    expect(await screen.findByText(/Auf den Metallzuschlag: mit Aufschlag/)).toBeTruthy()
  })

  it('refuses a metal price of nothing before it is sent (#462)', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, true))
    await mount('/lieferanten/s-1')

    await userEvent.click(await screen.findByRole('button', { name: 'Metallpreis eintragen' }))

    const form = screen.getByRole('form', { name: 'Neuer Metallpreis' })

    await userEvent.type(within(form).getByLabelText('Preis in Euro je 100 kg'), '0')
    await userEvent.click(within(form).getByRole('button', { name: 'Preis anlegen' }))

    expect(
      await within(form).findByText(
        'Der Metallpreis ist ein Betrag in Euro je 100 kg, größer als null.',
      ),
    ).toBeTruthy()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('shows a technician its articles without a purchase price, and nothing to change', async () => {
    signedInAs('technician')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, sold(0, false))
    await mount('/lieferanten/s-1')

    const table = await screen.findByRole('table', { name: 'Artikel des Lieferanten' })

    expect(within(table).queryByText('Einkaufspreis')).toBeNull()
    expect(within(table).getByText('5700100')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Bearbeiten' })).toBeNull()
    // Nor the metal prices (#462).
    expect(screen.queryByRole('table', { name: 'Metallpreise des Lieferanten' })).toBeNull()
  })
})

describe('the people at a supplier', () => {
  it('are kept by whoever keeps the suppliers, and hang on the supplier', async () => {
    signedInAs('office')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, { total: 0, rows: [] })
    await mount('/lieferanten/s-1')

    const people = await screen.findByRole('region', { name: 'Ansprechpartner' })

    await userEvent.click(await within(people).findByRole('button', { name: 'Anlegen' }))
    await userEvent.type(within(people).getByLabelText(/^Nachname/), 'Stein')
    await userEvent.type(within(people).getByLabelText('Telefon'), '0621 318 40-12')
    await userEvent.click(within(people).getByRole('button', { name: 'Anlegen' }))

    await waitFor(() => {
      expect(server.operations().some((operation) => operation.entity === 'contacts')).toBe(true)
    })

    const created = server.operations().find((operation) => operation.entity === 'contacts')

    expect(
      Object.fromEntries(created?.patches.map((patch) => [patch.field, patch.to]) ?? []),
    ).toMatchObject({ supplierId: 's-1', familyName: 'Stein' })
  })

  it('are only read by a technician', async () => {
    signedInAs('technician')
    serverSays('GET', /^\/suppliers\/s-1\/articles\?/, { total: 0, rows: [] })
    server.put('contacts', {
      id: 'k-1',
      supplierId: 's-1',
      familyName: 'Stein',
      role: 'Innendienst',
    })
    await mount('/lieferanten/s-1')

    const people = await screen.findByRole('region', { name: 'Ansprechpartner' })

    expect(await within(people).findByText('Stein')).toBeTruthy()
    expect(within(people).queryByRole('button', { name: 'Anlegen' })).toBeNull()
  })
})

describe('the form of a supplier', () => {
  it('creates one through the outbox, also without a connection', async () => {
    signedInAs('office')
    await mount('/lieferanten/neu')
    server.offline = true

    await userEvent.type(await screen.findByLabelText(/^Name/), 'Leuchten Wagner GmbH')
    await userEvent.type(screen.getByLabelText(/^Unsere Kundennummer dort/), 'W-1188')
    await userEvent.type(screen.getByLabelText('Ort'), 'Ludwigshafen')
    await userEvent.click(screen.getByRole('button', { name: 'Lieferant anlegen' }))

    await waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/lieferanten\/[0-9a-f-]{36}$/)
    })
    expect(client.status().pending).toBe(1)

    server.offline = false
    await client.synchronise()

    const [created] = server.operations()

    expect(created?.entity).toBe('suppliers')
    expect(created?.kind).toBe('create')
    expect(
      Object.fromEntries(created?.patches.map((patch) => [patch.field, patch.to]) ?? []),
    ).toMatchObject({
      name: 'Leuchten Wagner GmbH',
      customerNumber: 'W-1188',
      city: 'Ludwigshafen',
      country: 'DE',
    })
  })

  it('refuses a customer number that is too long before anything is sent', async () => {
    signedInAs('office')
    await mount('/lieferanten/neu')

    await userEvent.type(await screen.findByLabelText(/^Name/), 'Leuchten Wagner GmbH')
    await userEvent.type(screen.getByLabelText(/^Unsere Kundennummer dort/), 'W'.repeat(41))
    await userEvent.click(screen.getByRole('button', { name: 'Lieferant anlegen' }))

    expect(await screen.findByText('Eine Kundennummer hat höchstens 40 Zeichen.')).toBeTruthy()
    expect(client.status().pending).toBe(0)
    expect(server.operations()).toHaveLength(0)
  })

  it('changes one at the route, and says so when there is no connection', async () => {
    signedInAs('office')
    await mount('/lieferanten/s-1/bearbeiten')

    const phone = await screen.findByLabelText('Telefon')

    await userEvent.clear(phone)
    await userEvent.type(phone, '0621 318 40-12')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/lieferanten/s-1')
    })
    expect(server.patched).toHaveLength(1)
    // The field that changed and nothing else, so that a field somebody else
    // changed meanwhile is not put back (opengewerk-haustechnik#31).
    expect(server.patched[0]?.values).toEqual({ phone: '0621 318 40-12' })
    expect(server.operations()).toHaveLength(0)
  })

  it('sends a field set back after the answer got lost (#1522)', async () => {
    signedInAs('office')
    await mount('/lieferanten/s-1/bearbeiten')

    const phone = await screen.findByLabelText<HTMLInputElement>('Telefon')
    const before = phone.value
    const save = () => userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    const lost = vi.spyOn(server, 'patch').mockRejectedValue(new TypeError('Failed to fetch'))

    await userEvent.type(phone, '6')
    await save()
    await screen.findByRole('alert')
    lost.mockRestore()

    await userEvent.type(phone, '{Backspace}')
    await save()
    await waitFor(() => {
      expect(server.patched.map(({ values }) => values)).toEqual([{ phone: before }])
    })
  })

  it('is closed for changes while there is no connection', async () => {
    signedInAs('office')
    await mount('/lieferanten/s-1/bearbeiten')
    await screen.findByLabelText('Telefon')

    // What the browser says when the network goes, which the client listens to.
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })

    expect(
      await screen.findByText(
        'Stammdaten werden nur mit Verbindung geändert. Gerade ist keine da.',
      ),
    ).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('removes one after a question, at the route', async () => {
    signedInAs('office')
    await mount('/lieferanten/s-2/bearbeiten')

    await userEvent.click(await screen.findByRole('button', { name: 'Lieferant löschen' }))

    const dialog = await screen.findByRole('alertdialog', {
      name: '„Kurpfalz Elektrohandel KG“ löschen?',
    })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Löschen' }))

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/lieferanten')
    })
    expect(server.removed).toEqual([{ entity: 'suppliers', id: 's-2' }])
  })
})
