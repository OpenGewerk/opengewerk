import 'fake-indexeddb/auto'

import type {
  BilledAmount,
  Operation,
  OperationReceipt,
  RecordState,
  RoleKey,
} from '@opengewerk/domain'
import { lineNetCents, receivedShare } from '@opengewerk/domain'
import { date, today } from '@opengewerk/platform-web/format'
import { SyncProvider, openLocalStore } from '@opengewerk/platform-web/sync'
import type { DirectWriter, PullResult, SyncTransport } from '@opengewerk/platform-web/sync'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SyncClient } from '../../sync/client.js'
import { clearMoneyRequests } from '../../app/money-request.js'
import { DocumentScreen } from './documents.js'
import { JobScreen } from './jobs.js'
import { TextSnippetScreen } from './text-snippets.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { isLocked } from '@opengewerk/platform-web/testing'

/**
 * The office side of #72: a quote with titles and positions, the estimate as
 * a kind of its own, the refusal of an issued document that says why, the
 * order confirmation made out of a quote, and the texts it is written from.
 *
 * The stand in for the server takes what the outbox sends and hands it back
 * on the next pull, the way the real one does, so a line added on the screen
 * is on the screen afterwards and not only in a list of sent operations.
 */

type Row = Record<string, unknown>

class Server implements SyncTransport, DirectWriter {
  readonly sent: Operation[][] = []
  private readonly tables = new Map<string, Map<string, Row>>()
  private changed = new Map<string, Set<string>>()
  private cursor = 1

  put(entity: string, row: Row): void {
    const table = this.tables.get(entity) ?? new Map<string, Row>()
    const id = String(row['id'])

    table.set(id, row)
    this.tables.set(entity, table)
    this.changed.set(entity, (this.changed.get(entity) ?? new Set()).add(id))
  }

  row(entity: string, id: string): Row | undefined {
    return this.tables.get(entity)?.get(id)
  }

  private apply(entity: string, id: string, values: Row, removed = false): void {
    const current = this.row(entity, id) ?? { id, deletedAt: null, version: 0 }
    const next: Row = {
      ...current,
      ...values,
      version: Number(current['version'] ?? 0) + 1,
      deletedAt: removed ? '2026-09-21T08:00:00.000Z' : (current['deletedAt'] ?? null),
    }

    if (entity === 'document_lines') {
      next['netCents'] = lineNetCents({
        quantityMilli: Number(next['quantityMilli'] ?? 0),
        unitPriceCents: Number(next['unitPriceCents'] ?? 0),
      })
    }

    this.put(entity, next)
  }

  push(_deviceId: string, operations: readonly Operation[]) {
    this.sent.push([...operations])

    for (const operation of operations) {
      this.apply(
        operation.entity,
        operation.recordId,
        Object.fromEntries(operation.patches.map((patch) => [patch.field, patch.to])),
        operation.kind === 'delete',
      )
    }

    return Promise.resolve(
      operations.map((operation): OperationReceipt => ({
        operationId: operation.id,
        outcome: 'applied',
        reason: null,
        fields: [],
      })),
    )
  }

  pull(): Promise<PullResult> {
    const changes = [...this.changed].map(([entity, ids]) => ({
      entity,
      rows: [...ids].map((id) => this.row(entity, id) as RecordState),
    }))

    this.changed = new Map()
    this.cursor += 1

    return Promise.resolve({ changes, cursor: this.cursor, hasMore: false })
  }

  conflicts() {
    return Promise.resolve([])
  }

  resolve() {
    return Promise.resolve()
  }

  patch(entity: string, id: string, values: Readonly<Record<string, unknown>>) {
    this.apply(entity, id, { ...values })

    return Promise.resolve(undefined)
  }

  remove(entity: string, id: string) {
    this.apply(entity, id, {}, true)

    return Promise.resolve(undefined)
  }

  /** Everything the outbox sent for one kind of record, in order. */
  operationsOn(entity: string): Operation[] {
    return this.sent.flat().filter((operation) => operation.entity === entity)
  }
}

/** What an operation set, as one object. */
function valuesOf(operation: Operation | undefined): Row {
  return Object.fromEntries((operation?.patches ?? []).map((patch) => [patch.field, patch.to]))
}

type Answer = { status: number; body: unknown }

let server: Server
let calls: { method: string; path: string; body: unknown }[]
let answers: Map<string, (body: unknown) => Answer>
let counter = 0

function serverSays(method: string, path: string, answer: (body: unknown) => Answer): void {
  answers.set(`${method} ${path}`, answer)
}

/** Signed in with these roles, and with other rights than they hold where `over` says. */
function signedInWith(roles: RoleKey[], over: Parameters<typeof aTenantChoice>[1] = {}) {
  serverSays('GET', '/api/auth/get-session', () => ({
    status: 200,
    body: {
      user: { id: 'u-1', email: 'buero@nord.example.de', name: 'Britta Büro' },
      session: { activeTenantId: 't-1' },
    },
  }))
  serverSays('GET', '/auth/tenants', () => ({
    status: 200,
    body: [aTenantChoice(roles, over)],
  }))
}

const customer = { id: 'c-1', kind: 'private', name: 'Familie Berg', version: 1, deletedAt: null }

/** What the server says about the instructions of a document that has none. */
const noInstructions = {
  fixed: false,
  variant: 'service',
  choices: [],
  printed: [],
  gaps: [],
  noInstructionBefore: false,
}

const job = {
  id: 'j-1',
  customerId: 'c-1',
  siteId: null,
  installationId: null,
  parentJobId: null,
  kind: 'project',
  status: 'active',
  designation: 'Zählerschrank Lindenweg',
  description: null,
  number: null,
  version: 1,
  deletedAt: null,
}

function document(over: Row = {}): Row {
  return {
    id: 'd-1',
    customerId: 'c-1',
    jobId: 'j-1',
    siteId: null,
    installationId: null,
    predecessorDocumentId: null,
    kind: 'quote',
    status: 'draft',
    number: null,
    documentDate: '2026-09-21',
    serviceFrom: null,
    serviceUntil: null,
    issuedAt: null,
    subject: 'Zählerschrank erneuern',
    introText: null,
    closingText: null,
    taxTreatment: 'standard',
    version: 1,
    deletedAt: null,
    ...over,
  }
}

/**
 * The totals an issued document froze, as the server sends them since #1035:
 * the text of their JSON, at one rate.
 */
function frozenAt(netCents: number, basisPoints = 1900): string {
  const taxCents = Math.round((netCents * basisPoints) / 10_000)
  const grossCents = netCents + taxCents

  return JSON.stringify({
    netCents,
    taxCents,
    grossCents,
    byRate: [{ rate: 'standard', basisPoints, netCents, taxCents, grossCents }],
    taxNote: null,
  })
}

function line(id: string, position: number, over: Row = {}): Row {
  const quantityMilli = Number(over['quantityMilli'] ?? 1000)
  const unitPriceCents = Number(over['unitPriceCents'] ?? 120000)

  return {
    id,
    documentId: 'd-1',
    kind: 'item',
    position,
    designation: 'Zählerschrank setzen',
    description: null,
    quantityMilli,
    unit: 'piece',
    unitPriceCents,
    vatRate: 'standard',
    netCents: lineNetCents({ quantityMilli, unitPriceCents }),
    version: 1,
    deletedAt: null,
    ...over,
  }
}

function title(id: string, position: number, designation: string): Row {
  return line(id, position, { kind: 'title', designation, quantityMilli: 0, unitPriceCents: 0 })
}

/** A quote under two titles, the example the issue itself uses. */
const outlined = [
  title('l-1', 1, 'Zählerschrank'),
  line('l-2', 2),
  line('l-3', 3, {
    designation: 'Überspannungsschutz',
    quantityMilli: 2000,
    unitPriceCents: 15000,
  }),
  title('l-4', 4, 'Außenbeleuchtung'),
  line('l-5', 5, {
    designation: 'Wandleuchte montieren',
    quantityMilli: 4000,
    unitPriceCents: 4500,
  }),
]

async function mount(
  path: string,
  rows: {
    documents?: Row[]
    document_lines?: Row[]
    document_signatures?: Row[]
    document_sources?: Row[]
    customers?: Row[]
    stores?: Row[]
  } = {},
  roles: RoleKey[] = ['office'],
  over: Parameters<typeof aTenantChoice>[1] = {},
) {
  signedInWith(roles, over)
  server.put('customers', customer)
  server.put('jobs', job)

  for (const row of rows.customers ?? []) {
    server.put('customers', row)
  }

  for (const row of rows.documents ?? [document()]) {
    server.put('documents', row)
  }

  for (const row of rows.document_lines ?? []) {
    server.put('document_lines', row)
  }

  for (const row of rows.document_signatures ?? []) {
    server.put('document_signatures', row)
  }

  for (const row of rows.document_sources ?? []) {
    server.put('document_sources', row)
  }

  for (const row of rows.stores ?? []) {
    server.put('stores', row)
  }

  const client = await SyncClient.start({
    store: await openLocalStore(`documents${String((counter += 1))}`),
    transport: server,
    writer: server,
    deviceId: 'device',
    entities: [
      'customers',
      'jobs',
      'documents',
      'document_lines',
      'document_signatures',
      'document_sources',
      'stores',
      'sites',
      'installations',
    ],
    onSignedOut: () => {},
  })

  await client.synchronise()

  const root = createRootRoute()
  const tree = root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: '/belege/$documentId',
      component: DocumentScreen,
    }),
    createRoute({ getParentRoute: () => root, path: '/auftraege/$jobId', component: JobScreen }),
    createRoute({
      getParentRoute: () => root,
      path: '/textbausteine',
      component: TextSnippetScreen,
    }),
    createRoute({ getParentRoute: () => root, path: '/auftraege', component: () => null }),
    createRoute({ getParentRoute: () => root, path: '/kunden/$customerId', component: () => null }),
    createRoute({
      getParentRoute: () => root,
      path: '/einstellungen/steuern',
      component: () => null,
    }),
  ])
  const router = createRouter({
    routeTree: tree,
    history: createMemoryHistory({ initialEntries: [path] }),
  })

  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SyncProvider client={client}>
        <RouterProvider router={router} />
      </SyncProvider>
    </QueryClientProvider>,
  )

  return { client, router }
}

beforeEach(() => {
  clearMoneyRequests()
  server = new Server()
  calls = []
  answers = new Map()

  // The head of a quote or an invoice reads the payment term of the business.
  // None set, so the default applies, unless a test says otherwise.
  serverSays('GET', '/settings/parameters', () => ({ status: 200, body: [] }))

  // The job screen names the people of the business, for who is on it (#140).
  serverSays('GET', '/tasks/assignees', () => ({ status: 200, body: [] }))

  // No offer is marked as declined and none made a contract (#841, #294), unless a test says so.
  serverSays('GET', '/offer-declines', () => ({ status: 200, body: [] }))
  serverSays('GET', '/maintenance-contracts?quoteId=d-1', () => ({ status: 200, body: [] }))

  // Every document asks the server for its instructions. None proposed and
  // nothing chosen, unless a test says otherwise. `d-7` is the one the job
  // screen creates: without it that screen got `{}` for its instructions and
  // fell over on `choices.filter`, but only when the answer came in before
  // the test had finished, which under the load of a full run it did.
  for (const id of ['d-1', 'd-2', 'd-7', 'd-9']) {
    serverSays('GET', `/documents/${id}/instructions`, () => ({
      status: 200,
      body: noInstructions,
    }))
  }

  serverSays('GET', '/documents/text-snippets', () => ({
    status: 200,
    body: [
      { id: 's-1', purpose: 'intro', title: 'Anfrage', text: 'Vielen Dank für Ihre Anfrage.' },
      {
        id: 's-2',
        purpose: 'line',
        title: 'Zählerschrank setzen',
        text: 'Zählerschrank nach VDE-AR-N 4100 liefern und setzen.',
      },
    ],
  }))

  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body

    calls.push({ method, path, body })

    const answer = answers.get(`${method} ${path}`)?.(body) ?? {
      status: 200,
      // Nobody asked anything about the document (#326).
      body: path.startsWith('/inquiries') ? [] : {},
    }

    // Awaited, so that a test can hold an answer back.
    return Promise.resolve(answer).then(
      (given) =>
        new Response(JSON.stringify(given.body), {
          status: given.status,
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

/** A position from the cable with its copper (#462), the markup on the surcharge or not. */
async function cableWithCopper(markedUp: boolean) {
  const pick = (priceCents: number) => ({
    status: 200,
    body: {
      total: 1,
      rows: [
        {
          id: 'a-1042',
          number: '1042',
          designation: 'Mantelleitung NYM-J 3 × 1,5 mm²',
          description: null,
          unit: 'metre',
          groupOfGoods: 'Kabel und Leitungen',
          frequent: true,
          priceCents,
          priceBase: 100,
          supplierName: null,
          suppliers: 1,
        },
      ],
    },
  })
  // 65,88 € from 54,00 € and 22 %, and the copper of the day, 53,54 € or with 22 % 65,32 €.
  serverSays('GET', '/articles?offset=0&limit=8&sort=number&search=nym&on=2026-09-21', () =>
    pick(markedUp ? 13_120 : 11_942),
  )
  serverSays('GET', '/articles/a-1042/purchase?on=2026-09-21', () => ({
    status: 200,
    body: {
      purchase: { cents: 5400, priceBase: 100, supplierName: 'Elektro-Großhandel Hansa' },
      metal: {
        supplierName: 'Elektro-Großhandel Hansa',
        metals: [
          {
            metal: 'copper',
            baseEuros: 150,
            gramsPerThousand: 43_200,
            centsPerHundredKg: 138_940,
            priceFrom: '2026-09-20',
          },
        ],
        markupOnMetal: markedUp,
      },
    },
  }))
  await mount('/belege/d-1', { document_lines: [] })
  const person = userEvent.setup()

  const take = async () => {
    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))
    await person.type(screen.getByRole('combobox', { name: 'Position aus Artikel' }), 'nym')
    await person.click(await screen.findByRole('option', { name: /Mantelleitung/ }))

    return {
      metal: (await screen.findByLabelText('Metallzuschlag in Euro')) as HTMLInputElement,
      markup: screen.getByLabelText('Aufschlag') as HTMLInputElement,
      unitPrice: screen.getByLabelText('Einzelpreis in Euro') as HTMLInputElement,
    }
  }

  return take()
}

describe('a quote with titles', () => {
  it('is laid out under its titles, numbered and summed, with the totals of its date', async () => {
    await mount('/belege/d-1', { document_lines: outlined })

    const table = within(await screen.findByRole('table', { name: 'Positionen des Belegs' }))

    for (const number of ['1', '1.1', '1.2', '2', '2.1']) {
      expect(table.getByRole('cell', { name: number })).toBeDefined()
    }

    expect(table.getByText('Summe Titel 1: Zählerschrank')).toBeDefined()
    expect(table.getByText('Summe Titel 2: Außenbeleuchtung')).toBeDefined()
    expect(screen.getByText(/Umsatzsteuer 19 % auf 1\.680,00\s€/)).toBeDefined()
    expect(screen.getByText(/1\.999,20\s€/)).toBeDefined()
  })

  it('gets a title through the outbox, without an amount, at the end of the list', async () => {
    await mount('/belege/d-1', { document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Titel hinzufügen' }))
    await person.type(screen.getByLabelText('Titel'), 'Außenbeleuchtung')
    await person.click(screen.getByRole('button', { name: 'Titel hinzufügen' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })

    expect(valuesOf(server.operationsOn('document_lines')[0])).toMatchObject({
      documentId: 'd-1',
      kind: 'title',
      designation: 'Außenbeleuchtung',
      position: 2,
      quantityMilli: 0,
      unitPriceCents: 0,
    })
    // At the end of the list and without an amount. Until #181 this looked for
    // a cell "1", and found one only because the new title briefly vanished
    // between sending and the pull that brought it back: a position before the
    // first title keeps its plain number, and the title is numbered 1 as well.
    const last = (await screen.findAllByRole('row')).at(-1)

    expect(last?.textContent).toMatch(/^1Außenbeleuchtung/)
    expect(last?.textContent).not.toMatch(/€/)
  })

  it('reads a quantity and a price the way they are typed here', async () => {
    await mount('/belege/d-1', { document_lines: [] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))
    await person.type(screen.getByLabelText('Bezeichnung'), 'Fehlersuche')
    await person.clear(screen.getByLabelText('Menge'))
    await person.type(screen.getByLabelText('Menge'), '2,5')
    await person.selectOptions(screen.getByLabelText('Einheit'), 'hour')
    await person.type(screen.getByLabelText('Einzelpreis in Euro'), '1.234,56')
    await person.click(screen.getByRole('button', { name: 'Position hinzufügen' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })

    expect(valuesOf(server.operationsOn('document_lines')[0])).toMatchObject({
      kind: 'item',
      quantityMilli: 2500,
      unit: 'hour',
      unitPriceCents: 123456,
    })
    expect(await screen.findAllByText(/3\.086,40\s€/)).not.toHaveLength(0)
  })

  it('takes a price for a hundred, and counts it as a hundred (#456)', async () => {
    await mount('/belege/d-1', { document_lines: [] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))
    await person.type(screen.getByLabelText('Bezeichnung'), 'Kabelbinder 200 × 4,8 mm')
    await person.clear(screen.getByLabelText('Menge'))
    await person.type(screen.getByLabelText('Menge'), '300')
    await person.type(screen.getByLabelText('Einzelpreis in Euro'), '3,50')
    await person.selectOptions(screen.getByLabelText('Preis je'), '100')
    await person.click(screen.getByRole('button', { name: 'Position hinzufügen' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })

    expect(valuesOf(server.operationsOn('document_lines')[0])).toMatchObject({
      quantityMilli: 300_000,
      unit: 'piece',
      unitPriceCents: 350,
      priceBase: 100,
    })

    // 300 at 3,50 per 100 are 10,50, and the table says what the price is for.
    const table = within(await screen.findByRole('table', { name: 'Positionen des Belegs' }))
    const row = table.getByText('Kabelbinder 200 × 4,8 mm').closest('tr')

    expect(row?.textContent).toContain('3,50je 100 Stk.')
    expect(row?.textContent).toContain('10,50')
  })

  it('offers no price unit for a lump sum, which is for one of it (#456)', async () => {
    await mount('/belege/d-1', { document_lines: [] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))

    expect(screen.getByLabelText('Preis je')).toBeDefined()

    await person.selectOptions(screen.getByLabelText('Einheit'), 'flat_rate')

    expect(screen.queryByLabelText('Preis je')).toBeNull()

    await person.type(screen.getByLabelText('Bezeichnung'), 'Anfahrt')
    await person.type(screen.getByLabelText('Einzelpreis in Euro'), '45')
    await person.click(screen.getByRole('button', { name: 'Position hinzufügen' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })

    expect(valuesOf(server.operationsOn('document_lines')[0])).toMatchObject({
      unit: 'flat_rate',
      priceBase: 1,
    })
  })

  it('takes a position from an article, with the selling price of the document date', async () => {
    // #296: the choice asks the catalogue for the price of the document's
    // date, 21.09.2026, and the line keeps which article it came from.
    serverSays('GET', '/articles?offset=0&limit=8&sort=number&search=nym&on=2026-09-21', () => ({
      status: 200,
      body: {
        total: 1,
        rows: [
          {
            id: 'a-1042',
            number: '1042',
            designation: 'Mantelleitung NYM-J 3 × 1,5 mm²',
            description: 'Grau, im Ring zu 100 m.',
            unit: 'metre',
            groupOfGoods: 'Kabel und Leitungen',
            frequent: true,
            priceCents: 92,
            priceBase: 1,
            supplierName: null,
            suppliers: 0,
          },
        ],
      },
    }))
    await mount('/belege/d-1', { document_lines: [] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))
    await person.type(screen.getByRole('combobox', { name: 'Position aus Artikel' }), 'nym')

    const option = await screen.findByRole('option', { name: /Mantelleitung NYM-J 3 × 1,5 mm²/ })

    expect(option.textContent).toMatch(/0,92\s€ je m$/)

    await person.click(option)

    expect((screen.getByLabelText('Bezeichnung') as HTMLInputElement).value).toBe(
      'Mantelleitung NYM-J 3 × 1,5 mm²',
    )
    expect((screen.getByLabelText('Einzelpreis in Euro') as HTMLInputElement).value).toBe('0,92')

    await person.click(screen.getByRole('button', { name: 'Position hinzufügen' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })

    expect(valuesOf(server.operationsOn('document_lines')[0])).toMatchObject({
      articleId: 'a-1042',
      description: 'Grau, im Ring zu 100 m.',
      unit: 'metre',
      unitPriceCents: 92,
    })
  })

  it('takes a price per 100 from an article with the units it is for (#456)', async () => {
    serverSays('GET', '/articles?offset=0&limit=8&sort=number&search=kabelb&on=2026-09-21', () => ({
      status: 200,
      body: {
        total: 1,
        rows: [
          {
            id: 'a-5010',
            number: '5010',
            designation: 'Kabelbinder 200 × 4,8 mm, schwarz',
            description: null,
            unit: 'piece',
            groupOfGoods: 'Installationsmaterial',
            frequent: false,
            priceCents: 350,
            priceBase: 100,
            supplierName: null,
            suppliers: 0,
          },
        ],
      },
    }))
    await mount('/belege/d-1', { document_lines: [] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))
    await person.type(screen.getByRole('combobox', { name: 'Position aus Artikel' }), 'kabelb')

    const option = await screen.findByRole('option', { name: /Kabelbinder 200 × 4,8 mm/ })

    expect(option.textContent).toMatch(/3,50\s€ je 100 Stk\.$/)

    await person.click(option)

    expect((screen.getByLabelText('Einzelpreis in Euro') as HTMLInputElement).value).toBe('3,50')
    expect((screen.getByLabelText('Preis je') as HTMLSelectElement).value).toBe('100')

    await person.clear(screen.getByLabelText('Menge'))
    await person.type(screen.getByLabelText('Menge'), '300')
    await person.click(screen.getByRole('button', { name: 'Position hinzufügen' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })

    expect(valuesOf(server.operationsOn('document_lines')[0])).toMatchObject({
      articleId: 'a-5010',
      quantityMilli: 300_000,
      unitPriceCents: 350,
      priceBase: 100,
    })
  })

  it('shows the purchase price and the markup beside the unit price, and sends the unit price alone (#463)', async () => {
    serverSays('GET', '/articles?offset=0&limit=8&sort=number&search=nym&on=2026-09-21', () => ({
      status: 200,
      body: {
        total: 1,
        rows: [
          {
            id: 'a-1042',
            number: '1042',
            designation: 'Mantelleitung NYM-J 3 × 1,5 mm²',
            description: null,
            unit: 'metre',
            groupOfGoods: 'Kabel und Leitungen',
            frequent: true,
            priceCents: 6588,
            priceBase: 100,
            supplierName: null,
            suppliers: 1,
          },
        ],
      },
    }))
    serverSays('GET', '/articles/a-1042/purchase?on=2026-09-21', () => ({
      status: 200,
      body: { purchase: { cents: 5400, priceBase: 100, supplierName: 'Elektro-Großhandel Hansa' } },
    }))
    await mount('/belege/d-1', { document_lines: [] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))
    await person.type(screen.getByRole('combobox', { name: 'Position aus Artikel' }), 'nym')
    await person.click(await screen.findByRole('option', { name: /Mantelleitung/ }))

    const bought = (await screen.findByLabelText('Einkaufspreis in Euro')) as HTMLInputElement
    const markup = screen.getByLabelText('Aufschlag') as HTMLInputElement
    const unitPrice = screen.getByLabelText('Einzelpreis in Euro') as HTMLInputElement

    expect([bought.value, bought.readOnly, markup.value, unitPrice.value]).toEqual([
      '54,00',
      true,
      '22',
      '65,88',
    ])

    // The markup makes the unit price, and a unit price the markup.
    await person.clear(markup)
    await person.type(markup, '30')
    expect(unitPrice.value).toBe('70,20')

    await person.clear(unitPrice)
    await person.type(unitPrice, '64,80')
    expect(markup.value).toBe('20')

    await person.click(screen.getByRole('button', { name: 'Position hinzufügen' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })

    const sent = valuesOf(server.operationsOn('document_lines')[0])

    expect(sent).toMatchObject({ articleId: 'a-1042', unitPriceCents: 6480, priceBase: 100 })
    // Neither the purchase price nor the markup travels with the line.
    expect(Object.keys(sent ?? {}).filter((key) => /purchase|markup|basis/i.test(key))).toEqual([])
  })

  it('puts the metal surcharge into the unit price and shows its part, without the markup (#462)', async () => {
    const person = userEvent.setup()
    const without = await cableWithCopper(false)

    expect([without.metal.value, without.metal.readOnly, without.markup.value]).toEqual([
      '53,54',
      true,
      '22',
    ])
    expect(without.unitPrice.value).toBe('119,42')
    expect(
      screen.getByText(
        'Kupfer zu 1.389,40 € je 100 kg ab dem 20.09.2026, Basis 150 €, 43,2 kg je 1.000 m. Ohne Aufschlag.',
      ),
    ).toBeTruthy()

    // The markup comes on the purchase price alone; the surcharge stays.
    await person.clear(without.markup)
    await person.type(without.markup, '30')
    expect([without.metal.value, without.unitPrice.value]).toEqual(['53,54', '123,74'])

    await person.clear(without.unitPrice)
    await person.type(without.unitPrice, '120,00')
    expect(without.markup.value).toBe('23,07')
  })

  it('marks the metal surcharge up with the unit price where the word says so (#462)', async () => {
    const person = userEvent.setup()
    const marked = await cableWithCopper(true)

    expect([marked.metal.value, marked.markup.value, marked.unitPrice.value]).toEqual([
      '65,32',
      '22',
      '131,20',
    ])

    await person.clear(marked.markup)
    await person.type(marked.markup, '30')
    expect([marked.metal.value, marked.unitPrice.value]).toEqual(['69,60', '139,80'])
  })

  it('asks a technician for no purchase price (#463)', async () => {
    serverSays('GET', '/articles?offset=0&limit=8&sort=number&search=nym&on=2026-09-21', () => ({
      status: 200,
      body: {
        total: 1,
        rows: [
          {
            id: 'a-1042',
            number: '1042',
            designation: 'Mantelleitung NYM-J 3 × 1,5 mm²',
            description: null,
            unit: 'metre',
            groupOfGoods: 'Kabel und Leitungen',
            frequent: true,
            priceCents: 6588,
            priceBase: 100,
            supplierName: null,
            suppliers: 1,
          },
        ],
      },
    }))
    await mount('/belege/d-1', { document_lines: [] }, ['technician'])
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))
    await person.type(screen.getByRole('combobox', { name: 'Position aus Artikel' }), 'nym')
    await person.click(await screen.findByRole('option', { name: /Mantelleitung/ }))

    expect(screen.queryByLabelText('Einkaufspreis in Euro')).toBeNull()
    expect(calls.some((call) => call.path.includes('/purchase'))).toBe(false)
  })

  it('offers the zero rate for photovoltaics, and names its conditions when it is chosen', async () => {
    // #127, section 12 (3) UStG. Whether a line meets the conditions is the
    // business's to judge, so the form says what they are.
    await mount('/belege/d-1', { document_lines: [] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))
    await person.type(screen.getByLabelText('Bezeichnung'), 'Solarmodule 9,8 kWp')
    await person.type(screen.getByLabelText('Einzelpreis in Euro'), '12.400')

    expect(screen.queryByText(/§ 12 Abs\. 3 UStG/)).toBeNull()

    await person.selectOptions(screen.getByLabelText('Steuersatz'), 'zero')

    expect(screen.getByText(/30 kWp laut Marktstammdatenregister/)).toBeDefined()

    await person.click(screen.getByRole('button', { name: 'Position hinzufügen' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })

    expect(valuesOf(server.operationsOn('document_lines')[0])).toMatchObject({
      unitPriceCents: 1_240_000,
      vatRate: 'zero',
    })
  })

  it('refuses a price it cannot read, and says what it expects', async () => {
    await mount('/belege/d-1', { document_lines: [] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))
    await person.type(screen.getByLabelText('Bezeichnung'), 'Fehlersuche')
    await person.type(screen.getByLabelText('Einzelpreis in Euro'), 'zwölf Euro')
    await person.click(screen.getByRole('button', { name: 'Position hinzufügen' }))

    expect(screen.getByText(/höchstens zwei Nachkommastellen/)).toBeDefined()
    expect(server.operationsOn('document_lines')).toHaveLength(0)
  })

  it('takes a position from a text snippet', async () => {
    await mount('/belege/d-1', { document_lines: [] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))
    await person.selectOptions(await screen.findByLabelText('Position aus Textbaustein'), 's-2')

    expect((screen.getByLabelText('Bezeichnung') as HTMLInputElement).value).toBe(
      'Zählerschrank setzen',
    )
    expect((screen.getByLabelText('Beschreibung') as HTMLTextAreaElement).value).toContain(
      'VDE-AR-N 4100',
    )
  })

  it('moves a line by numbering the whole list afresh, gaps included', async () => {
    await mount('/belege/d-1', {
      document_lines: [
        line('l-1', 1, { designation: 'Erste' }),
        line('l-2', 2, { designation: 'Zweite' }),
        line('l-3', 5, { designation: 'Dritte' }),
      ],
    })

    await userEvent.setup().click(await screen.findByRole('button', { name: '3 nach oben' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(2)
    })

    const moved = new Map(
      server
        .operationsOn('document_lines')
        .map((operation) => [operation.recordId, valuesOf(operation)['position']]),
    )

    expect(moved).toEqual(
      new Map([
        ['l-3', 2],
        ['l-2', 3],
      ]),
    )
  })

  it('moves a title with its positions, over the whole section below it (#152)', async () => {
    await mount('/belege/d-1', { document_lines: outlined })

    // The first title cannot go up and the last one cannot go down: there is
    // no section on that side to jump over.
    expect(await screen.findByRole('button', { name: '1 nach oben' })).toHaveProperty(
      'disabled',
      true,
    )
    expect(screen.getByRole('button', { name: '2 nach unten' })).toHaveProperty('disabled', true)

    await userEvent.setup().click(screen.getByRole('button', { name: '1 nach unten' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(5)
    })

    const moved = new Map(
      server
        .operationsOn('document_lines')
        .map((operation) => [operation.recordId, valuesOf(operation)['position']]),
    )

    expect(moved).toEqual(
      new Map([
        ['l-4', 1],
        ['l-5', 2],
        ['l-1', 3],
        ['l-2', 4],
        ['l-3', 5],
      ]),
    )
  })

  it('takes the text above the lines from a snippet and sends it with the head', async () => {
    await mount('/belege/d-1')
    const person = userEvent.setup()

    await person.selectOptions(await screen.findByLabelText('Textbaustein für oben'), 's-1')

    expect((screen.getByLabelText('Text über den Positionen') as HTMLTextAreaElement).value).toBe(
      'Vielen Dank für Ihre Anfrage.',
    )

    await person.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(valuesOf(server.operationsOn('documents')[0])).toMatchObject({
        introText: 'Vielen Dank für Ihre Anfrage.',
      })
    })
  })
})

describe('deleting a draft (#786)', () => {
  it('is for whoever made it, after asking, and leads back to the job', async () => {
    const { router } = await mount('/belege/d-1', { documents: [document({ createdBy: 'u-1' })] }, [
      'technician',
    ])
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Entwurf löschen' }))

    const asking = await screen.findByRole('alertdialog', { name: 'Entwurf löschen?' })

    expect(
      within(asking).getByText(
        'Der Entwurf „Angebot vom 21.09.2026 für Familie Berg“ verschwindet aus den Listen, am Auftrag und auf den Geräten. Eine Nummer hatte er noch nicht. Das Änderungsprotokoll hält fest, wer den Entwurf wann gelöscht hat.',
      ),
    ).toBeTruthy()
    await person.click(within(asking).getByRole('button', { name: 'Entwurf löschen' }))

    await waitFor(() => {
      expect(server.operationsOn('documents').map((operation) => operation.kind)).toEqual([
        'delete',
      ])
    })
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/auftraege/j-1')
    })
  })

  it("is not offered for somebody else's draft without the right, nor for a fixed document", async () => {
    await mount('/belege/d-1', { documents: [document({ createdBy: 'u-9' })] }, ['technician'])

    await screen.findByRole('region', { name: 'Angebot, Entwurf' })
    expect(screen.queryByRole('button', { name: 'Entwurf löschen' })).toBeNull()
  })

  it("is offered to the office for somebody else's draft", async () => {
    await mount('/belege/d-1', { documents: [document({ createdBy: 'u-9' })] })

    expect(await screen.findByRole('button', { name: 'Entwurf löschen' })).toBeTruthy()
  })
})

describe('issuing', () => {
  it('is offered to the office and not to a technician', async () => {
    await mount('/belege/d-1', { document_lines: [line('l-1', 1)] }, ['technician'])

    await screen.findByRole('heading', { level: 1, name: 'Angebot' })

    expect(screen.queryByRole('button', { name: 'Festschreiben' })).toBeNull()
  })

  it('lists the mandatory details that are missing, each with its paragraph', async () => {
    serverSays('POST', '/documents/d-9/issue', () => ({
      status: 422,
      body: {
        message: 'Der Beleg kann noch nicht festgeschrieben werden, es fehlen Pflichtangaben.',
        missing: [
          {
            detail: 'issuer_address',
            message: 'Die Anschrift des Betriebs fehlt (§ 14 Abs. 4 Nr. 1 UStG).',
          },
          {
            detail: 'service_date',
            message: 'Der Leistungszeitraum fehlt (§ 14 Abs. 4 Nr. 6 UStG).',
          },
        ],
      },
    }))

    await mount('/belege/d-9', {
      documents: [document({ id: 'd-9', kind: 'final_invoice' })],
      document_lines: [line('l-1', 1, { documentId: 'd-9' })],
    })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Festschreiben' }))
    await person.click(screen.getByRole('button', { name: 'Jetzt festschreiben' }))

    expect(
      await screen.findByText('Die Anschrift des Betriebs fehlt (§ 14 Abs. 4 Nr. 1 UStG).'),
    ).toBeDefined()
    expect(screen.getByText('Der Leistungszeitraum fehlt (§ 14 Abs. 4 Nr. 6 UStG).')).toBeDefined()
  })

  it('says that an invoice drafted on another day is issued with the day of its issue (#1039)', async () => {
    await mount('/belege/d-9', {
      documents: [document({ id: 'd-9', kind: 'final_invoice', documentDate: '2026-09-21' })],
      document_lines: [line('l-1', 1, { documentId: 'd-9' })],
    })

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Festschreiben' }))

    expect(
      screen.getByText(
        `Eine Rechnung trägt den Tag, an dem sie festgeschrieben wird (§ 14 Abs. 4 Satz 1 Nr. 3 UStG): Sie bekommt den ${date(today())} als Belegdatum, nicht den 21.09.2026 aus dem Entwurf.`,
      ),
    ).toBeDefined()
  })

  it('says nothing of the date for an invoice drafted today (#1039)', async () => {
    await mount('/belege/d-9', {
      documents: [document({ id: 'd-9', kind: 'final_invoice', documentDate: today() })],
      document_lines: [line('l-1', 1, { documentId: 'd-9' })],
    })

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Festschreiben' }))

    expect(screen.getByRole('button', { name: 'Jetzt festschreiben' })).toBeDefined()
    expect(screen.queryByText(/als Belegdatum/)).toBeNull()
  })

  it('keeps the date of a quote, and says nothing of it (#1039)', async () => {
    await mount('/belege/d-1', {
      documents: [document({ documentDate: '2026-09-21' })],
      document_lines: [line('l-1', 1)],
    })

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Festschreiben' }))

    expect(screen.getByRole('button', { name: 'Jetzt festschreiben' })).toBeDefined()
    expect(screen.queryByText(/als Belegdatum/)).toBeNull()
  })

  it('lists every instruction that lacks something, although they share their detail', async () => {
    const warnings = vi.spyOn(console, 'error').mockImplementation(() => {})

    serverSays('POST', '/documents/d-1/issue', () => ({
      status: 422,
      body: {
        message: 'Der Beleg kann noch nicht festgeschrieben werden, es fehlen Pflichtangaben.',
        missing: [
          {
            detail: 'instruction',
            message: 'Für die Belehrung „Widerrufsbelehrung“ fehlt die Telefonnummer.',
          },
          {
            detail: 'instruction',
            message: 'Für die Belehrung „Muster-Widerrufsformular“ fehlt die E-Mail-Adresse.',
          },
        ],
      },
    }))

    try {
      await mount('/belege/d-1', { document_lines: [line('l-1', 1)] })
      const person = userEvent.setup()

      await person.click(await screen.findByRole('button', { name: 'Festschreiben' }))
      await person.click(screen.getByRole('button', { name: 'Jetzt festschreiben' }))

      expect(
        await screen.findByText('Für die Belehrung „Widerrufsbelehrung“ fehlt die Telefonnummer.'),
      ).toBeDefined()
      expect(
        screen.getByText('Für die Belehrung „Muster-Widerrufsformular“ fehlt die E-Mail-Adresse.'),
      ).toBeDefined()
      expect(warnings.mock.calls.some((call) => String(call[0]).includes('same key'))).toBe(false)
    } finally {
      warnings.mockRestore()
    }
  })

  it('fixes the document on the server and shows it fixed', async () => {
    serverSays('POST', '/documents/d-1/issue', () => {
      const issued = { ...server.row('documents', 'd-1'), status: 'issued', number: 'AN-2026-0001' }

      server.put('documents', issued)

      return { status: 201, body: issued }
    })

    await mount('/belege/d-1', { document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Festschreiben' }))
    await person.click(screen.getByRole('button', { name: 'Jetzt festschreiben' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Angebot AN-2026-0001' }),
    ).toBeDefined()
    expect(screen.getByText(/liegt er beim Kunden/)).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Position hinzufügen' })).toBeNull()
  })
})

describe('an issued quote', () => {
  const issued = document({ status: 'issued', number: 'AN-2026-0001' })

  it('says why it can no longer be changed, and offers nothing that would', async () => {
    await mount('/belege/d-1', { documents: [issued], document_lines: outlined })

    expect(
      await screen.findByText(/Soll sich etwas ändern, entsteht dafür ein neuer Beleg/),
    ).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Bearbeiten' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Position hinzufügen' })).toBeNull()
    expect(screen.queryByRole('button', { name: '1.1 entfernen' })).toBeNull()
  })

  it('becomes an order confirmation that knows where it came from', async () => {
    serverSays('POST', '/documents/d-1/successors', (body) => {
      const made = document({
        id: 'd-2',
        kind: (body as { kind: string }).kind,
        predecessorDocumentId: 'd-1',
      })

      server.put('documents', made)

      return { status: 201, body: made }
    })

    await mount('/belege/d-1', { documents: [issued], document_lines: outlined })

    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Auftragsbestätigung erstellen' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Auftragsbestätigung' }),
    ).toBeDefined()
    expect(calls.find((call) => call.path === '/documents/d-1/successors')?.body).toEqual({
      kind: 'order_confirmation',
    })

    const chain = within(screen.getByRole('region', { name: 'Belegkette' }))

    expect(chain.getByRole('link', { name: 'Angebot AN-2026-0001' })).toBeDefined()
  })
})

describe('an offer the customer turned down (#841)', () => {
  const issued = document({ status: 'issued', number: 'AN-2026-0441' })
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })

  it('is marked as declined on the day, with a reason the office may leave out', async () => {
    serverSays('PUT', '/offer-declines/d-1', (body) => ({
      status: 200,
      body: { id: 'od-1', documentId: 'd-1', ...(body as object) },
    }))
    await mount('/belege/d-1', { documents: [issued], document_lines: outlined })

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Als abgelehnt markieren' }))

    const dialog = await screen.findByRole('dialog', { name: 'Angebot als abgelehnt markieren' })

    expect((within(dialog).getByLabelText(/Abgelehnt am/) as HTMLInputElement).value).toBe(today)
    await person.type(within(dialog).getByLabelText('Grund'), 'Ein anderer Betrieb war günstiger.')
    await person.click(within(dialog).getByRole('button', { name: 'Als abgelehnt markieren' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')).toEqual({
        method: 'PUT',
        path: '/offer-declines/d-1',
        body: { declinedOn: today, reason: 'Ein anderer Betrieb war günstiger.' },
      })
    })
  })

  it('offers no successor while it is declined, and takes the mark back', async () => {
    serverSays('GET', '/offer-declines', () => ({
      status: 200,
      body: [{ id: 'od-1', documentId: 'd-1', declinedOn: '2026-11-04', reason: 'Zu teuer.' }],
    }))
    serverSays('DELETE', '/offer-declines/d-1', () => ({
      status: 200,
      body: { documentId: 'd-1' },
    }))
    await mount('/belege/d-1', { documents: [issued], document_lines: outlined })

    expect(await screen.findByText('Abgelehnt am 04.11.2026')).toBeDefined()
    expect(screen.getByText('Abgelehnt')).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Auftragsbestätigung erstellen' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Wartungsvertrag anlegen' })).toBeNull()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Ablehnung zurücknehmen' }))

    await waitFor(() => {
      expect(
        calls.some((call) => call.method === 'DELETE' && call.path === '/offer-declines/d-1'),
      ).toBe(true)
    })
  })

  it('is not offered to whoever does not issue documents', async () => {
    await mount('/belege/d-1', { documents: [issued], document_lines: outlined }, ['technician'])

    expect(await screen.findByText(/Soll sich etwas ändern/)).toBeDefined()
    // Long enough for the declines and the contracts to answer, which the card waits for.
    await expect(
      screen.findByRole('button', { name: 'Als abgelehnt markieren' }, { timeout: 600 }),
    ).rejects.toThrow()
  })
})

/**
 * The office's side of #73. The report arrives signed from site, and what is
 * left to do with it here is to read it and to issue it.
 */
describe('a report signed on site', () => {
  const report = document({
    kind: 'time_and_material_report',
    status: 'signed',
    subject: 'Sicherungen fliegen raus',
    introText: 'Zwei Leitungsschutzschalter getauscht.',
  })
  const hours = line('l-1', 1, {
    designation: 'Arbeitszeit',
    quantityMilli: 2500,
    unit: 'hour',
    unitPriceCents: 0,
  })
  const signature = {
    id: 's-1',
    documentId: 'd-1',
    signerName: 'Erika Berg',
    signedAt: '2026-09-21T12:32:00.000Z',
    deviceInfo: 'Tablet im Transporter',
    path: 'M100,300L240,120',
    contentFingerprint: 'fnv1a32:00000000:0',
    version: 1,
    deletedAt: null,
  }
  const signed = { documents: [report], document_lines: [hours], document_signatures: [signature] }

  it('shows the signature it carries and no prices, like its printed page', async () => {
    await mount('/belege/d-1', signed)

    expect(await screen.findByRole('img', { name: 'Unterschrift von Erika Berg' })).toBeDefined()
    expect(
      within(screen.getByRole('region', { name: 'Unterschrift' })).getByText(
        'Tablet im Transporter',
      ),
    ).toBeDefined()
    expect(screen.getByText(/unterschrieben und wird nicht mehr geändert/)).toBeDefined()

    const table = within(screen.getByRole('table', { name: 'Positionen des Belegs' }))

    expect(table.getByText(/2,5\s*Std\./)).toBeDefined()
    expect(table.queryByRole('columnheader', { name: 'Einzelpreis' })).toBeNull()
    expect(screen.queryByText('Gesamtbetrag')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Position hinzufügen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Bearbeiten' })).toBeNull()
    // Signed without the declaration for the zero rate, it says nothing of it.
    expect(screen.queryByText('Nullsteuersatz')).toBeNull()
  })

  /**
   * Whether the customer gave the declaration for the zero rate with the
   * signature (#1046, the review): the office needs it for the invoice.
   */
  it('says that the customer gave the declaration for the zero rate with the signature', async () => {
    await mount('/belege/d-1', {
      ...signed,
      document_signatures: [{ ...signature, zeroRateDeclaration: 'Mit seiner Unterschrift …' }],
    })

    const card = within(await screen.findByRole('region', { name: 'Unterschrift' }))

    expect(card.getByText('Nullsteuersatz')).toBeDefined()
    expect(card.getByText('Erklärung abgegeben')).toBeDefined()
  })

  it('is issued by the office, the one step left for it', async () => {
    serverSays('POST', '/documents/d-1/issue', () => {
      const issued = { ...server.row('documents', 'd-1'), status: 'issued', number: 'RB-2026-0001' }

      server.put('documents', issued)

      return { status: 201, body: issued }
    })

    await mount('/belege/d-1', signed)
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Festschreiben' }))
    await person.click(screen.getByRole('button', { name: 'Jetzt festschreiben' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Regiebericht RB-2026-0001' }),
    ).toBeDefined()
    expect(screen.getByRole('img', { name: 'Unterschrift von Erika Berg' })).toBeDefined()
  })

  it('goes on to its invoice through issuing, as "Rechnung erstellen" in its head offers', async () => {
    // The board puts "Rechnung erstellen" beside "Festschreiben". A successor
    // is made out of an issued document only, so the report is issued first.
    serverSays('POST', '/documents/d-1/issue', () => {
      const issued = { ...server.row('documents', 'd-1'), status: 'issued', number: 'RB-2026-0001' }

      server.put('documents', issued)

      return { status: 201, body: issued }
    })
    serverSays('POST', '/documents/d-1/successors', () => {
      const made = document({ id: 'd-2', kind: 'final_invoice', predecessorDocumentId: 'd-1' })

      server.put('documents', made)

      return { status: 201, body: made }
    })

    await mount('/belege/d-1', signed)
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Rechnung erstellen' }))

    const issuing = within(screen.getByRole('region', { name: 'Festschreiben' }))

    await person.click(
      issuing.getByRole('button', { name: 'Festschreiben und Rechnung erstellen' }),
    )

    expect(await screen.findByRole('heading', { level: 1, name: 'Rechnung' })).toBeDefined()
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
      '/documents/d-1/issue',
      '/documents/d-1/successors',
    ])
    expect(calls.find((call) => call.path === '/documents/d-1/successors')?.body).toEqual({
      kind: 'final_invoice',
    })
  })
})

/**
 * The office's side of #74: the invoices the chain now leads to, what a
 * cumulative invoice takes off, and the time of the work an invoice has to
 * state.
 */
describe('invoices in the chain', () => {
  it('are offered on an issued order confirmation, the progress and the final one', async () => {
    serverSays('POST', '/documents/d-1/successors', (body) => {
      const made = document({
        id: 'd-2',
        kind: (body as { kind: string }).kind,
        predecessorDocumentId: 'd-1',
      })

      server.put('documents', made)

      return { status: 201, body: made }
    })

    await mount('/belege/d-1', {
      documents: [
        document({ kind: 'order_confirmation', status: 'issued', number: 'AB-2026-0001' }),
      ],
      document_lines: [line('l-1', 1)],
    })

    expect(await screen.findByRole('button', { name: 'Abschlagsrechnung erstellen' })).toBeDefined()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Rechnung erstellen' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Rechnung' })).toBeDefined()
    expect(calls.find((call) => call.path === '/documents/d-1/successors')?.body).toEqual({
      kind: 'final_invoice',
    })
  })

  /**
   * The chain does not branch (#129): a final invoice made out of the order
   * confirmation next to its progress invoice would deduct nothing of it.
   * Once one successor counts, the page leads to it instead.
   */
  it('are not offered a second time next to one that counts, only at the last link', async () => {
    const confirmation = document({
      kind: 'order_confirmation',
      status: 'issued',
      number: 'AB-2026-0001',
    })
    const progress = document({
      id: 'd-2',
      kind: 'progress_invoice',
      status: 'issued',
      number: 'RE-2026-0004',
      predecessorDocumentId: 'd-1',
    })

    await mount('/belege/d-1', {
      documents: [confirmation, progress],
      document_lines: [line('l-1', 1)],
    })

    const onwards = await screen.findByRole('link', {
      name: 'Weiter bei Abschlagsrechnung RE-2026-0004',
    })

    expect(onwards.getAttribute('href')).toBe('/belege/d-2')
    expect(screen.queryByRole('button', { name: 'Rechnung erstellen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Abschlagsrechnung erstellen' })).toBeNull()
  })

  it('are offered again once the successor is cancelled, to replace it', async () => {
    await mount('/belege/d-1', {
      documents: [
        document({ kind: 'order_confirmation', status: 'issued', number: 'AB-2026-0001' }),
        document({
          id: 'd-2',
          kind: 'progress_invoice',
          status: 'cancelled',
          number: 'RE-2026-0004',
          predecessorDocumentId: 'd-1',
        }),
        // The cancellation names the invoice and is no link after the confirmation.
        document({
          id: 'd-3',
          kind: 'cancellation_invoice',
          status: 'issued',
          number: 'RE-2026-0005',
          predecessorDocumentId: 'd-2',
        }),
      ],
      document_lines: [line('l-1', 1)],
    })

    expect(await screen.findByRole('button', { name: 'Abschlagsrechnung erstellen' })).toBeDefined()
    expect(screen.queryByRole('link', { name: /^Weiter bei/ })).toBeNull()
  })

  it('offer only the final invoice on an issued report, which records work that is done', async () => {
    await mount('/belege/d-1', {
      documents: [
        document({ kind: 'time_and_material_report', status: 'issued', number: 'RB-2026-0001' }),
      ],
      document_lines: [line('l-1', 1, { unitPriceCents: 0 })],
    })

    expect(await screen.findByRole('button', { name: 'Rechnung erstellen' })).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Abschlagsrechnung erstellen' })).toBeNull()
  })

  it('show what a final invoice takes off and what it asks for, as the paper does', async () => {
    serverSays('GET', '/documents/d-1/deductions', () => ({
      status: 200,
      body: [
        {
          number: 'RE-2026-0001',
          documentDate: '2026-09-01',
          taxTreatment: 'standard',
          billed: {
            netCents: 48_000,
            taxCents: 9_120,
            grossCents: 57_120,
            byRate: [
              {
                rate: 'standard',
                basisPoints: 1900,
                netCents: 48_000,
                taxCents: 9_120,
                grossCents: 57_120,
              },
            ],
          },
        },
      ],
    }))

    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice', predecessorDocumentId: 'd-0' })],
      document_lines: [line('l-1', 1, { quantityMilli: 1000, unitPriceCents: 120_000 })],
    })

    expect(await screen.findByText('Gesamtleistung')).toBeDefined()
    // Taking off a progress invoice is what makes it a Schlussrechnung (#132).
    expect(screen.getByRole('heading', { level: 1, name: 'Schlussrechnung' })).toBeDefined()
    expect(
      screen.getByText(/abzüglich Abschlagsrechnung RE-2026-0001 vom 01\.09\.2026/),
    ).toBeDefined()
    expect(screen.getByText(/netto 480,00\s€, Umsatzsteuer 91,20\s€/)).toBeDefined()
    expect(screen.getByText('Rechnungsbetrag netto').nextElementSibling?.textContent).toMatch(
      /720,00\s€/,
    )
    expect(screen.getByText('Rechnungsbetrag').nextElementSibling?.textContent).toMatch(/856,80\s€/)
  })

  it('saves only what the form of a line changed, and keeps the price another device set meanwhile (opengewerk#1057)', async () => {
    const { client } = await mount('/belege/d-1', {
      documents: [document()],
      document_lines: [line('l-1', 1)],
    })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: '1 bearbeiten' }))
    server.put('document_lines', { ...line('l-1', 1, { unitPriceCents: 99000 }), version: 2 })
    await client.synchronise()
    const form = screen.getByLabelText('Beschreibung').closest('form') as HTMLFormElement

    await person.type(within(form).getByLabelText('Beschreibung'), 'mit Überspannungsschutz')
    await person.click(within(form).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })
    expect(valuesOf(server.operationsOn('document_lines')[0])).toEqual({
      description: 'mit Überspannungsschutz',
    })
    expect(server.row('document_lines', 'l-1')).toMatchObject({ unitPriceCents: 99000 })
  })

  it('sends the base of the price along with a unit the form changed, whatever another device set meanwhile (CodeRabbit on #1108)', async () => {
    const { client } = await mount('/belege/d-1', {
      documents: [document()],
      document_lines: [line('l-1', 1, { priceBase: 1 })],
    })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: '1 bearbeiten' }))
    server.put('document_lines', { ...line('l-1', 1, { priceBase: 100 }), version: 2 })
    await client.synchronise()
    const form = screen.getByLabelText('Beschreibung').closest('form') as HTMLFormElement

    await person.selectOptions(within(form).getByLabelText('Einheit'), 'flat_rate')
    await person.click(within(form).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })
    expect(valuesOf(server.operationsOn('document_lines')[0])).toMatchObject({
      unit: 'flat_rate',
      priceBase: 1,
    })
  })

  it('take the time of the work in the head, and keep it there', async () => {
    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice' })],
      document_lines: [line('l-1', 1)],
    })
    const person = userEvent.setup()

    await person.type(await screen.findByLabelText('Leistung von'), '2026-09-01')
    await person.type(screen.getByLabelText('Leistung bis'), '2026-09-15')
    await person.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(server.operationsOn('documents')).toHaveLength(1)
    })

    expect(valuesOf(server.operationsOn('documents')[0])).toMatchObject({
      serviceFrom: '2026-09-01',
      serviceUntil: '2026-09-15',
    })
    // Saved, the form shows what is stored, and there is nothing left to save.
    await waitFor(() => {
      expect(isLocked(screen.getByRole('button', { name: 'Speichern' }))).toBe(true)
    })
    expect((screen.getByLabelText('Leistung von') as HTMLInputElement).value).toBe('2026-09-01')
  })

  it('show the time of the work on an issued invoice, and the day it is due', async () => {
    await mount('/belege/d-1', {
      documents: [
        document({
          kind: 'final_invoice',
          status: 'issued',
          number: 'RE-2026-0001',
          serviceFrom: '2026-09-01',
          serviceUntil: '2026-09-15',
          issuedTotals: frozenAt(120_000),
          // Frozen with it since #329, as the sync carries it.
          issuedPaymentTerm: JSON.stringify({ days: 14, dueOn: '2026-10-05', cashDiscounts: [] }),
        }),
      ],
      document_lines: [line('l-1', 1)],
    })

    const head = within(await screen.findByRole('region', { name: 'Kopf und Texte' }))

    expect(head.getByText('01.09.2026 bis 15.09.2026')).toBeDefined()
    // 14 days after the 21st, the default term with no setting of its own.
    expect(await head.findByText('05.10.2026')).toBeDefined()
  })

  it('refuse a time of the work that ends before it begins, before anything is queued', async () => {
    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice' })],
      document_lines: [line('l-1', 1)],
    })
    const person = userEvent.setup()

    await person.type(await screen.findByLabelText('Leistung von'), '2026-09-15')
    await person.type(screen.getByLabelText('Leistung bis'), '2026-09-01')
    await person.click(screen.getByRole('button', { name: 'Speichern' }))

    // Left to the server, it held up everything queued behind it (#118).
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Der letzte Tag der Leistung liegt vor dem ersten.',
    )
    expect(server.operationsOn('documents')).toHaveLength(0)
  })

  it('leave the time of the work off a quote, which states none', async () => {
    await mount('/belege/d-1', { document_lines: [line('l-1', 1)] })

    await screen.findByRole('heading', { level: 1, name: 'Angebot' })

    expect(screen.queryByText('Leistungszeitraum')).toBeNull()
  })
})

/**
 * The payment term in the head of a document: the business's setting of the
 * document's date, or one for this document alone. Emptied, the field hands
 * the document back to the setting.
 */
describe('the payment term', () => {
  const thirtyFromSeptember = [
    {
      id: 'p-1',
      key: 'invoice.payment_term_days',
      validFrom: '2026-09-01',
      validUntil: null,
      value: 30,
      note: null,
    },
  ]

  it('points out a term over sixty days towards a business (#149)', async () => {
    await mount('/belege/d-1', {
      documents: [document({ paymentTermDays: 90 })],
      customers: [{ ...customer, kind: 'business', name: 'Bau Nord GmbH', isBusiness: true }],
    })

    expect(
      ((await screen.findByLabelText('Zahlungsziel in Tagen')) as HTMLInputElement).value,
    ).toBe('90')
    expect(screen.getByRole('note').textContent).toBe(
      'Mehr als 60 Tage gegenüber einem Unternehmen: so ein Zahlungsziel sollte ausdrücklich ' +
        'vereinbart sein, damit es trägt (§ 271a Abs. 1 BGB).',
    )
  })

  it('says nothing of it towards a consumer, whom the paragraph does not cover', async () => {
    await mount('/belege/d-1', { documents: [document({ paymentTermDays: 90 })] })

    expect(
      ((await screen.findByLabelText('Zahlungsziel in Tagen')) as HTMLInputElement).value,
    ).toBe('90')
    expect(screen.queryByText(/§ 271a/)).toBeNull()
  })

  it('names the term of its own on an issued quote, and the paragraph beside it', async () => {
    await mount('/belege/d-1', {
      documents: [document({ status: 'issued', number: 'AN-2026-0001', paymentTermDays: 90 })],
      customers: [{ ...customer, kind: 'business', name: 'Bau Nord GmbH', isBusiness: true }],
    })

    expect(await screen.findByText('90 Tage, nur für diesen Beleg')).toBeDefined()
    expect(screen.getByRole('note').textContent).toMatch(/§ 271a Abs\. 1 BGB/)
  })

  it('is the setting of the date of the quote, and says so', async () => {
    serverSays('GET', '/settings/parameters', () => ({ status: 200, body: thirtyFromSeptember }))
    await mount('/belege/d-1')

    expect(await screen.findByText(/aus den Einstellungen, 30 Tage\./)).toBeDefined()
    expect(screen.getByLabelText('Zahlungsziel in Tagen').getAttribute('placeholder')).toBe('30')
  })

  it('is set for this document alone through the outbox', async () => {
    await mount('/belege/d-1')
    const person = userEvent.setup()

    await person.type(await screen.findByLabelText('Zahlungsziel in Tagen'), '45')
    await person.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(server.operationsOn('documents')).toHaveLength(1)
    })

    expect(valuesOf(server.operationsOn('documents')[0])).toMatchObject({ paymentTermDays: 45 })
    expect((screen.getByLabelText('Zahlungsziel in Tagen') as HTMLInputElement).value).toBe('45')
  })

  it('goes back to the setting when the field is emptied', async () => {
    await mount('/belege/d-1', { documents: [document({ paymentTermDays: 45 })] })
    const person = userEvent.setup()
    const field = (await screen.findByLabelText('Zahlungsziel in Tagen')) as HTMLInputElement

    expect(field.value).toBe('45')

    await person.clear(field)
    await person.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(server.operationsOn('documents')).toHaveLength(1)
    })

    expect(valuesOf(server.operationsOn('documents')[0])).toMatchObject({ paymentTermDays: null })
    expect(await screen.findByText(/aus den Einstellungen, 14 Tage\./)).toBeDefined()
  })

  it('refuses a term no document may state, before anything is queued', async () => {
    await mount('/belege/d-1')
    const person = userEvent.setup()

    await person.type(await screen.findByLabelText('Zahlungsziel in Tagen'), '400')
    await person.click(screen.getByRole('button', { name: 'Speichern' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Das Zahlungsziel liegt zwischen 0 und 365 Tagen, 0 heißt sofort zahlbar.',
    )
    expect(server.operationsOn('documents')).toHaveLength(0)
  })

  it('is not asked on a report, which asks for nothing', async () => {
    await mount('/belege/d-1', {
      documents: [document({ kind: 'time_and_material_report', subject: null })],
    })

    await screen.findByRole('heading', { level: 1, name: 'Regiebericht' })

    expect(screen.queryByText('Zahlungsziel')).toBeNull()
  })
  it('takes the customer’s own over the setting, and says so (#329)', async () => {
    await mount('/belege/d-1', { customers: [{ ...customer, paymentTermDays: 30 }] })

    expect(
      (await screen.findByLabelText('Zahlungsziel in Tagen')).getAttribute('placeholder'),
    ).toBe('30')
    expect(screen.getByText(/Leer lassen für das Zahlungsziel des Kunden, 30 Tage\./)).toBeDefined()
  })
})

/** The cash discount in the head of a document (#329): its own, or its customer's. */
describe('the cash discount', () => {
  it('is set for this document alone, the rate read with a comma', async () => {
    await mount('/belege/d-1')
    const person = userEvent.setup()

    await person.type(await screen.findByLabelText('Skonto in %'), '2,5')
    await person.type(screen.getByLabelText('Skontofrist in Tagen'), '10')
    await person.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(server.operationsOn('documents')).toHaveLength(1)
    })
    expect(valuesOf(server.operationsOn('documents')[0])).toMatchObject({
      cashDiscountHundredths: 250,
      cashDiscountDays: 10,
    })
  })

  it('refuses half a discount before anything is queued', async () => {
    await mount('/belege/d-1')
    const person = userEvent.setup()

    await person.type(await screen.findByLabelText('Skontofrist in Tagen'), '10')
    await person.click(screen.getByRole('button', { name: 'Speichern' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Zum Skonto gehören der Satz in Prozent und die Frist in Tagen.',
    )
    expect(server.operationsOn('documents')).toHaveLength(0)
  })

  it('says while typing that a discount longer than the term goes out without it', async () => {
    await mount('/belege/d-1')
    const person = userEvent.setup()

    await person.type(await screen.findByLabelText('Zahlungsziel in Tagen'), '14')
    await person.type(screen.getByLabelText('Skonto in %'), '2')
    await person.type(screen.getByLabelText('Skontofrist in Tagen'), '20')

    expect(
      await screen.findByText(
        'Die Skontofrist von 20 Tagen ist länger als das Zahlungsziel (14 Tage), deshalb nennt der Beleg kein Skonto.',
      ),
    ).toBeDefined()

    await person.clear(screen.getByLabelText('Skontofrist in Tagen'))
    await person.type(screen.getByLabelText('Skontofrist in Tagen'), '10')

    expect(screen.queryByText(/ist länger als das Zahlungsziel/)).toBeNull()
  })

  it('states the customer’s on a final invoice', async () => {
    const discounting = { ...customer, cashDiscountHundredths: 300, cashDiscountDays: 7 }

    await mount(
      '/belege/d-1',
      {
        customers: [discounting],
        documents: [document({ kind: 'final_invoice' })],
        document_lines: [line('l-1', 1)],
      },
      ['office'],
      // Reading without writing, so that the head shows its facts.
      { rights: aTenantChoice(['office']).rights.filter((right) => right !== 'document.write') },
    )

    expect(await screen.findByText(/3\s%.*vom Kunden/)).toBeDefined()
  })

  it('is asked on a progress invoice for its own, and never takes the customer’s (#1226)', async () => {
    const discounting = { ...customer, cashDiscountHundredths: 300, cashDiscountDays: 7 }

    await mount('/belege/d-1', {
      customers: [discounting],
      documents: [document({ kind: 'progress_invoice' })],
      document_lines: [line('l-1', 1)],
    })

    expect(await screen.findByLabelText('Skonto in %')).toBeDefined()
    expect(
      screen.getByText(
        'Eine Abschlagsrechnung nennt Skonto nur, wenn es hier steht; das Skonto des Kunden gilt für sie nicht.',
      ),
    ).toBeDefined()

    // Nor does it warn of the customer's discount running past the term.
    const person = userEvent.setup()

    await person.type(screen.getByLabelText('Zahlungsziel in Tagen'), '5')

    expect(screen.queryByText(/ist länger als das Zahlungsziel/)).toBeNull()
  })

  it('is not stated from the customer on a progress invoice to whoever only reads it (#1226)', async () => {
    await mount(
      '/belege/d-1',
      {
        customers: [{ ...customer, cashDiscountHundredths: 300, cashDiscountDays: 7 }],
        documents: [document({ kind: 'progress_invoice' })],
        document_lines: [line('l-1', 1)],
      },
      ['office'],
      // Reading documents without writing them: the head shows its facts.
      { rights: aTenantChoice(['office']).rights.filter((right) => right !== 'document.write') },
    )

    await screen.findByRole('heading', { level: 1, name: /Abschlagsrechnung/ })
    await screen.findByText('Kopf und Texte')
    // The facts, not the form.
    expect(screen.queryByLabelText('Skonto in %')).toBeNull()

    expect(screen.queryByText(/vom Kunden/)).toBeNull()
  })
})

/**
 * The Rechnungskorrektur of #330, from the office: a draft at the issued
 * invoice, whose lines take back positions of the invoice with the minus sign.
 */
describe('correcting an invoice', () => {
  const invoice = document({
    kind: 'final_invoice',
    status: 'issued',
    number: 'RE-2026-0001',
    documentDate: '2026-09-18',
    issuedTotals: frozenAt(120_000),
  })
  const draft = document({
    id: 'd-2',
    kind: 'credit_note',
    status: 'draft',
    predecessorDocumentId: 'd-1',
    documentDate: '2026-10-09',
  })
  const modules = line('l-1', 1, {
    designation: 'PV-Module 440 Wp',
    quantityMilli: 3000,
    unitPriceCents: 21_200,
  })

  it('is offered to the office on an issued invoice, and not to a technician', async () => {
    await mount('/belege/d-1', { documents: [invoice], document_lines: [modules] }, ['technician'])

    await screen.findByRole('heading', { level: 1, name: 'Rechnung RE-2026-0001' })

    expect(screen.queryByRole('button', { name: 'Rechnungskorrektur' })).toBeNull()
  })

  it('makes the draft on the server and moves on to it', async () => {
    serverSays('POST', '/documents/d-1/corrections', () => {
      server.put('documents', draft)

      return { status: 201, body: draft }
    })

    await mount('/belege/d-1', { documents: [invoice], document_lines: [modules] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Rechnungskorrektur' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Rechnungskorrektur' }),
    ).toBeDefined()
    expect(calls.filter((call) => call.path === '/documents/d-1/corrections')).toHaveLength(1)
    expect(screen.getByText(/Ihre Beträge tragen ein Minus/)).toBeDefined()
    expect(
      within(screen.getByRole('region', { name: 'Korrigiert' })).getByRole('link', {
        name: 'Rechnung RE-2026-0001',
      }),
    ).toBeDefined()
  })

  it('takes back a position of the invoice with its price and the quantity with the minus sign', async () => {
    await mount('/belege/d-2', { documents: [invoice, draft], document_lines: [modules] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position aus der Rechnung' }))
    await person.selectOptions(screen.getByLabelText('Position der Rechnung'), 'l-1')
    await person.type(screen.getByLabelText('Zurückgenommene Menge'), '2')
    await person.click(screen.getByRole('button', { name: 'Position hinzufügen' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })
    expect(valuesOf(server.operationsOn('document_lines')[0])).toMatchObject({
      documentId: 'd-2',
      designation: 'PV-Module 440 Wp',
      description: 'Aus Position 1 der Rechnung',
      quantityMilli: -2000,
      unit: 'piece',
      unitPriceCents: 21_200,
      vatRate: 'standard',
    })
  })

  it('takes back no more than the invoice billed', async () => {
    await mount('/belege/d-2', { documents: [invoice, draft], document_lines: [modules] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position aus der Rechnung' }))
    await person.selectOptions(screen.getByLabelText('Position der Rechnung'), 'l-1')
    await person.type(screen.getByLabelText('Zurückgenommene Menge'), '4')
    await person.click(screen.getByRole('button', { name: 'Position hinzufügen' }))

    expect(
      await screen.findByText(
        'Die Rechnung hat von dieser Position 3 Stk., mehr wird nicht zurückgenommen.',
      ),
    ).toBeDefined()
    expect(server.operationsOn('document_lines')).toHaveLength(0)
  })
})

/**
 * The cancellation of #74, from the office. An issued invoice is taken back
 * by one of its own with every figure turned round, both stay, and the screen
 * shows each of them for what it is.
 */
describe('cancelling an invoice', () => {
  const invoice = document({
    kind: 'final_invoice',
    status: 'issued',
    number: 'RE-2026-0001',
    documentDate: '2026-09-18',
    issuedTotals: frozenAt(120_000),
  })

  /**
   * The cancellation the server writes for `d-1`, with its lines and the
   * totals it froze turned round.
   */
  function stornoOf(original: Row, over: Row = {}): { head: Row; lines: Row[] } {
    return {
      head: document({
        id: 'd-2',
        kind: 'cancellation_invoice',
        status: 'issued',
        number: 'RE-2026-0002',
        predecessorDocumentId: String(original['id']),
        issuedTotals: frozenAt(-120_000),
        ...over,
      }),
      lines: [line('l-9', 1, { documentId: 'd-2', quantityMilli: -1000 })],
    }
  }

  it('is offered to the office on an issued invoice, and not to a technician', async () => {
    await mount('/belege/d-1', { documents: [invoice], document_lines: [line('l-1', 1)] }, [
      'technician',
    ])

    await screen.findByRole('heading', { level: 1, name: 'Rechnung RE-2026-0001' })

    expect(screen.queryByRole('button', { name: 'Stornieren' })).toBeNull()
  })

  it('writes the cancellation on the server and moves on to it', async () => {
    serverSays('POST', '/documents/d-1/cancellation', () => {
      const { head, lines } = stornoOf(invoice)

      server.put('documents', head)
      server.put('documents', { ...server.row('documents', 'd-1'), status: 'cancelled' })

      for (const row of lines) {
        server.put('document_lines', row)
      }

      return { status: 201, body: head }
    })

    await mount('/belege/d-1', { documents: [invoice], document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Stornieren' }))

    expect(
      screen.getByText(/wiederholt jeden ihrer Beträge mit umgekehrtem Vorzeichen/),
    ).toBeDefined()

    await person.click(screen.getByRole('button', { name: 'Jetzt stornieren' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Stornorechnung RE-2026-0002' }),
    ).toBeDefined()
    expect(calls.filter((call) => call.path === '/documents/d-1/cancellation')).toHaveLength(1)
    expect(screen.getByText(/Die Stornorechnung ist festgeschrieben/)).toBeDefined()
    // 1.200,00 € and 19 % on it, taken back.
    expect(screen.getByText('Gesamtbetrag').nextElementSibling?.textContent).toMatch(
      /-1\.428,00\s€/,
    )
    expect(screen.queryByRole('button', { name: 'Stornieren' })).toBeNull()

    const chain = within(screen.getByRole('region', { name: 'Belegkette' }))

    expect(chain.getByText('Storno zu')).toBeDefined()
    expect(chain.getByRole('link', { name: 'Rechnung RE-2026-0001' })).toBeDefined()
  })

  it('says why it refuses, and stays on the invoice', async () => {
    serverSays('POST', '/documents/d-1/cancellation', () => ({
      status: 409,
      body: {
        message:
          'Auf diese Rechnung baut die Schlussrechnung RE-2026-0003 auf. Erst jene stornieren, ' +
          'dann diese.',
      },
    }))

    await mount('/belege/d-1', { documents: [invoice], document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Stornieren' }))
    await person.click(screen.getByRole('button', { name: 'Jetzt stornieren' }))

    expect(await screen.findByText(/Erst jene stornieren, dann diese/)).toBeDefined()
    expect(screen.getByRole('heading', { level: 1, name: 'Rechnung RE-2026-0001' })).toBeDefined()
  })

  it('sends the payments the server named once somebody presses again, and only those', async () => {
    const bodies: unknown[] = []

    serverSays('POST', '/documents/d-1/cancellation', (body) => {
      bodies.push(body)

      if (bodies.length === 1) {
        return {
          status: 409,
          body: {
            message:
              'Die Zahlung vom 01.10.2026 über 2.128,93 € bezahlte auch eine Abschlagsrechnung, ' +
              'die diese Schlussrechnung abzieht, und lässt sich deshalb nur zusammen mit ihr ' +
              'stornieren. Noch einmal „Jetzt stornieren“ drücken, dann storniert das Storno sie mit.',
            reversing: ['p-7'],
            credits: { 'p-7': 0 },
            claims: { 'p-7': 2_000 },
          },
        }
      }

      return {
        status: 409,
        body: {
          message:
            'Gleichzeitig wird an dieser Zahlung gearbeitet. Bitte gleich noch einmal stornieren.',
        },
      }
    })

    await mount('/belege/d-1', { documents: [invoice], document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Stornieren' }))
    await person.click(screen.getByRole('button', { name: 'Jetzt stornieren' }))

    expect(await screen.findByText(/nur zusammen mit ihr stornieren/)).toBeDefined()

    await person.click(screen.getByRole('button', { name: 'Jetzt stornieren' }))

    await waitFor(() => {
      expect(bodies).toHaveLength(2)
    })
    expect(bodies[0]).toBeUndefined()
    expect(bodies[1]).toEqual({
      reversing: ['p-7'],
      credits: { 'p-7': 0 },
      claims: { 'p-7': 2_000 },
    })

    // Asked to try again, the next press confirms the same payments.
    expect(await screen.findByText(/Bitte gleich noch einmal stornieren/)).toBeDefined()
    await person.click(screen.getByRole('button', { name: 'Jetzt stornieren' }))

    await waitFor(() => {
      expect(bodies).toHaveLength(3)
    })
    expect(bodies[2]).toEqual({
      reversing: ['p-7'],
      credits: { 'p-7': 0 },
      claims: { 'p-7': 2_000 },
    })
  })

  it('confirms nothing on a refusal whose claims are no amounts (#1318)', async () => {
    const bodies: unknown[] = []

    serverSays('POST', '/documents/d-1/cancellation', (body) => {
      bodies.push(body)

      if (bodies.length === 1) {
        return {
          status: 409,
          body: {
            message:
              'Die Zahlung vom 01.10.2026 über 2.128,93 € bezahlte auch eine Abschlagsrechnung, ' +
              'die diese Schlussrechnung abzieht, und lässt sich deshalb nur zusammen mit ihr ' +
              'stornieren. Noch einmal „Jetzt stornieren“ drücken, dann storniert das Storno sie mit.',
            reversing: ['p-7'],
            credits: { 'p-7': 0 },
            claims: { 'p-7': '2000' },
          },
        }
      }

      return {
        status: 409,
        body: {
          message:
            'Gleichzeitig wird an dieser Zahlung gearbeitet. Bitte gleich noch einmal stornieren.',
        },
      }
    })

    await mount('/belege/d-1', { documents: [invoice], document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Stornieren' }))
    await person.click(screen.getByRole('button', { name: 'Jetzt stornieren' }))

    expect(await screen.findByText(/nur zusammen mit ihr stornieren/)).toBeDefined()

    await person.click(screen.getByRole('button', { name: 'Jetzt stornieren' }))

    await waitFor(() => {
      expect(bodies).toHaveLength(2)
    })
    expect(bodies[0]).toBeUndefined()
    expect(bodies[1]).toBeUndefined()
  })

  it('leaves the invoice in the books as cancelled, with nothing more to do on it', async () => {
    const { head, lines } = stornoOf(invoice)

    await mount('/belege/d-1', {
      documents: [{ ...invoice, status: 'cancelled' }, head],
      document_lines: [line('l-1', 1), ...lines],
    })

    const frame = within(await screen.findByRole('region', { name: 'RE-2026-0001' }))

    expect(frame.getByText('STORNIERT')).toBeDefined()
    expect(frame.getByRole('status').textContent).toMatch(/Der Beleg ist storniert/)
    expect(screen.queryByRole('button', { name: 'Stornieren' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()

    const chain = within(screen.getByRole('region', { name: 'Belegkette' }))

    expect(chain.getByRole('link', { name: 'Stornorechnung RE-2026-0002' })).toBeDefined()
  })

  it('gives back what a progress invoice took off, and names the work as the invoice did', async () => {
    const progress = { ...invoice, kind: 'progress_invoice', status: 'cancelled' }
    const { head, lines } = stornoOf(progress)
    const earlier = {
      netCents: -48_000,
      taxCents: -9_120,
      grossCents: -57_120,
      byRate: [
        {
          rate: 'standard',
          basisPoints: 1900,
          netCents: -48_000,
          taxCents: -9_120,
          grossCents: -57_120,
        },
      ],
    }

    serverSays('GET', '/documents/d-2/deductions', () => ({
      status: 200,
      body: [
        {
          number: 'RE-2026-0000',
          documentDate: '2026-09-01',
          taxTreatment: 'standard',
          billed: earlier,
        },
      ],
    }))

    await mount('/belege/d-2', { documents: [progress, head], document_lines: lines })

    expect(await screen.findByText('Leistungsstand gesamt')).toBeDefined()
    expect(
      screen.getByText(
        /zurückgenommener Abzug der Abschlagsrechnung RE-2026-0000 vom 01\.09\.2026/,
      ),
    ).toBeDefined()
    expect(screen.queryByText(/abzüglich Abschlagsrechnung/)).toBeNull()
    // -1.428,00 € for the work, 571,20 € given back: what the progress
    // invoice asked for, turned round.
    expect(screen.getByText('Rechnungsbetrag').nextElementSibling?.textContent).toMatch(
      /-856,80\s€/,
    )
  })

  it('shows the tax at the rates of the invoice it takes back, as it froze them (#1035)', async () => {
    const old = {
      ...invoice,
      status: 'cancelled',
      documentDate: '2020-09-01',
      issuedTotals: frozenAt(120_000, 1600),
    }
    const { head, lines } = stornoOf(old, { issuedTotals: frozenAt(-120_000, 1600) })

    await mount('/belege/d-2', { documents: [old, head], document_lines: lines })

    // Sixteen percent in the second half of 2020, as the invoice stated it and
    // the cancellation froze it, although its own date lies in 2026.
    expect(await screen.findByText(/Umsatzsteuer 16\s%/)).toBeDefined()
    expect(screen.getByText('Gesamtbetrag').nextElementSibling?.textContent).toMatch(
      /-1\.392,00\s€/,
    )
  })
})

describe('the e-invoice', () => {
  const toBusiness = {
    format: 'e_invoice',
    reason:
      'Der Kunde ist ein Unternehmen im Inland, die Rechnung geht deshalb als E-Rechnung ' +
      '(§ 14 Abs. 2 Satz 2 Nr. 1 UStG).',
    duty: {
      required: false,
      reason:
        'Noch keine Pflicht: eine Rechnung, die bis zum 31.12.2026 übermittelt wird, darf für ' +
        'diese Leistung auch als PDF gehen, wenn der Kunde zustimmt (§ 27 Abs. 38 Satz 1 Nr. 1 UStG).',
    },
  }

  it('is announced on the draft, with what the XRechnung still lacks', async () => {
    serverSays('GET', '/documents/d-1/e-invoice', () => ({
      status: 200,
      body: {
        ...toBusiness,
        issued: false,
        xrechnung: {
          missing: [
            {
              detail: 'buyer_reference',
              message:
                'Für die XRechnung fehlt die Käuferreferenz des Kunden, bei einer Behörde ihre ' +
                'Leitweg-ID (XRechnung, BR-DE-15).',
            },
          ],
        },
        zugferd: { missing: [] },
      },
    }))

    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice' })],
      document_lines: [line('l-1', 1)],
    })

    const card = within(await screen.findByRole('region', { name: 'E-Rechnung' }))

    expect(card.getByText(/geht deshalb als E-Rechnung/)).toBeDefined()
    expect(card.getByText(/Noch keine Pflicht/)).toBeDefined()
    expect(card.getByText('Für die XRechnung fehlt noch:')).toBeDefined()
    expect(card.getByText(/Käuferreferenz des Kunden/)).toBeDefined()
    expect(card.getByText(/sobald die Rechnung festgeschrieben ist/)).toBeDefined()
    expect(card.queryByRole('link', { name: 'XRechnung herunterladen' })).toBeNull()
    expect(card.queryByRole('link', { name: 'ZUGFeRD-PDF herunterladen' })).toBeNull()
    // Work of 2026 falls under a transition nobody has to state.
    expect(card.queryByRole('link', { name: /Steuern/ })).toBeNull()
  })

  it('points to the statement under "Steuern" for work of 2027, whose duty hangs on it', async () => {
    serverSays('GET', '/documents/d-1/e-invoice', () => ({
      status: 200,
      body: {
        ...toBusiness,
        duty: {
          required: true,
          reason:
            'Pflicht: die Ausnahme für einen Gesamtumsatz im Vorjahr bis 800.000 Euro hat der ' +
            'Betrieb nicht in Anspruch genommen (§ 27 Abs. 38 Satz 1 Nr. 2 UStG).',
        },
        issued: false,
        xrechnung: { missing: [] },
        zugferd: { missing: [] },
      },
    }))

    await mount('/belege/d-1', {
      documents: [
        document({
          kind: 'final_invoice',
          documentDate: '2027-02-01',
          serviceFrom: '2027-01-11',
          serviceUntil: '2027-01-29',
        }),
      ],
      document_lines: [line('l-1', 1)],
    })

    const card = within(await screen.findByRole('region', { name: 'E-Rechnung' }))
    const link = await card.findByRole('link', { name: /unter „Steuern“/ })

    expect(link.getAttribute('href')).toBe('/einstellungen/steuern')
  })

  it('points there for a recurring invoice whose maintenance was in 2027, its period not (#1037)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: { changes: [] },
    }))
    serverSays('GET', '/documents/d-1/e-invoice', () => ({
      status: 200,
      body: {
        ...toBusiness,
        duty: {
          required: true,
          reason:
            'Pflicht: die Ausnahme für einen Gesamtumsatz im Vorjahr bis 800.000 Euro hat der ' +
            'Betrieb nicht in Anspruch genommen (§ 27 Abs. 38 Satz 1 Nr. 2 UStG).',
        },
        issued: false,
        xrechnung: { missing: [] },
        zugferd: { missing: [] },
      },
    }))

    // January 2028 pays for the maintenance of 15 December 2027, and that
    // day is the one the server asks the transition about.
    await mount('/belege/d-1', {
      documents: [
        document({
          kind: 'recurring_invoice',
          documentDate: '2028-01-01',
          serviceFrom: '2028-01-01',
          serviceUntil: '2028-01-31',
          supplyOn: '2027-12-15',
        }),
      ],
      document_lines: [line('l-1', 1)],
    })

    const card = within(await screen.findByRole('region', { name: 'E-Rechnung' }))

    expect(await card.findByRole('link', { name: /unter „Steuern“/ })).toBeDefined()
  })

  it('offers both forms once the invoice is issued and lacks nothing', async () => {
    serverSays('GET', '/documents/d-1/e-invoice', () => ({
      status: 200,
      body: { ...toBusiness, issued: true, xrechnung: { missing: [] }, zugferd: { missing: [] } },
    }))

    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice', status: 'issued', number: 'RE-2026-0001' })],
      document_lines: [line('l-1', 1)],
    })

    const zugferd = await screen.findByRole('link', { name: 'ZUGFeRD-PDF herunterladen' })
    const xrechnung = screen.getByRole('link', { name: 'XRechnung herunterladen' })

    expect(zugferd.getAttribute('href')).toBe('/documents/d-1/zugferd')
    expect(zugferd.hasAttribute('download')).toBe(true)
    expect(xrechnung.getAttribute('href')).toBe('/documents/d-1/xrechnung')
    expect(xrechnung.hasAttribute('download')).toBe(true)
  })

  it('offers the ZUGFeRD PDF when only the XRechnung lacks something', async () => {
    serverSays('GET', '/documents/d-1/e-invoice', () => ({
      status: 200,
      body: {
        ...toBusiness,
        issued: true,
        xrechnung: { missing: [{ detail: 'buyer_reference', message: 'Käuferreferenz fehlt.' }] },
        zugferd: { missing: [] },
      },
    }))

    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice', status: 'issued', number: 'RE-2026-0001' })],
      document_lines: [line('l-1', 1)],
    })

    const card = within(await screen.findByRole('region', { name: 'E-Rechnung' }))

    expect(await card.findByRole('link', { name: 'ZUGFeRD-PDF herunterladen' })).toBeDefined()
    expect(card.getByText('Für die XRechnung fehlt noch:')).toBeDefined()
    expect(card.queryByRole('link', { name: 'XRechnung herunterladen' })).toBeNull()
  })

  it('offers neither form when the standard itself lacks something', async () => {
    const identifier = {
      detail: 'issuer_identifier',
      message: 'Für die E-Rechnung fehlt die Umsatzsteuer-Identifikationsnummer (BR-CO-26).',
    }

    serverSays('GET', '/documents/d-1/e-invoice', () => ({
      status: 200,
      body: {
        ...toBusiness,
        issued: true,
        xrechnung: {
          missing: [identifier, { detail: 'recipient_email', message: 'E-Mail fehlt.' }],
        },
        zugferd: { missing: [identifier] },
      },
    }))

    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice', status: 'issued', number: 'RE-2026-0001' })],
      document_lines: [line('l-1', 1)],
    })

    const card = within(await screen.findByRole('region', { name: 'E-Rechnung' }))

    expect(await card.findByText('Für die E-Rechnung fehlt noch:')).toBeDefined()
    // Each gap is named once, under the form it stops first.
    expect(card.getAllByText(/Umsatzsteuer-Identifikationsnummer/)).toHaveLength(1)
    expect(card.getByText('Für die XRechnung außerdem:')).toBeDefined()
    expect(card.getByText('E-Mail fehlt.')).toBeDefined()
    expect(card.queryByRole('link')).toBeNull()
  })

  it('says why an invoice goes out as a PDF, without anybody choosing it', async () => {
    serverSays('GET', '/documents/d-1/e-invoice', () => ({
      status: 200,
      body: {
        format: 'pdf',
        reason:
          'Der Kunde ist kein Unternehmen. Die E-Rechnung ist nur zwischen Unternehmen ' +
          'vorgeschrieben (§ 14 Abs. 2 Satz 2 Nr. 1 UStG).',
        duty: null,
        issued: false,
        xrechnung: { missing: [] },
        zugferd: { missing: [] },
      },
    }))

    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice' })],
      document_lines: [line('l-1', 1)],
    })

    const card = within(await screen.findByRole('region', { name: 'Versand als PDF' }))

    expect(card.getByText(/Der Kunde ist kein Unternehmen/)).toBeDefined()
    expect(screen.queryByRole('region', { name: 'E-Rechnung' })).toBeNull()
  })

  it('is not asked about for a quote, which is no invoice', async () => {
    await mount('/belege/d-1', { document_lines: [line('l-1', 1)] })

    expect(await screen.findByRole('heading', { level: 1, name: 'Angebot' })).toBeDefined()
    expect(calls.some((call) => call.path === '/documents/d-1/e-invoice')).toBe(false)
  })
})

describe('the job', () => {
  it('starts a quote and an estimate from two buttons, not from one with a choice', async () => {
    serverSays('POST', '/documents', (body) => {
      const made = document({ ...(body as Row), id: 'd-7' })

      server.put('documents', made)

      return { status: 201, body: made }
    })

    await mount('/auftraege/j-1', { documents: [] })

    expect(await screen.findByRole('button', { name: 'Angebot anlegen' })).toBeDefined()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Kostenvoranschlag anlegen' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Kostenvoranschlag' }),
    ).toBeDefined()
    expect(screen.getByText(/§ 649 BGB/)).toBeDefined()
    expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      customerId: 'c-1',
      jobId: 'j-1',
      kind: 'cost_estimate',
      subject: 'Zählerschrank Lindenweg',
    })
  })
})

describe('the text snippets', () => {
  it('are listed by what they are for, and a new one is sent as typed', async () => {
    serverSays('POST', '/documents/text-snippets', (body) => ({
      status: 201,
      body: { id: 's-3', ...(body as Row) },
    }))

    await mount('/textbausteine')
    const person = userEvent.setup()

    const intro = within(await screen.findByRole('region', { name: 'Texte über den Positionen' }))
    expect(await intro.findByText('Anfrage')).toBeDefined()

    const start = screen.getByRole('button', { name: 'Textbaustein anlegen' })

    await person.click(start)

    // The head's button waits while the new one is open below it (#223).
    expect(isLocked(start)).toBe(true)

    const form = within(screen.getByRole('region', { name: 'Neuer Textbaustein' }))

    await person.selectOptions(form.getByLabelText('Wofür'), 'closing')
    await person.type(form.getByLabelText('Name'), 'Gruß')
    await person.type(form.getByLabelText('Text'), 'Mit freundlichen Grüßen')
    await person.click(form.getByRole('button', { name: 'Textbaustein anlegen' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
        purpose: 'closing',
        title: 'Gruß',
        text: 'Mit freundlichen Grüßen',
        mailOccasion: null,
      })
    })
  })

  it('keep what is typed and follow the rest where somebody else changes one meanwhile (#1460)', async () => {
    await mount('/textbausteine')
    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', { name: 'Zählerschrank setzen bearbeiten' }),
    )
    await person.type(screen.getByLabelText('Name'), ' TN-C-S')
    serverSays('GET', '/documents/text-snippets', () => ({
      status: 200,
      body: [
        {
          id: 's-2',
          purpose: 'closing',
          title: 'Zählerschrank setzen',
          text: 'Mit Überspannungsschutz.',
        },
      ],
    }))
    window.dispatchEvent(new Event('visibilitychange'))

    // It is in another list by now, and its form stays where it was opened.
    expect(await screen.findByDisplayValue('Mit Überspannungsschutz.')).toBeDefined()
    await person.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        purpose: 'closing',
        title: 'Zählerschrank setzen TN-C-S',
        text: 'Mit Überspannungsschutz.',
        mailOccasion: null,
      })
    })
    expect(
      await within(screen.getByRole('region', { name: 'Texte unter den Positionen' })).findByRole(
        'button',
        { name: 'Zählerschrank setzen bearbeiten' },
      ),
    ).toBeDefined()
  })

  it('take a text for a mail with its occasion, start from the shipped one and show it filled in (#315)', async () => {
    serverSays('POST', '/documents/text-snippets', (body) => ({
      status: 201,
      body: { id: 's-4', ...(body as Row) },
    }))

    await mount('/textbausteine')
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Textbaustein anlegen' }))

    const form = within(screen.getByRole('region', { name: 'Neuer Textbaustein' }))

    await person.selectOptions(form.getByLabelText('Wofür'), 'mail')
    await person.selectOptions(form.getByLabelText('Anlass'), 'appointment_moved')

    expect((form.getByLabelText('Betreff', { exact: false }) as HTMLInputElement).value).toBe(
      'Ihr Termin ist verschoben: {termin}',
    )

    const preview = within(screen.getByRole('region', { name: 'Vorschau' }))

    expect(
      preview.getByText('Ihr Termin ist verschoben: Mittwoch, 04.11.2026, 13:30 bis 15:00 Uhr'),
    ).toBeDefined()

    await person.click(form.getByRole('button', { name: 'Textbaustein anlegen' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
        purpose: 'mail',
        title: 'Ihr Termin ist verschoben: {termin}',
        mailOccasion: 'appointment_moved',
      })
    })
  })

  it('asks before one goes, and removes it at the server', async () => {
    serverSays('DELETE', '/documents/text-snippets/s-1', () => ({ status: 204, body: null }))

    await mount('/textbausteine')
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Anfrage entfernen' }))

    const question = within(screen.getByRole('alertdialog', { name: 'Anfrage entfernen?' }))

    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)

    await person.click(question.getByRole('button', { name: 'Entfernen' }))

    await waitFor(() => {
      expect(calls.some((call) => call.method === 'DELETE')).toBe(true)
    })
  })
})

describe('sending by mail', () => {
  const issuedQuote = document({ status: 'issued', number: 'AN-2026-0001' })
  const reachable = { ...customer, email: 'berg@example.org' }

  const waiting = {
    id: 'm-1',
    to: 'berg@example.org',
    attachment: 'pdf',
    status: 'pending',
    attempts: 0,
    lastError: null,
    sentAt: null,
    createdAt: '2026-09-22T08:00:00.000Z',
    requestedBy: 'Britta Büro',
  }

  it('sends an issued document to the customer, and says the message waits', async () => {
    let listed: unknown[] = []

    serverSays('GET', '/documents/d-1/mail', () => ({ status: 200, body: listed }))
    serverSays('POST', '/documents/d-1/mail', () => {
      listed = [waiting]

      return { status: 202, body: waiting }
    })

    await mount('/belege/d-1', { documents: [issuedQuote], customers: [reachable] })

    const card = await screen.findByRole('region', { name: 'Per E-Mail' })

    expect(
      within(card).getByText('Dieser Beleg wurde noch nicht per E-Mail verschickt.'),
    ).toBeTruthy()
    expect(((await within(card).findByLabelText('An')) as HTMLInputElement).value).toBe(
      'berg@example.org',
    )

    await userEvent.setup().click(within(card).getByRole('button', { name: 'Per E-Mail senden' }))

    expect(
      await within(card).findByText(
        'An berg@example.org: wartet auf den Versand, mit PDF, geschickt von Britta Büro.',
      ),
    ).toBeTruthy()
    expect(
      calls.find((call) => call.method === 'POST' && call.path === '/documents/d-1/mail')?.body,
    ).toEqual({})
  })

  it('takes another address, for this one message', async () => {
    serverSays('GET', '/documents/d-1/mail', () => ({ status: 200, body: [] }))
    serverSays('POST', '/documents/d-1/mail', () => ({
      status: 202,
      body: { ...waiting, to: 'kasse@example.org' },
    }))

    await mount('/belege/d-1', { documents: [issuedQuote], customers: [reachable] })

    const card = await screen.findByRole('region', { name: 'Per E-Mail' })
    const person = userEvent.setup()
    const field = await within(card).findByLabelText('An')

    await person.clear(field)
    await person.type(field, 'kasse@example.org')
    await person.click(within(card).getByRole('button', { name: 'Per E-Mail senden' }))

    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/documents/d-1/mail')?.body,
      ).toEqual({ to: 'kasse@example.org' })
    })
  })

  it('lists what became of the messages before', async () => {
    serverSays('GET', '/documents/d-1/mail', () => ({
      status: 200,
      body: [
        {
          ...waiting,
          id: 'm-2',
          to: 'alt@example.org',
          status: 'failed',
          lastError: 'EENVELOPE: 550 5.1.1 Recipient address rejected',
        },
        {
          ...waiting,
          attachment: 'zugferd',
          status: 'sent',
          sentAt: '2026-09-21T09:30:00.000Z',
        },
      ],
    }))

    await mount('/belege/d-1', { documents: [issuedQuote], customers: [reachable] })

    const card = await screen.findByRole('region', { name: 'Per E-Mail' })

    expect(
      await within(card).findByText(/^An alt@example.org: nicht zugestellt, mit PDF/),
    ).toBeTruthy()
    expect(within(card).getByText(/Recipient address rejected/)).toBeTruthy()
    expect(
      within(card).getByText(
        /^An berg@example.org: versendet am .+, mit ZUGFeRD-PDF, geschickt von Britta Büro\.$/,
      ),
    ).toBeTruthy()
  })

  it('shows a technician what went out, and nothing to send with', async () => {
    serverSays('GET', '/documents/d-1/mail', () => ({ status: 200, body: [waiting] }))

    await mount('/belege/d-1', { documents: [issuedQuote], customers: [reachable] }, ['technician'])

    const card = await screen.findByRole('region', { name: 'Per E-Mail' })

    expect(await within(card).findByText(/wartet auf den Versand/)).toBeTruthy()
    expect(within(card).queryByRole('button')).toBeNull()
  })

  it('is not there on a draft, which has no number to send', async () => {
    await mount('/belege/d-1', { documents: [document()] })

    await screen.findByRole('heading', { level: 1 })

    expect(screen.queryByRole('region', { name: 'Per E-Mail' })).toBeNull()
  })

  it('says what the server says when it will not send', async () => {
    serverSays('GET', '/documents/d-1/mail', () => ({ status: 200, body: [] }))
    serverSays('POST', '/documents/d-1/mail', () => ({
      status: 503,
      body: {
        message:
          'Für diese Instanz ist kein Mailserver eingerichtet, OpenGewerk verschickt deshalb keine E-Mails.',
      },
    }))

    await mount('/belege/d-1', { documents: [issuedQuote], customers: [reachable] })

    const card = await screen.findByRole('region', { name: 'Per E-Mail' })

    await userEvent
      .setup()
      .click(await within(card).findByRole('button', { name: 'Per E-Mail senden' }))

    expect((await within(card).findByRole('alert')).textContent).toContain('kein Mailserver')
  })
})

describe('the instructions of a document', () => {
  const proposed = {
    fixed: false,
    variant: 'service',
    choices: [
      {
        id: 'i-1',
        title: 'Widerrufsbelehrung',
        template: 'withdrawal',
        proposed: true,
        included: true,
        required: true,
        withDocument: true,
        changed: false,
      },
      {
        id: 'i-3',
        title: 'Verlangen auf vorzeitigen Leistungsbeginn',
        template: 'early_start',
        proposed: true,
        included: true,
        required: false,
        withDocument: false,
        changed: false,
      },
      {
        id: 'i-4',
        title: 'Hinweise zur Wartung',
        template: null,
        proposed: false,
        included: false,
        required: false,
        withDocument: true,
        changed: false,
      },
    ],
    printed: [
      { index: 0, title: 'Widerrufsbelehrung', withDocument: true, changed: false, source: 'A 1' },
      {
        index: 1,
        title: 'Verlangen auf vorzeitigen Leistungsbeginn',
        withDocument: false,
        changed: false,
        source: 'kein Muster',
      },
    ],
    gaps: [],
    noInstructionBefore: false,
  }

  it('lists what is proposed for a draft, and switches one off at the server', async () => {
    serverSays('GET', '/documents/d-1/instructions', () => ({ status: 200, body: proposed }))
    serverSays('PUT', '/documents/d-1/instructions', () => ({
      status: 200,
      body: {
        ...proposed,
        choices: proposed.choices.map((choice) =>
          choice.id === 'i-3' ? { ...choice, included: false } : choice,
        ),
        printed: proposed.printed.slice(0, 1),
      },
    }))
    await mount('/belege/d-1')

    const section = within(await screen.findByRole('region', { name: 'Belehrungen' }))
    const early = section.getByRole('checkbox', {
      name: 'Verlangen auf vorzeitigen Leistungsbeginn',
    })

    expect(
      (section.getByRole('checkbox', { name: 'Widerrufsbelehrung' }) as HTMLInputElement).checked,
    ).toBe(true)
    expect(section.getByText(/Geht mit dem Beleg hinaus, im PDF nach dem Beleg/)).toBeTruthy()
    expect(
      section
        .getByRole('link', {
          name: 'Verlangen auf vorzeitigen Leistungsbeginn als eigenes Blatt öffnen',
        })
        .getAttribute('href'),
    ).toBe('/documents/d-1/instructions/1/pdf')

    await userEvent.setup().click(early)

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
        instructionId: 'i-3',
        included: false,
      })
    })
    await waitFor(() => {
      expect((early as HTMLInputElement).checked).toBe(false)
    })
  })

  it('keeps the notice on the legal guarantee on a quote about goods, as the last page', async () => {
    const aboutGoods = {
      ...proposed,
      variant: 'goods',
      choices: [
        ...proposed.choices,
        {
          id: 'i-5',
          title: 'Mitteilung zur gesetzlichen Gewährleistung',
          template: 'guarantee_notice',
          proposed: true,
          included: true,
          required: true,
          withDocument: true,
          changed: false,
          page: true,
          onlyForGoods: true,
        },
      ],
    }

    serverSays('GET', '/documents/d-1/instructions', () => ({ status: 200, body: aboutGoods }))
    await mount('/belege/d-1')

    const section = within(await screen.findByRole('region', { name: 'Belehrungen' }))
    const notice = section.getByRole('checkbox', {
      name: 'Mitteilung zur gesetzlichen Gewährleistung',
    }) as HTMLInputElement

    expect(notice.checked).toBe(true)
    expect(notice.disabled).toBe(true)
    expect(
      section.getByText(
        'Pflicht an jedem Angebot an einen Verbraucher, das Waren liefert. Geht mit dem Beleg ' +
          'hinaus, als letzte Seite im PDF und in der E-Mail.',
      ),
    ).toBeTruthy()
    expect(
      section.getByText(/sobald eine Position aus einem Artikel stammt oder nicht nach Stunden/),
    ).toBeTruthy()
  })

  it('says why the instructions of a quote are proposed where none went before (#1024)', async () => {
    serverSays('GET', '/documents/d-1/instructions', () => ({
      status: 200,
      body: { ...proposed, noInstructionBefore: true },
    }))
    await mount('/belege/d-1')

    const section = within(await screen.findByRole('region', { name: 'Belehrungen' }))

    expect(
      section.getByText(/^Kein festgeschriebener Beleg vor dieser Auftragsbestätigung trug eine/),
    ).toBeTruthy()
  })

  it('asks the server again once a position that delivers goods is added (#1024)', async () => {
    serverSays('GET', '/documents/d-1/instructions', () => ({ status: 200, body: proposed }))
    await mount('/belege/d-1', { document_lines: [] })
    await screen.findByRole('region', { name: 'Belehrungen' })

    const asked = () =>
      calls.filter((call) => call.method === 'GET' && call.path === '/documents/d-1/instructions')
        .length
    const before = asked()
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Position hinzufügen' }))
    await person.type(screen.getByLabelText('Bezeichnung'), 'Unterverteilung erneuert')
    await person.selectOptions(screen.getByLabelText('Einheit'), 'flat_rate')
    await person.type(screen.getByLabelText('Einzelpreis in Euro'), '1.000')
    await person.click(screen.getByRole('button', { name: 'Position hinzufügen' }))

    await waitFor(() => {
      expect(server.operationsOn('document_lines')).toHaveLength(1)
    })
    await waitFor(() => {
      expect(asked()).toBeGreaterThan(before)
    })
  })

  it('keeps the one a quote to a consumer cannot go without switched on', async () => {
    serverSays('GET', '/documents/d-1/instructions', () => ({ status: 200, body: proposed }))
    await mount('/belege/d-1')

    const section = within(await screen.findByRole('region', { name: 'Belehrungen' }))
    const compulsory = section.getByRole('checkbox', {
      name: 'Widerrufsbelehrung',
    }) as HTMLInputElement

    expect([compulsory.checked, compulsory.disabled]).toEqual([true, true])
    expect(section.getByText(/Pflicht an jedem Angebot an einen Verbraucher\./)).toBeTruthy()
    expect(
      (
        section.getByRole('checkbox', {
          name: 'Verlangen auf vorzeitigen Leistungsbeginn',
        }) as HTMLInputElement
      ).disabled,
    ).toBe(false)
  })

  it('asks what the contract is about, and says what is missing before issuing', async () => {
    serverSays('GET', '/documents/d-1/instructions', () => ({
      status: 200,
      body: {
        ...proposed,
        gaps: ['Für die Belehrung „Widerrufsbelehrung“ fehlt im Briefkopf die Telefonnummer.'],
      },
    }))
    serverSays('PUT', '/documents/d-1/instructions', () => ({
      status: 200,
      body: { ...proposed, variant: 'goods' },
    }))
    await mount('/belege/d-1')

    const section = within(await screen.findByRole('region', { name: 'Belehrungen' }))

    expect(section.getByRole('note').textContent).toContain('fehlt im Briefkopf die Telefonnummer')

    await userEvent.setup().selectOptions(section.getByLabelText('Der Vertrag betrifft'), 'goods')

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ variant: 'goods' })
    })
  })

  it('offers the ones not proposed under a fold, to be taken along by hand', async () => {
    serverSays('GET', '/documents/d-1/instructions', () => ({ status: 200, body: proposed }))
    await mount('/belege/d-1')

    const section = within(await screen.findByRole('region', { name: 'Belehrungen' }))

    expect(section.getByText('Weitere Belehrungen')).toBeTruthy()
    expect(section.getByRole('checkbox', { name: 'Hinweise zur Wartung' })).toBeTruthy()
  })

  it('shows what went out with an issued document, each as a sheet', async () => {
    serverSays('GET', '/documents/d-1/instructions', () => ({
      status: 200,
      body: { ...proposed, fixed: true, choices: [] },
    }))
    await mount('/belege/d-1', {
      documents: [document({ status: 'issued', number: 'AN-2026-0001' })],
    })

    const section = within(await screen.findByRole('region', { name: 'Belehrungen' }))

    expect(section.queryByRole('checkbox')).toBeNull()
    expect(section.getByText(/Ist mit dem Beleg hinausgegangen/)).toBeTruthy()
    expect(
      section
        .getByRole('link', { name: 'Widerrufsbelehrung als eigenes Blatt öffnen' })
        .getAttribute('href'),
    ).toBe('/documents/d-1/instructions/0/pdf')
  })

  it('says nothing for an issued document that carried none', async () => {
    serverSays('GET', '/documents/d-1/instructions', () => ({
      status: 200,
      body: { ...noInstructions, fixed: true },
    }))
    await mount('/belege/d-1', {
      documents: [document({ status: 'issued', number: 'AN-2026-0001' })],
    })

    await screen.findByRole('region', { name: 'Positionen' })

    expect(screen.queryByRole('region', { name: 'Belehrungen' })).toBeNull()
  })
})

/** What a progress invoice billed, at nineteen percent. */
function amountOf(netCents: number) {
  const taxCents = Math.round(netCents * 0.19)

  return {
    netCents,
    taxCents,
    grossCents: netCents + taxCents,
    byRate: [
      {
        rate: 'standard',
        basisPoints: 1900,
        netCents,
        taxCents,
        grossCents: netCents + taxCents,
      },
    ],
  }
}

/** A deduction as the server answers it since #189, with what came in. */
function deduction(number: string, billedNet: number, received: number, receivedOn: string | null) {
  const billed = amountOf(billedNet)

  return {
    number,
    documentDate: '2026-09-01',
    taxTreatment: 'standard',
    billed,
    received: receivedShare(billed as BilledAmount, received),
    receivedOn,
  }
}

describe('what came in on an invoice (#189)', () => {
  const progress = document({
    kind: 'progress_invoice',
    status: 'issued',
    number: 'RE-2026-0001',
    issuedAt: '2026-09-01T08:00:00.000Z',
  })

  function paymentsAre(receivedCents: number, takenOffBy: string | null = null) {
    serverSays('GET', '/documents/d-1/payments', () => ({
      status: 200,
      body: {
        payments:
          receivedCents === 0
            ? []
            : [
                {
                  id: 'p-1',
                  allocationId: 'a-1',
                  amountCents: receivedCents,
                  receivedOn: '2026-09-12',
                  paymentReceivedOn: '2026-09-12',
                  paymentCents: receivedCents,
                  fromCredit: false,
                  spread: {
                    invoices: [{ number: 'RE-2026-0001', amountCents: receivedCents }],
                    refundedCents: 0,
                    creditCents: 0,
                  },
                },
              ],
        billedCents: 57_120,
        receivedCents,
        takenOffBy,
      },
    }))
  }

  it('is listed on an issued progress invoice, with what is still open', async () => {
    paymentsAre(30_000)

    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })

    const card = within(await screen.findByRole('region', { name: 'Zahlungseingänge' }))

    expect(card.getByText(/bis zu ihrem Festschreiben eingegangen ist/)).toBeDefined()
    expect(card.getByText('Gefordert').closest('div')?.textContent).toMatch(/571,20\s€/)
    expect(card.getByText('Eingegangen').closest('div')?.textContent).toMatch(/300,00\s€/)
    expect(card.getByText('Offen').closest('div')?.textContent).toMatch(/271,20\s€/)
    expect(card.getByText(/12\.09\.2026: 300,00\s€/)).toBeDefined()
  })

  it('offers nothing to record or reverse once a final invoice takes it off (#327)', async () => {
    paymentsAre(30_000, 'RE-2026-0009')

    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })

    const card = within(await screen.findByRole('region', { name: 'Zahlungseingänge' }))

    expect(card.getByText('Abgezogen').closest('div')?.textContent).toMatch(
      /von der Schlussrechnung RE-2026-0009/,
    )
    expect(card.queryByText('Offen')).toBeNull()
    expect(card.queryByRole('button', { name: 'Eingang erfassen' })).toBeNull()
    expect(card.queryByRole('button', { name: /stornieren/ })).toBeNull()
  })

  it('is recorded in euros and cents, on the day it came in', async () => {
    paymentsAre(30_000)
    serverSays('POST', '/documents/d-1/payments', (body) => ({
      status: 201,
      body: { payment: { id: 'p-2', customerId: 'c-1', ...(body as object) } },
    }))

    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()
    const card = within(await screen.findByRole('region', { name: 'Zahlungseingänge' }))

    await person.type(card.getByLabelText('Betrag in Euro'), '100,50')
    await person.clear(card.getByLabelText('Eingegangen am'))
    await person.type(card.getByLabelText('Eingegangen am'), '2026-09-15')
    await person.click(card.getByRole('button', { name: 'Eingang erfassen' }))

    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/documents/d-1/payments')
          ?.body,
      ).toEqual({
        amountCents: 10_050,
        receivedOn: '2026-09-15',
        key: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        ),
      })
    })
  })

  it('names the day the payment came in when a set-off of its credit is reversed (#327)', async () => {
    serverSays('GET', '/documents/d-1/payments', () => ({
      status: 200,
      body: {
        payments: [
          {
            id: 'p-1',
            allocationId: 'a-2',
            amountCents: 5_000,
            receivedOn: '2026-09-20',
            paymentReceivedOn: '2026-09-01',
            paymentCents: 15_000,
            fromCredit: true,
            spread: {
              invoices: [
                { number: 'RE-2026-0000', amountCents: 10_000 },
                { number: 'RE-2026-0001', amountCents: 5_000 },
              ],
              refundedCents: 0,
              creditCents: 0,
            },
          },
        ],
        billedCents: 57_120,
        receivedCents: 5_000,
        takenOffBy: null,
      },
    }))

    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()
    const card = within(await screen.findByRole('region', { name: 'Zahlungseingänge' }))

    expect(card.getByText(/20\.09\.2026: 50,00\s€/)).toBeDefined()

    await person.click(
      card.getByRole('button', { name: /Zahlung vom 01\.09\.2026 über 150,00\s€ stornieren/ }),
    )

    const asking = await screen.findByRole('alertdialog', { name: 'Zahlung stornieren' })

    expect(within(asking).getByText(/Zahlung vom 01\.09\.2026 über 150,00\s€/)).toBeDefined()
  })

  it('is sent again exactly as it was after its answer got lost (#327)', async () => {
    paymentsAre(30_000)
    serverSays('POST', '/documents/d-1/payments', () => ({
      status: 502,
      body: { message: 'Keine Antwort' },
    }))

    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()
    const card = within(await screen.findByRole('region', { name: 'Zahlungseingänge' }))

    await person.type(card.getByLabelText('Betrag in Euro'), '100,50')
    await person.click(card.getByRole('button', { name: 'Eingang erfassen' }))

    expect(await card.findByText(/Ob die Anfrage angekommen ist, ist offen/)).toBeDefined()
    expect((card.getByLabelText('Betrag in Euro') as HTMLInputElement).disabled).toBe(true)

    serverSays('POST', '/documents/d-1/payments', (body) => ({
      status: 201,
      body: { payment: { id: 'p-2', customerId: 'c-1', ...(body as object) } },
    }))
    await person.click(card.getByRole('button', { name: 'Noch einmal senden' }))

    await waitFor(() => {
      expect(
        calls.filter((call) => call.method === 'POST' && call.path === '/documents/d-1/payments'),
      ).toHaveLength(2)
    })

    const [first, second] = calls
      .filter((call) => call.method === 'POST' && call.path === '/documents/d-1/payments')
      .map((call) => call.body)

    expect(second).toEqual(first)
  })

  it.each(['first', 'second'] as const)(
    'is asked about after the page was left while it was on its way, until the %s try is answered (#1318)',
    async (answered) => {
      const sent = () =>
        calls
          .filter((call) => call.method === 'POST' && call.path === '/documents/d-1/payments')
          .map((call) => call.body)
      const card = async () =>
        within(await screen.findByRole('region', { name: 'Zahlungseingänge' }))
      const there = () =>
        mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })
      const answering: ((answer?: { status: number; body: unknown }) => void)[] = []

      paymentsAre(30_000)
      serverSays(
        'POST',
        '/documents/d-1/payments',
        () =>
          new Promise((resolve) => {
            answering.push((answer = { status: 201, body: { payment: { id: 'p-2' } } }) => {
              resolve(answer)
            })
          }) as never,
      )
      await there()

      const person = userEvent.setup()
      const first = await card()

      await person.type(first.getByLabelText('Betrag in Euro'), '100,50')
      await person.click(first.getByRole('button', { name: 'Eingang erfassen' }))
      await waitFor(() => {
        expect(sent()).toHaveLength(1)
      })
      cleanup()
      await there()

      const next = await card()

      expect((await next.findByRole('status')).textContent).toMatch(/Zahlung über 100,50\s€/)
      expect(next.queryByLabelText('Betrag in Euro')).toBeNull()
      await person.click(next.getByRole('button', { name: 'Noch einmal senden' }))
      await waitFor(() => {
        expect(sent()).toHaveLength(2)
      })
      expect(sent()[1]).toEqual(sent()[0])

      // Written with either of them, it is settled, and the form is there again.
      answering[answered === 'first' ? 0 : 1]?.()
      expect(await next.findByLabelText('Betrag in Euro')).toBeDefined()
      expect(next.queryByRole('status')).toBeNull()
      // Whatever becomes of the other one, there is nothing left to say about it.
      answering[answered === 'first' ? 1 : 0]?.({ status: 502, body: {} })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(next.queryByRole('alert')).toBeNull()
    },
  )

  it('is neither sent again nor put aside where nothing is open on the invoice any more (#1318)', async () => {
    paymentsAre(30_000)
    serverSays('POST', '/documents/d-1/payments', () => ({ status: 502, body: {} }))
    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })

    const person = userEvent.setup()
    const card = async () => within(await screen.findByRole('region', { name: 'Zahlungseingänge' }))
    const first = await card()

    await person.type(first.getByLabelText('Betrag in Euro'), '100,50')
    await person.click(first.getByRole('button', { name: 'Eingang erfassen' }))
    await first.findByText(/Ob die Anfrage angekommen ist, ist offen/)
    cleanup()

    // It had arrived, and the invoice is paid: there is no form to go on to.
    paymentsAre(57_120)
    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })

    const paid = await card()

    expect((await paid.findByRole('status')).textContent).toMatch(/Zahlung über 100,50\s€/)
    // It may still arrive, and is then credit: entered anew, the money would be there twice.
    expect(paid.getByText(/Denselben Eingang bitte nicht neu erfassen/)).toBeDefined()
    expect(paid.getByRole('link', { name: 'Offene Posten' }).getAttribute('href')).toBe(
      '/offene-posten',
    )
    expect(paid.queryByRole('button', { name: 'Noch einmal senden' })).toBeNull()
    expect(paid.queryByRole('button', { name: 'Neue Buchung' })).toBeNull()
    // The list at the open items does either; put aside here, it would be gone there.
    expect(paid.queryByRole('button', { name: 'Erledigt' })).toBeNull()
    expect(
      calls.filter((call) => call.method === 'POST' && call.path === '/documents/d-1/payments'),
    ).toHaveLength(1)
  })

  it('tells a request still on its way from one whose answer was lost (#1318)', async () => {
    const answering: ((answer?: object) => void)[] = []

    paymentsAre(30_000)
    serverSays(
      'POST',
      '/documents/d-1/payments',
      () =>
        new Promise((resolve) => {
          answering.push((answer = { status: 502, body: {} }) => {
            resolve(answer)
          })
        }) as never,
    )
    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })

    const person = userEvent.setup()
    const card = async () => within(await screen.findByRole('region', { name: 'Zahlungseingänge' }))
    const first = await card()

    await person.type(first.getByLabelText('Betrag in Euro'), '100,50')
    await person.click(first.getByRole('button', { name: 'Eingang erfassen' }))
    await waitFor(() => {
      expect(answering).toHaveLength(1)
    })
    cleanup()
    paymentsAre(57_120)
    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })

    const paid = await card()

    expect((await paid.findByRole('status')).textContent).toContain('ist noch unterwegs')
    expect(
      paid.getByText(/Bleibt die Antwort aus, lässt er sich dort noch einmal senden/),
    ).toBeDefined()
    // Its answer lost, the card points to the list, which has it from then on.
    answering[0]?.()
    expect(await paid.findByText(/Steht sie noch nirgends, kann sie noch ankommen/)).toBeDefined()
    expect(paid.getByRole('status').textContent).toContain('kam noch keine Antwort')
  })

  it('is sent above what is open, and the rest becomes the customer’s credit (#327)', async () => {
    paymentsAre(30_000)
    serverSays('POST', '/documents/d-1/payments', (body) => ({
      status: 201,
      body: { payment: { id: 'p-2', customerId: 'c-1', ...(body as object) } },
    }))

    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()
    const card = within(await screen.findByRole('region', { name: 'Zahlungseingänge' }))

    expect(card.getByText(/wird Guthaben des Kunden/)).toBeDefined()

    await person.type(card.getByLabelText('Betrag in Euro'), '300')
    await person.click(card.getByRole('button', { name: 'Eingang erfassen' }))

    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/documents/d-1/payments')
          ?.body,
      ).toMatchObject({ amountCents: 30_000 })
    })
  })

  it('is reversed as a whole after asking, with the button beside it (#327)', async () => {
    paymentsAre(30_000)
    serverSays('POST', '/payments/p-1/reversal', () => ({
      status: 200,
      body: { id: 'p-1', reversedOn: '2026-09-20' },
    }))

    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: /Zahlung vom 12\.09\.2026 über 300,00\s€ stornieren/,
      }),
    )

    const asking = await screen.findByRole('alertdialog', { name: 'Zahlung stornieren' })

    expect(within(asking).getByText(/RE-2026-0001 mit 300,00\s€\./)).toBeDefined()
    expect(calls.some((call) => call.path === '/payments/p-1/reversal')).toBe(false)

    await person.click(within(asking).getByRole('button', { name: 'Stornieren' }))

    await waitFor(() => {
      expect(
        calls.some((call) => call.method === 'POST' && call.path === '/payments/p-1/reversal'),
      ).toBe(true)
    })
  })

  it('is not shown to a technician', async () => {
    paymentsAre(30_000)

    await mount('/belege/d-1', { documents: [progress], document_lines: [line('l-1', 1)] }, [
      'technician',
    ])

    await screen.findByRole('heading', { level: 1, name: 'Abschlagsrechnung RE-2026-0001' })

    expect(screen.queryByRole('region', { name: 'Zahlungseingänge' })).toBeNull()
    expect(calls.some((call) => call.path.endsWith('/payments'))).toBe(false)
  })

  it('is what a final invoice takes off, with what the progress invoice billed beside it', async () => {
    serverSays('GET', '/documents/d-1/deductions', () => ({
      status: 200,
      body: [
        deduction('RE-2026-0001', 48_000, 30_000, '2026-09-12'),
        deduction('RE-2026-0002', 72_000, 0, null),
      ],
    }))

    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice', predecessorDocumentId: 'd-0' })],
      document_lines: [line('l-1', 1, { quantityMilli: 1000, unitPriceCents: 360_000 })],
    })

    expect(
      await screen.findByText(
        /gestellt 571,20\s€, eingegangen bis 12\.09\.2026, netto 252,10\s€, Umsatzsteuer 47,90\s€/,
      ),
    ).toBeDefined()
    expect(screen.getByText(/gestellt 856,80\s€, nichts eingegangen/)).toBeDefined()
    // 4.284,00 € for the work, less the 300,00 € that came in.
    expect(screen.getByText('Rechnungsbetrag').nextElementSibling?.textContent).toMatch(
      /3\.984,00\s€/,
    )
  })

  it('shows the cash discount granted on a progress invoice beside what came in (#1226)', async () => {
    const paid = deduction('RE-2026-0001', 48_000, 55_978, '2026-09-08')

    serverSays('GET', '/documents/d-1/deductions', () => ({
      status: 200,
      body: [{ ...paid, discounted: amountOf(960) }],
    }))

    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice', predecessorDocumentId: 'd-0' })],
      document_lines: [line('l-1', 1, { quantityMilli: 1000, unitPriceCents: 360_000 })],
    })

    expect(await screen.findByText('Skonto auf die Abschlagsrechnung RE-2026-0001')).toBeDefined()
    expect(screen.getByText(/netto 9,60\s€, Umsatzsteuer 1,82\s€/)).toBeDefined()
    // 4.284,00 € for the work, less the 571,20 € the progress invoice billed.
    expect(screen.getByText('Rechnungsbetrag').nextElementSibling?.textContent).toMatch(
      /3\.712,80\s€/,
    )

    // Confirmed before issuing with the discount beside what came in.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Festschreiben' }))

    expect(
      within(screen.getByRole('region', { name: 'Festschreiben' })).getByRole('checkbox', {
        name: /eingegangen 559,78\s€ bis 08\.09\.2026, Skonto 11,42\s€/,
      }),
    ).toBeDefined()
  })

  it('names the discount in the confirmation also where nothing came in any more (#1226)', async () => {
    serverSays('GET', '/documents/d-1/deductions', () => ({
      status: 200,
      body: [{ ...deduction('RE-2026-0001', 48_000, 0, null), discounted: amountOf(960) }],
    }))

    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice', predecessorDocumentId: 'd-0' })],
      document_lines: [line('l-1', 1, { quantityMilli: 1000, unitPriceCents: 360_000 })],
    })
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Festschreiben' }))

    expect(
      within(screen.getByRole('region', { name: 'Festschreiben' })).getByRole('checkbox', {
        name: /nichts eingegangen, Skonto 11,42\s€/,
      }),
    ).toBeDefined()
  })

  it('is confirmed for each progress invoice before a final invoice is issued', async () => {
    serverSays('GET', '/documents/d-1/deductions', () => ({
      status: 200,
      body: [
        deduction('RE-2026-0001', 48_000, 57_120, '2026-09-12'),
        deduction('RE-2026-0002', 72_000, 0, null),
      ],
    }))
    serverSays('POST', '/documents/d-1/issue', () => {
      const issued = { ...server.row('documents', 'd-1'), status: 'issued', number: 'RE-2026-0003' }

      server.put('documents', issued)

      return { status: 201, body: issued }
    })

    await mount('/belege/d-1', {
      documents: [
        document({
          kind: 'final_invoice',
          predecessorDocumentId: 'd-0',
          serviceFrom: '2026-09-01',
          serviceUntil: '2026-09-19',
        }),
      ],
      document_lines: [line('l-1', 1, { quantityMilli: 1000, unitPriceCents: 360_000 })],
    })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Festschreiben' }))

    const issuing = within(screen.getByRole('region', { name: 'Festschreiben' }))
    const now = issuing.getByRole('button', { name: 'Jetzt festschreiben' })

    expect(now.hasAttribute('disabled')).toBe(true)

    await person.click(
      issuing.getByRole('checkbox', {
        name: /RE-2026-0001 vom 01\.09\.2026: gestellt 571,20\s€, voll eingegangen bis 12\.09\.2026/,
      }),
    )

    expect(now.hasAttribute('disabled')).toBe(true)

    await person.click(
      issuing.getByRole('checkbox', {
        name: /RE-2026-0002 vom 01\.09\.2026: gestellt 856,80\s€, nichts eingegangen/,
      }),
    )
    await person.click(now)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Schlussrechnung RE-2026-0003' }),
    ).toBeDefined()
    expect(
      calls.find((call) => call.method === 'POST' && call.path === '/documents/d-1/issue')?.body,
    ).toEqual({
      received: { 'RE-2026-0001': 57_120, 'RE-2026-0002': 0 },
      discounted: { 'RE-2026-0001': 0, 'RE-2026-0002': 0 },
    })
  })

  it('asks again for a progress invoice whose payments changed in the meantime', async () => {
    let second = deduction('RE-2026-0002', 72_000, 0, null)

    serverSays('GET', '/documents/d-1/deductions', () => ({
      status: 200,
      body: [deduction('RE-2026-0001', 48_000, 57_120, '2026-09-12'), second],
    }))
    serverSays('POST', '/documents/d-1/issue', () => {
      // Somebody recorded a payment on the second while the box was ticked.
      second = deduction('RE-2026-0002', 72_000, 20_000, '2026-09-20')

      return {
        status: 409,
        body: {
          message:
            'Die Schlussrechnung zieht ab, was auf die Abschlagsrechnungen eingegangen ist und an ' +
            'Skonto gewährt wurde. Noch nicht bestätigt ist das für RE-2026-0002.',
          confirm: 'payments',
          unconfirmed: ['RE-2026-0002'],
        },
      }
    })

    await mount('/belege/d-1', {
      documents: [document({ kind: 'final_invoice', predecessorDocumentId: 'd-0' })],
      document_lines: [line('l-1', 1, { quantityMilli: 1000, unitPriceCents: 360_000 })],
    })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Festschreiben' }))

    const issuing = within(screen.getByRole('region', { name: 'Festschreiben' }))

    for (const box of issuing.getAllByRole('checkbox')) {
      await person.click(box)
    }

    await person.click(issuing.getByRole('button', { name: 'Jetzt festschreiben' }))

    expect(
      await issuing.findByText(/Noch nicht bestätigt ist das für RE-2026-0002\./),
    ).toBeDefined()

    const changed = await issuing.findByRole('checkbox', {
      name: /RE-2026-0002 vom 01\.09\.2026: gestellt 856,80\s€, eingegangen 200,00\s€ bis 20\.09\.2026/,
    })

    expect((changed as HTMLInputElement).checked).toBe(false)
    expect(
      (issuing.getByRole('checkbox', { name: /RE-2026-0001/ }) as HTMLInputElement).checked,
    ).toBe(true)
    expect(isLocked(issuing.getByRole('button', { name: 'Jetzt festschreiben' }))).toBe(true)
  })
})

/**
 * #135: one invoice over the reports of a job, one for each day of work. The
 * reports are its sources and it is their one successor.
 */
describe('the collective invoice', () => {
  /** An issued report of the job, of one day. */
  function report(id: string, day: string, over: Row = {}): Row {
    return document({
      id,
      kind: 'time_and_material_report',
      status: 'issued',
      number: `RB-2026-000${id.slice(2)}`,
      documentDate: day,
      subject: null,
      ...over,
    })
  }

  function source(id: string, documentId: string, sourceDocumentId: string, over: Row = {}): Row {
    return {
      id,
      documentId,
      sourceDocumentId,
      position: 1,
      releasedAt: null,
      version: 1,
      deletedAt: null,
      ...over,
    }
  }

  it('is offered at the job from two open reports on, and made there', async () => {
    serverSays('POST', '/jobs/j-1/collective-invoice', () => {
      const made = document({
        id: 'd-7',
        kind: 'final_invoice',
        subject: 'Zählerschrank Lindenweg',
      })

      server.put('documents', made)

      return { status: 201, body: made }
    })

    await mount('/auftraege/j-1', {
      documents: [
        report('d-1', '2026-09-14'),
        report('d-2', '2026-09-15'),
        // Billed on its own already, so not open any more.
        report('d-3', '2026-09-16'),
        document({ id: 'd-4', kind: 'final_invoice', predecessorDocumentId: 'd-3' }),
      ],
    })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Rechnung über 2 Regieberichte' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Rechnung' })).toBeDefined()
    expect(
      calls.some((call) => call.method === 'POST' && call.path === '/jobs/j-1/collective-invoice'),
    ).toBe(true)
  })

  it('is not offered for a report that one collects already', async () => {
    await mount('/auftraege/j-1', {
      documents: [
        report('d-1', '2026-09-14'),
        report('d-2', '2026-09-15'),
        document({ id: 'd-9', kind: 'final_invoice' }),
      ],
      document_sources: [source('s-1', 'd-9', 'd-1')],
    })

    await screen.findByRole('button', { name: 'Angebot anlegen' })

    expect(screen.queryByRole('button', { name: /^Rechnung über/ })).toBeNull()
  })

  it('counts a report again once the invoice that collected it was cancelled', async () => {
    await mount('/auftraege/j-1', {
      documents: [
        report('d-1', '2026-09-14'),
        report('d-2', '2026-09-15'),
        document({ id: 'd-9', kind: 'final_invoice', status: 'cancelled', number: 'RE-2026-0009' }),
      ],
      document_sources: [
        source('s-1', 'd-9', 'd-1', { releasedAt: '2026-09-20T08:00:00.000Z' }),
        source('s-2', 'd-9', 'd-2', { position: 2, releasedAt: '2026-09-20T08:00:00.000Z' }),
      ],
    })

    expect(
      await screen.findByRole('button', { name: 'Rechnung über 2 Regieberichte' }),
    ).toBeDefined()
  })

  it('names its reports as where it came from, in its order', async () => {
    await mount('/belege/d-9', {
      documents: [
        report('d-1', '2026-09-14'),
        report('d-2', '2026-09-15'),
        document({ id: 'd-9', kind: 'final_invoice' }),
      ],
      document_sources: [
        source('s-2', 'd-9', 'd-2', { position: 2 }),
        source('s-1', 'd-9', 'd-1', { position: 1 }),
      ],
    })

    const chain = within(await screen.findByRole('region', { name: 'Belegkette' }))
    const reports = chain.getAllByRole('link', { name: /^Regiebericht RB-/ })

    expect(reports.map((link) => link.getAttribute('href'))).toEqual(['/belege/d-1', '/belege/d-2'])
  })

  it('is where the chain of a collected report goes on, instead of a second invoice', async () => {
    await mount('/belege/d-1', {
      documents: [report('d-1', '2026-09-14'), document({ id: 'd-9', kind: 'final_invoice' })],
      document_sources: [source('s-1', 'd-9', 'd-1')],
    })

    expect(await screen.findByRole('link', { name: 'Weiter bei Rechnung, Entwurf' })).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Rechnung erstellen' })).toBeNull()
  })
})

/**
 * The screen of a document after its boards "Angebot, Entwurf" and
 * "Schlussrechnung, festgeschrieben" (#219): the frame that says what it is,
 * the head as a form from the start, and the lines as boxes on a phone.
 */
describe('the document as its boards draw it (#219)', () => {
  it('frames a draft in the colour of waiting, with no number yet', async () => {
    await mount('/belege/d-1', { document_lines: [line('l-1', 1)] })

    const frame = within(await screen.findByRole('region', { name: 'Angebot, Entwurf' }))

    expect(frame.getByText(/Noch keine Nummer vergeben/)).toBeDefined()
    expect(frame.getByRole('region', { name: 'Kopf und Texte' })).toBeDefined()
    expect(frame.getByRole('region', { name: 'Positionen' })).toBeDefined()
  })

  it('frames a fixed document under its number, with when it was fixed', async () => {
    await mount('/belege/d-1', {
      documents: [
        document({
          status: 'issued',
          number: 'AN-2026-0001',
          issuedAt: '2026-09-21T08:58:00.000Z',
        }),
      ],
      document_lines: [line('l-1', 1)],
    })

    const frame = within(await screen.findByRole('region', { name: 'AN-2026-0001' }))

    expect(frame.getByText('FEST')).toBeDefined()
    expect(frame.getByText(/^Festgeschrieben 21\.09\.2026, \d\d:\d\d$/)).toBeDefined()
    expect(frame.getByRole('region', { name: 'Belegkette' })).toBeDefined()
  })

  it('names who fixed it next to the moment, as the board does (#249)', async () => {
    serverSays('GET', '/tasks/assignees', () => ({
      status: 200,
      body: [{ userId: 'u-anna', name: 'Anna Weber', active: true }],
    }))
    await mount('/belege/d-1', {
      documents: [
        document({
          status: 'issued',
          number: 'RE-2026-0001',
          issuedAt: '2026-09-21T08:58:00.000Z',
          issuedBy: 'u-anna',
        }),
      ],
      document_lines: [line('l-1', 1)],
    })

    const frame = within(await screen.findByRole('region', { name: 'RE-2026-0001' }))

    expect(
      await frame.findByText(/^Festgeschrieben 21\.09\.2026, \d\d:\d\d · Anna Weber$/),
    ).toBeDefined()
  })

  it('takes the store a delivery note is delivered from, with its head (#299)', async () => {
    await mount('/belege/d-1', {
      documents: [document({ kind: 'delivery_note', predecessorDocumentId: 'ab-1' })],
      stores: [
        { id: 's-lager', name: 'Lager Edingen', vehicle: false, version: 1, deletedAt: null },
        { id: 's-van', name: 'Transporter HD-OG 412', vehicle: true, version: 1, deletedAt: null },
      ],
    })
    const person = userEvent.setup()

    await person.selectOptions(await screen.findByLabelText('Material aus'), 's-lager')
    await person.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(valuesOf(server.operationsOn('documents').at(-1))).toMatchObject({
        storeId: 's-lager',
      })
    })
    // No prices on a delivery note, though its lines keep them.
    expect(screen.queryByText('Einzelpreis')).toBeNull()
  })

  it('offers no store on any other kind (#299)', async () => {
    await mount('/belege/d-1')

    await screen.findByLabelText('Betreff')
    expect(screen.queryByLabelText('Material aus')).toBeNull()
  })

  it('shows a signed delivery note with its receipt and where it came from (#299)', async () => {
    await mount('/belege/d-1', {
      documents: [
        document({
          id: 'ab-1',
          kind: 'order_confirmation',
          status: 'issued',
          number: 'AB-2026-0031',
        }),
        document({
          kind: 'delivery_note',
          status: 'signed',
          predecessorDocumentId: 'ab-1',
          storeId: 's-lager',
        }),
      ],
      document_signatures: [
        {
          id: 'sig-1',
          documentId: 'd-1',
          signerName: 'Thomas Brenner',
          signedAt: '2026-10-31T09:14:00.000Z',
          deviceInfo: 'Telefon Max',
          path: 'M100,300L200,120L300,280L400,100',
          version: 1,
          deletedAt: null,
        },
      ],
      stores: [
        { id: 's-lager', name: 'Lager Edingen', vehicle: false, version: 1, deletedAt: null },
      ],
    })

    expect(await screen.findByRole('heading', { name: 'Empfang' })).toBeTruthy()
    expect(screen.getByText('Empfangen von')).toBeTruthy()
    expect(screen.getByText('Lager Edingen')).toBeTruthy()
    expect(screen.getByText('mit der Unterschrift')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'AB-2026-0031' })).toBeTruthy()
  })

  it('drops what was typed into the head with "Abbrechen", and waits while nothing changed', async () => {
    await mount('/belege/d-1')
    const person = userEvent.setup()
    const subject = (await screen.findByLabelText('Betreff')) as HTMLInputElement
    const save = screen.getByRole('button', { name: 'Speichern' })

    expect(save.hasAttribute('disabled')).toBe(true)

    await person.clear(subject)
    await person.type(subject, 'Zählerschrank und Außenlicht')

    expect(save.hasAttribute('disabled')).toBe(false)

    await person.click(screen.getByRole('button', { name: 'Abbrechen' }))

    expect(subject.value).toBe('Zählerschrank erneuern')
    expect(save.hasAttribute('disabled')).toBe(true)
    expect(server.operationsOn('documents')).toHaveLength(0)
  })

  it('asks before a position goes, and then removes it through the outbox', async () => {
    await mount('/belege/d-1', {
      document_lines: [line('l-1', 1), line('l-2', 2, { designation: 'Zweite' })],
    })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: '2 entfernen' }))

    const question = within(screen.getByRole('alertdialog', { name: 'Position 2 entfernen?' }))

    expect(server.operationsOn('document_lines')).toHaveLength(0)

    await person.click(question.getByRole('button', { name: 'Entfernen' }))

    await waitFor(() => {
      expect(
        server
          .operationsOn('document_lines')
          .some((operation) => operation.kind === 'delete' && operation.recordId === 'l-2'),
      ).toBe(true)
    })
  })

  it('lists the lines as boxes on a phone, the figures under the name', async () => {
    // 390 pixels: no band from 600 on matches.
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))

    await mount('/belege/d-1', { document_lines: outlined })

    const positions = within(await screen.findByRole('region', { name: 'Positionen' }))

    expect(positions.queryByRole('table')).toBeNull()

    const boxes = within(positions.getByRole('list', { name: 'Positionen des Belegs' }))
      .getAllByRole('listitem')
      .map((box) => box.textContent ?? '')

    expect(
      boxes.some((box) => /^1\.1 Zählerschrank setzen1 Stk\. · je 1\.200,00\s€/.test(box)),
    ).toBe(true)
    expect(boxes.some((box) => /^Summe Titel 1: Zählerschrank1\.500,00\s€$/.test(box))).toBe(true)
    expect(await positions.findByRole('button', { name: '1.1 nach oben' })).toBeDefined()
    // What they add up to stays under them.
    expect(positions.getByText(/Umsatzsteuer 19 % auf 1\.680,00\s€/)).toBeDefined()
  })
})

/**
 * What has changed for a recurring invoice since it was made (#1037), the
 * boards "Dauerrechnung im Entwurf, der Vertrag hat sich geändert" and
 * "Dauerrechnung festgeschrieben, ihr Steuersatz hat sich geändert": the
 * server says what, and the office takes the values over or cancels and
 * lays the period out again.
 */
describe('what has changed for a recurring invoice (#1037)', () => {
  const recurring = (over: Row = {}) =>
    document({
      kind: 'recurring_invoice',
      jobId: null,
      subject: 'Wartung Elektroanlage Rheinstraße 12, Dezember 2026',
      serviceFrom: '2026-12-01',
      serviceUntil: '2026-12-31',
      maintenanceContractId: 'mc-1',
      ...over,
    })

  it('tells a draft which values its contract has today, and takes them over', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: {
        changes: [
          { field: 'flatCents', was: 3_900, now: 4_200 },
          { field: 'supplyOn', was: null, now: '2026-07-15' },
        ],
      },
    }))
    serverSays('POST', '/documents/d-1/recurring-refresh', () => ({
      status: 201,
      body: { applied: [] },
    }))

    await mount('/belege/d-1', {
      documents: [recurring()],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 3_900 })],
    })
    const person = userEvent.setup()

    expect(
      await screen.findByText(
        /Der Vertrag nennt heute andere Werte, als dieser Entwurf übernommen hat\. Pauschale: 42,00\s€ statt 39,00\s€\. Steuersatz: vom Tag der Wartung am 15\.07\.2026 statt vom Ende des Zeitraums\./,
      ),
    ).toBeDefined()

    await person.click(screen.getByRole('button', { name: 'Neue Werte übernehmen' }))

    await waitFor(() => {
      expect(
        calls.some(
          (call) => call.method === 'POST' && call.path === '/documents/d-1/recurring-refresh',
        ),
      ).toBe(true)
    })
  })

  it('says the values are taken over until the exchange brings them here', async () => {
    let taken = false

    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: { changes: taken ? [] : [{ field: 'flatCents', was: 3_900, now: 4_200 }] },
    }))
    // Taken over on the server, but this server never hands out the new version.
    serverSays('POST', '/documents/d-1/recurring-refresh', () => {
      taken = true

      return { status: 201, body: { applied: [{ field: 'flatCents', was: 3_900, now: 4_200 }] } }
    })

    await mount('/belege/d-1', {
      documents: [recurring()],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 3_900 })],
    })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Neue Werte übernehmen' }))

    expect(
      await screen.findByText(/^Die neuen Werte sind übernommen\. Der Entwurf zeigt sie, sobald/),
    ).toBeDefined()
  })

  it('names in the head of the draft the day its tax is of', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: { changes: [] },
    }))

    await mount('/belege/d-1', {
      documents: [recurring({ supplyOn: '2026-07-15' })],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 3_900 })],
    })

    expect(
      await screen.findByText(/^Tag der Leistung: 15\.07\.2026, Wartung\. Nach ihm richtet sich/),
    ).toBeDefined()
  })

  it('tells an issued invoice the rate it stated and the one its day has now, and lays its period out again', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: {
        changes: [
          { field: 'rate', rate: 'standard', supplyOn: '2026-11-30', was: 1900, now: 1600 },
        ],
      },
    }))
    serverSays('POST', '/documents/d-1/renewal', () => {
      const renewed = recurring({ id: 'd-3', status: 'draft', number: null })

      server.put('documents', renewed)
      server.put('documents', { ...server.row('documents', 'd-1'), status: 'cancelled' })

      return { status: 201, body: { cancellation: { id: 'd-2' }, renewed } }
    })

    await mount('/belege/d-1', {
      documents: [
        recurring({
          status: 'issued',
          number: 'RE-2026-0241',
          serviceFrom: '2026-11-01',
          serviceUntil: '2026-11-30',
          issuedTotals: frozenAt(3_900),
        }),
      ],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 3_900 })],
    })
    const person = userEvent.setup()

    expect(
      await screen.findByText(
        /Diese Rechnung weist 19\s% Umsatzsteuer aus\. Für ihren Tag der Leistung, den 30\.11\.2026, gelten nach dieser Fassung 16\s%\./,
      ),
    ).toBeDefined()

    await person.click(screen.getByRole('button', { name: 'Stornieren und neu anlegen' }))
    await person.click(screen.getByRole('button', { name: 'Jetzt stornieren und neu anlegen' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Dauerrechnung' })).toBeDefined()
    expect(calls.filter((call) => call.path === '/documents/d-1/renewal')).toHaveLength(1)
  })

  it('names at an issued invoice the end of its contract within its period and makes the correction over the rest (#1040)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: {
        changes: [],
        afterEnd: {
          endsOn: '2027-03-31',
          keptDays: 90,
          allDays: 365,
          keptCents: 11_540,
          backCents: 35_260,
          earlierCents: 10_000,
        },
      },
    }))
    serverSays('POST', '/documents/d-1/corrections', () => {
      const made = recurring({
        id: 'd-5',
        kind: 'credit_note',
        status: 'draft',
        number: null,
        predecessorDocumentId: 'd-1',
      })

      server.put('documents', made)

      return { status: 201, body: made }
    })

    await mount('/belege/d-1', {
      documents: [
        recurring({
          status: 'issued',
          number: 'RE-2027-0012',
          serviceFrom: '2027-01-01',
          serviceUntil: '2027-12-31',
          issuedTotals: frozenAt(46_800),
        }),
      ],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 })],
    })
    const person = userEvent.setup()

    expect(
      await screen.findByText(
        /^Der Vertrag endet am 31\.03\.2027, diese Rechnung berechnet den Zeitraum bis 31\.12\.2027\. Anteilig nach Tagen bleiben 90 von 365 Tagen berechnet, 115,40\s€ netto\. Die Rechnungskorrektur nimmt den Rest zurück, 352,60\s€ netto;/,
      ),
    ).toBeDefined()
    expect(
      screen.getByText(
        /Frühere Rechnungskorrekturen über 100,00\s€ netto sind nicht eingerechnet; ob sie anteilig zählen, entscheidet das Büro/,
      ),
    ).toBeDefined()

    await person.click(screen.getByRole('button', { name: 'Rechnungskorrektur über den Rest' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Rechnungskorrektur' }),
    ).toBeDefined()
    expect(calls.filter((call) => call.path === '/documents/d-1/corrections')).toEqual([
      { method: 'POST', path: '/documents/d-1/corrections', body: { afterEnd: true } },
    ])
  })

  it('stays on the invoice while the made correction is not yet on the device, and makes no second one (#1040)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: {
        changes: [],
        afterEnd: {
          endsOn: '2027-03-31',
          keptDays: 90,
          allDays: 365,
          keptCents: 11_540,
          backCents: 35_260,
        },
      },
    }))
    // Made on the server, and the exchange does not bring it.
    serverSays('POST', '/documents/d-1/corrections', () => ({
      status: 201,
      body: document({ id: 'd-6', kind: 'credit_note', status: 'draft' }),
    }))

    await mount('/belege/d-1', {
      documents: [
        recurring({
          status: 'issued',
          number: 'RE-2027-0012',
          serviceFrom: '2027-01-01',
          serviceUntil: '2027-12-31',
          issuedTotals: frozenAt(46_800),
        }),
      ],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 })],
    })
    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', { name: 'Rechnungskorrektur über den Rest' }),
    )

    expect(
      await screen.findByText(/^Die Rechnungskorrektur ist angelegt\. Sobald der Abgleich sie/),
    ).toBeDefined()
    expect(
      screen.getByRole('heading', { level: 1, name: 'Dauerrechnung RE-2027-0012' }),
    ).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Rechnungskorrektur über den Rest' })).toBeNull()

    // Without a connection the notice goes, and what was made is still said.
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })

    await waitFor(() => {
      expect(screen.queryByText(/^Der Vertrag endet am 31\.03\.2027/)).toBeNull()
    })
    expect(screen.getByText(/^Die Rechnungskorrektur ist angelegt\./)).toBeDefined()
  })

  it('opens the waiting draft of a correction instead of making a second one over the rest (#1040)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: {
        changes: [],
        afterEnd: {
          endsOn: '2027-03-31',
          keptDays: 90,
          allDays: 365,
          keptCents: 11_540,
          backCents: 35_260,
        },
      },
    }))

    serverSays('GET', '/documents/d-5/instructions', () => ({
      status: 200,
      body: { fixed: true, variant: 'none', choices: [], printed: [], gaps: [] },
    }))

    await mount('/belege/d-1', {
      documents: [
        recurring({
          status: 'issued',
          number: 'RE-2027-0012',
          serviceFrom: '2027-01-01',
          serviceUntil: '2027-12-31',
          issuedTotals: frozenAt(46_800),
        }),
        document({
          id: 'd-5',
          kind: 'credit_note',
          status: 'draft',
          predecessorDocumentId: 'd-1',
          documentDate: '2026-12-09',
        }),
      ],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 })],
    })
    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', { name: 'Entwurf der Rechnungskorrektur öffnen' }),
    )

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Rechnungskorrektur' }),
    ).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Rechnungskorrektur über den Rest' })).toBeNull()
    expect(calls.filter((call) => call.path === '/documents/d-1/corrections')).toEqual([])
  })

  const movedLater = {
    kind: 'invoice',
    settledEnd: '2027-03-31',
    settledBy: 'RE-2027-0013',
    settledKind: 'correction',
    endsOn: '2027-04-30',
    takenCents: 35_260,
    dueCents: 31_414,
    differenceCents: 3_846,
    from: '2027-04-01',
    until: '2027-04-30',
    target: { id: 'd-1', number: 'RE-2027-0012' },
  }
  const issuedRecurring = () =>
    recurring({
      status: 'issued',
      number: 'RE-2027-0012',
      serviceFrom: '2027-01-01',
      serviceUntil: '2027-12-31',
      issuedTotals: frozenAt(46_800),
    })

  it('names a later end after the correction over the rest and makes the invoice over the difference (#1239)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: { changes: [], afterEnd: null, endMoved: movedLater },
    }))
    serverSays('POST', '/documents/d-1/rebill', () => {
      const made = document({
        id: 'd-7',
        kind: 'final_invoice',
        status: 'draft',
        rebilledInvoiceId: 'd-1',
      })

      server.put('documents', made)

      return { status: 201, body: made }
    })

    await mount('/belege/d-1', {
      documents: [issuedRecurring()],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 })],
    })
    const person = userEvent.setup()

    expect(
      await screen.findByText(
        /^Zuletzt nahm die Rechnungskorrektur RE-2027-0013 den Zeitraum nach dem 31\.03\.2027 zurück; zurückgenommen sind insgesamt 352,60\s€ netto\. Der Vertrag endet jetzt am 30\.04\.2027; nach Tagen sind 314,14\s€ netto zurückzunehmen\. Die Rechnung über den Unterschied berechnet den Zeitraum 01\.04\.2027 bis 30\.04\.2027 wieder, 38,46\s€ netto;/,
      ),
    ).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Rechnungskorrektur über den Rest' })).toBeNull()

    await person.click(screen.getByRole('button', { name: 'Rechnung über den Unterschied' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Rechnung' })).toBeDefined()
    expect(calls.filter((call) => call.path === '/documents/d-1/rebill')).toHaveLength(1)
    expect(calls.filter((call) => call.path === '/documents/d-1/corrections')).toEqual([])
  })

  it('names an earlier end after the correction over the rest and makes the correction over the difference (#1239)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: {
        changes: [],
        afterEnd: null,
        endMoved: {
          ...movedLater,
          kind: 'correction',
          settledEnd: '2027-04-30',
          settledBy: 'RE-2027-0020',
          settledKind: 'invoice',
          endsOn: '2027-02-28',
          takenCents: 31_414,
          dueCents: 39_235,
          differenceCents: 7_821,
          from: '2027-03-01',
        },
      },
    }))
    serverSays('GET', '/documents/d-5/instructions', () => ({
      status: 200,
      body: { fixed: true, variant: 'none', choices: [], printed: [], gaps: [] },
    }))
    serverSays('POST', '/documents/d-1/corrections', () => {
      const made = document({
        id: 'd-5',
        kind: 'credit_note',
        status: 'draft',
        predecessorDocumentId: 'd-1',
      })

      server.put('documents', made)

      return { status: 201, body: made }
    })

    await mount('/belege/d-1', {
      documents: [issuedRecurring()],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 })],
    })
    const person = userEvent.setup()

    expect(
      await screen.findByText(
        /^Zuletzt berechnete die Rechnung RE-2027-0020 den Zeitraum bis 30\.04\.2027 wieder; zurückgenommen bleiben insgesamt 314,14\s€ netto\. Der Vertrag endet jetzt am 28\.02\.2027; nach Tagen sind 392,35\s€ netto zurückzunehmen\. Die Rechnungskorrektur über den Unterschied nimmt 78,21\s€ netto mehr zurück/,
      ),
    ).toBeDefined()

    await person.click(
      screen.getByRole('button', { name: 'Rechnungskorrektur über den Unterschied' }),
    )

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Rechnungskorrektur' }),
    ).toBeDefined()
    expect(calls.filter((call) => call.path === '/documents/d-1/corrections')).toEqual([
      { method: 'POST', path: '/documents/d-1/corrections', body: { afterEnd: true } },
    ])
  })

  it('names the invoice that billed the days again as the one a correction puts right, and opens its waiting draft (#1244)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: {
        changes: [],
        afterEnd: null,
        endMoved: {
          ...movedLater,
          kind: 'correction',
          settledEnd: '2027-04-30',
          settledBy: 'RE-2027-0020',
          settledKind: 'invoice',
          endsOn: '2027-02-28',
          takenCents: 31_414,
          dueCents: 39_235,
          target: { id: 'd-7', number: 'RE-2027-0020' },
          earlierCents: 1_000,
          restAfter: true,
        },
      },
    }))
    serverSays('GET', '/documents/d-8/instructions', () => ({
      status: 200,
      body: { fixed: true, variant: 'none', choices: [], printed: [], gaps: [] },
    }))

    await mount('/belege/d-1', {
      documents: [
        issuedRecurring(),
        document({
          id: 'd-7',
          kind: 'final_invoice',
          status: 'issued',
          number: 'RE-2027-0020',
          rebilledInvoiceId: 'd-1',
        }),
        document({
          id: 'd-8',
          kind: 'credit_note',
          status: 'draft',
          predecessorDocumentId: 'd-7',
          documentDate: '2026-12-09',
        }),
      ],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 })],
    })
    const person = userEvent.setup()

    expect(
      await screen.findByText(
        /Die Rechnungskorrektur über den Unterschied nimmt an der Rechnung RE-2027-0020, die diese Tage wieder berechnet, den Zeitraum 01\.04\.2027 bis 30\.04\.2027 zurück, 38,46\s€ netto; den Betrag kann das Büro vor dem Festschreiben ändern\. Frühere Rechnungskorrekturen dieser Rechnung über 10,00\s€ netto sind nicht eingerechnet; ob sie anteilig zählen, entscheidet das Büro am Betrag des Entwurfs\. Den Rest bis zum neuen Ende bietet der Hinweis an, sobald sie festgeschrieben ist\.$/,
      ),
    ).toBeDefined()

    await person.click(
      screen.getByRole('button', { name: 'Entwurf der Rechnungskorrektur öffnen' }),
    )

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Rechnungskorrektur' }),
    ).toBeDefined()
    expect(calls.filter((call) => call.path === '/documents/d-1/corrections')).toEqual([])
  })

  it('opens a waiting correction of any invoice that billed the days again, also when the step aims elsewhere (#1249)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: { changes: [], afterEnd: null, endMoved: movedLater },
    }))
    serverSays('GET', '/documents/d-8/instructions', () => ({
      status: 200,
      body: { fixed: true, variant: 'none', choices: [], printed: [], gaps: [] },
    }))

    await mount('/belege/d-1', {
      documents: [
        issuedRecurring(),
        document({
          id: 'd-7',
          kind: 'final_invoice',
          status: 'issued',
          number: 'RE-2027-0020',
          rebilledInvoiceId: 'd-1',
        }),
        document({
          id: 'd-8',
          kind: 'credit_note',
          status: 'draft',
          predecessorDocumentId: 'd-7',
          documentDate: '2026-12-09',
        }),
      ],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 })],
    })

    // With what the server says of the end, not before it.
    expect(
      await screen.findByText(
        /Die Rechnung über den Unterschied berechnet den Zeitraum 01\.04\.2027 bis 30\.04\.2027 wieder/,
      ),
    ).toBeDefined()
    expect(
      screen.getByRole('button', { name: 'Entwurf der Rechnungskorrektur öffnen' }),
    ).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Rechnung über den Unterschied' })).toBeNull()
  })

  it('still opens a waiting draft over the difference once nothing differs any more (#1249)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: { changes: [], afterEnd: null, endMoved: null },
    }))

    await mount('/belege/d-1', {
      documents: [
        issuedRecurring(),
        document({
          id: 'd-7',
          kind: 'final_invoice',
          status: 'draft',
          rebilledInvoiceId: 'd-1',
          documentDate: '2026-12-09',
        }),
      ],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 })],
    })

    expect(
      await screen.findByText(/^Ein Entwurf über den Unterschied nach dem Vertragsende wartet\./),
    ).toBeDefined()
    expect(screen.getByRole('button', { name: 'Entwurf der Rechnung öffnen' })).toBeDefined()
  })

  it('still opens a waiting correction over the difference at the invoice itself, but not a goodwill one (#1249)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: { changes: [], afterEnd: null, endMoved: null },
    }))

    await mount('/belege/d-1', {
      documents: [
        issuedRecurring(),
        document({
          id: 'd-5',
          kind: 'credit_note',
          status: 'draft',
          predecessorDocumentId: 'd-1',
          documentDate: '2026-12-09',
        }),
      ],
      document_lines: [
        line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 }),
        line('l-5', 1, {
          documentId: 'd-5',
          designation: 'Wartung Elektroanlage, nach dem Vertragsende am 28.02.2027',
          unit: 'flat_rate',
          unitPriceCents: -3_975,
        }),
      ],
    })

    expect(
      await screen.findByText(/^Ein Entwurf über den Unterschied nach dem Vertragsende wartet\./),
    ).toBeDefined()
    expect(
      screen.getByRole('button', { name: 'Entwurf der Rechnungskorrektur öffnen' }),
    ).toBeDefined()
  })

  it('says nothing of a waiting goodwill correction once nothing differs (#1249)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: { changes: [], afterEnd: null, endMoved: null },
    }))

    await mount('/belege/d-1', {
      documents: [
        issuedRecurring(),
        document({
          id: 'd-5',
          kind: 'credit_note',
          status: 'draft',
          predecessorDocumentId: 'd-1',
          documentDate: '2026-12-09',
        }),
      ],
      document_lines: [
        line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 }),
        line('l-5', 1, {
          documentId: 'd-5',
          designation: 'Kulanz',
          unit: 'flat_rate',
          unitPriceCents: -1_000,
        }),
      ],
    })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Dauerrechnung RE-2027-0012' }),
    ).toBeDefined()
    // Once the answer of the server is in and the screen has taken it.
    await waitFor(() => {
      expect(calls.some((call) => call.path === '/documents/d-1/recurring-check')).toBe(true)
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByText(/^Ein Entwurf über den Unterschied/)).toBeNull()
  })

  it('says nothing of a waiting goodwill correction at an invoice over the difference once nothing differs (#1249)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: { changes: [], afterEnd: null, endMoved: null },
    }))

    await mount('/belege/d-1', {
      documents: [
        issuedRecurring(),
        document({
          id: 'd-7',
          kind: 'final_invoice',
          status: 'issued',
          number: 'RE-2027-0020',
          rebilledInvoiceId: 'd-1',
        }),
        document({
          id: 'd-8',
          kind: 'credit_note',
          status: 'draft',
          predecessorDocumentId: 'd-7',
          documentDate: '2026-12-09',
        }),
      ],
      document_lines: [
        line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 }),
        line('l-8', 1, {
          documentId: 'd-8',
          designation: 'Kulanz',
          unit: 'flat_rate',
          unitPriceCents: -1_000,
        }),
      ],
    })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Dauerrechnung RE-2027-0012' }),
    ).toBeDefined()
    await waitFor(() => {
      expect(calls.some((call) => call.path === '/documents/d-1/recurring-check')).toBe(true)
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByText(/^Ein Entwurf über den Unterschied/)).toBeNull()
  })

  it('opens the waiting draft of an invoice over the difference instead of making a second one (#1239)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: { changes: [], afterEnd: null, endMoved: movedLater },
    }))
    serverSays('GET', '/documents/d-7/instructions', () => ({
      status: 200,
      body: { fixed: true, variant: 'none', choices: [], printed: [], gaps: [] },
    }))

    await mount('/belege/d-1', {
      documents: [
        issuedRecurring(),
        document({
          id: 'd-7',
          kind: 'final_invoice',
          status: 'draft',
          rebilledInvoiceId: 'd-1',
          documentDate: '2026-12-09',
        }),
      ],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 46_800 })],
    })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Entwurf der Rechnung öffnen' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Rechnung' })).toBeDefined()
    expect(calls.filter((call) => call.path === '/documents/d-1/rebill')).toEqual([])
  })

  it('stays on the invoice and says so when the exchange after laying it out again fails', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: {
        changes: [
          { field: 'rate', rate: 'standard', supplyOn: '2026-11-30', was: 1900, now: 1600 },
        ],
      },
    }))
    // Done on the server, but the exchange after it does not bring the new
    // draft here: this server never has it.
    serverSays('POST', '/documents/d-1/renewal', () => ({
      status: 201,
      body: {
        cancellation: { id: 'd-2' },
        renewed: recurring({ id: 'd-3', status: 'draft', number: null }),
      },
    }))

    const { client } = await mount('/belege/d-1', {
      documents: [
        recurring({
          status: 'issued',
          number: 'RE-2026-0241',
          serviceFrom: '2026-11-01',
          serviceUntil: '2026-11-30',
          issuedTotals: frozenAt(3_900),
        }),
      ],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 3_900 })],
    })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Stornieren und neu anlegen' }))
    await person.click(screen.getByRole('button', { name: 'Jetzt stornieren und neu anlegen' }))

    expect(
      await screen.findByText(
        /^Storniert und neu angelegt\. Den neuen Entwurf bringt der Abgleich/,
      ),
    ).toBeDefined()
    expect(screen.queryByRole('heading', { level: 1, name: 'Dauerrechnung' })).toBeNull()

    // A later exchange brings it, and with it the invoice cancelled, as the
    // server did both at once: the way to it is there all the same.
    server.put('documents', recurring({ id: 'd-3', status: 'draft', number: null }))
    server.put('documents', { ...server.row('documents', 'd-1'), status: 'cancelled' })
    await client.synchronise()

    const way = await screen.findByRole('link', { name: 'Zum neuen Entwurf' })

    expect(way.getAttribute('href')).toBe('/belege/d-3')
  })

  // The board "Dauerrechnung festgeschrieben" (#1130): laid out again from
  // the head of the page, also when nothing about it changed.
  it('lays the period of an issued invoice out again when nothing about it changed (#1130)', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: { changes: [] },
    }))
    serverSays('POST', '/documents/d-1/renewal', () => {
      const renewed = recurring({ id: 'd-3', status: 'draft', number: null })

      server.put('documents', renewed)
      server.put('documents', { ...server.row('documents', 'd-1'), status: 'cancelled' })

      return { status: 201, body: { cancellation: { id: 'd-2' }, renewed } }
    })

    await mount('/belege/d-1', {
      documents: [
        recurring({
          status: 'issued',
          number: 'RE-2026-0241',
          serviceFrom: '2026-11-01',
          serviceUntil: '2026-11-30',
          issuedTotals: frozenAt(3_900),
        }),
      ],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 3_900 })],
    })
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Stornieren und neu anlegen' }))
    expect(screen.queryByText(/Diese Rechnung weist/)).toBeNull()
    // One step at a time: the plain cancellation waits.
    expect((screen.getByRole('button', { name: 'Stornieren' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    await person.click(screen.getByRole('button', { name: 'Jetzt stornieren und neu anlegen' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Dauerrechnung' })).toBeDefined()
    expect(calls.filter((call) => call.path === '/documents/d-1/renewal')).toHaveLength(1)
  })

  it('offers to lay an issued invoice out again only to whoever issues documents', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: {
        changes: [
          { field: 'rate', rate: 'standard', supplyOn: '2026-11-30', was: 1900, now: 1600 },
        ],
      },
    }))

    await mount(
      '/belege/d-1',
      {
        documents: [
          recurring({ status: 'issued', number: 'RE-2026-0241', issuedTotals: frozenAt(3_900) }),
        ],
        document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 3_900 })],
      },
      ['technician'],
    )

    expect(await screen.findByText(/Diese Rechnung weist 19\s% Umsatzsteuer aus/)).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Stornieren und neu anlegen' })).toBeNull()
  })
})

describe('an issued recurring invoice made by hand (#1037)', () => {
  it('hears of the rate, and is cancelled at the top of the page like any invoice', async () => {
    serverSays('GET', '/documents/d-1/recurring-check', () => ({
      status: 200,
      body: {
        changes: [
          { field: 'rate', rate: 'standard', supplyOn: '2026-11-30', was: 1900, now: 1600 },
        ],
      },
    }))

    await mount('/belege/d-1', {
      documents: [
        document({
          kind: 'recurring_invoice',
          status: 'issued',
          number: 'RE-2026-0241',
          serviceFrom: '2026-11-01',
          serviceUntil: '2026-11-30',
          maintenanceContractId: null,
          issuedTotals: frozenAt(3_900),
        }),
      ],
      document_lines: [line('l-1', 1, { unit: 'flat_rate', unitPriceCents: 3_900 })],
    })

    expect(await screen.findByText(/Diese Rechnung weist 19\s% Umsatzsteuer aus/)).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Stornieren und neu anlegen' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Stornieren' })).toBeDefined()
  })
})

describe('the cash discount of an issued invoice (#329)', () => {
  const invoice = document({
    kind: 'final_invoice',
    status: 'issued',
    number: 'RE-2026-0329',
    issuedAt: '2026-09-22T08:00:00.000Z',
    // As the sync carries it: a value of JSON as text.
    issuedPaymentTerm: JSON.stringify({
      days: 14,
      dueOn: '2026-10-06',
      cashDiscounts: [
        {
          hundredths: 200,
          days: 10,
          until: '2026-10-02',
          amountCents: 2_380,
          payableCents: 116_620,
        },
      ],
    }),
  })

  function offered() {
    serverSays('GET', '/documents/d-1/payments', () => ({
      status: 200,
      body: {
        payments: [],
        billedCents: 119_000,
        receivedCents: 0,
        discountCents: 0,
        cashDiscount: { amountCents: 2_380, lastDay: '2099-12-31' },
        takenOffBy: null,
      },
    }))
  }

  it('shows in the head what the invoice froze, not what its customer has today', async () => {
    offered()
    await mount('/belege/d-1', {
      documents: [invoice],
      document_lines: [line('l-1', 1)],
      customers: [
        { ...customer, paymentTermDays: 30, cashDiscountHundredths: 300, cashDiscountDays: 5 },
      ],
    })

    const head = within(await screen.findByRole('region', { name: 'Kopf und Texte' }))

    expect(head.getByText('2 % bis 02.10.2026')).toBeDefined()
    expect(head.queryByText(/3 %/)).toBeNull()
    expect(head.getByText('06.10.2026')).toBeDefined()
    expect(head.getByText('14 Tage')).toBeDefined()
  })

  /**
   * An invoice for nothing went out without a term, and so without a
   * discount: its head offers none, not the one its customer has since.
   */
  it('offers none in the head of an invoice that went out without a term', async () => {
    offered()
    await mount('/belege/d-1', {
      documents: [{ ...invoice, issuedPaymentTerm: null, issuedTotals: frozenAt(0) }],
      document_lines: [line('l-1', 1)],
      customers: [
        { ...customer, paymentTermDays: 30, cashDiscountHundredths: 300, cashDiscountDays: 5 },
      ],
    })

    const head = within(await screen.findByRole('region', { name: 'Kopf und Texte' }))

    expect(head.getByText('Betreff')).toBeDefined()
    expect(head.queryByText('Skonto')).toBeNull()
    expect(head.queryByText(/3 %/)).toBeNull()
  })

  it('is taken at the card of the invoice, and no more than it offers', async () => {
    offered()
    serverSays('POST', '/documents/d-1/payments', (body) => ({
      status: 201,
      body: { payment: { id: 'p-9', customerId: 'c-1', ...(body as object) } },
    }))

    await mount('/belege/d-1', { documents: [invoice], document_lines: [line('l-1', 1)] })
    const person = userEvent.setup()
    const card = within(await screen.findByRole('region', { name: 'Zahlungseingänge' }))

    await person.click(card.getByRole('checkbox', { name: /Skonto 23,80\s€ abziehen/ }))
    await person.type(card.getByLabelText('Betrag in Euro'), '1000')
    await person.click(card.getByRole('button', { name: 'Eingang erfassen' }))

    expect(await card.findByText(/bietet höchstens 23,80\s€ Skonto an/)).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)

    await person.clear(card.getByLabelText('Betrag in Euro'))
    await person.type(card.getByLabelText('Betrag in Euro'), '1166,20')
    await person.click(card.getByRole('button', { name: 'Eingang erfassen' }))

    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/documents/d-1/payments')
          ?.body,
      ).toMatchObject({ amountCents: 116_620, discountCents: 2_380 })
    })
  })
})

describe('the solar duty beside a quote for a PV system (#1295)', () => {
  const site = {
    id: 's-1',
    customerId: 'c-1',
    designation: 'Wohnhaus Krüger',
    street: 'Schillerstraße 14',
    postalCode: '68526',
    city: 'Ladenburg',
    country: 'DE',
    federalState: null,
    buildingKind: null,
    version: 1,
    deletedAt: null,
  }

  it('names what the law of the site’s state asks for the occasion the office picks', async () => {
    server.put('sites', site)
    await mount('/belege/d-1', {
      documents: [document({ siteId: 's-1' })],
      document_lines: [line('l-1', 1, { designation: 'PV-Modul 450 Wp', vatRate: 'zero' })],
    })

    expect(await screen.findByText('Solarpflicht in Baden-Württemberg')).toBeTruthy()
    expect(screen.queryByText('Alle Gebäude')).toBeNull()

    await userEvent.selectOptions(screen.getByLabelText(/Anlass/), 'roof_renovation')

    expect(await screen.findByText('Alle Gebäude')).toBeTruthy()
    expect(screen.getByText('Pflicht')).toBeTruthy()
    expect(screen.getByText('Gilt ab dem 01.01.2023.')).toBeTruthy()
    expect(screen.getByText('Nachweis spätestens 12 Monate nach Fertigstellung.')).toBeTruthy()
    expect(screen.getByText('Mindestanteil: 60 % der geeigneten Dachflächen.')).toBeTruthy()
    expect(screen.getByText('§§ 23 und 35 Abs. 1 KlimaG BW, §§ 4 und 6 PVPf-VO')).toBeTruthy()
    expect(screen.queryByText('Bundesrecht')).toBeNull()
  })

  it('names the day a duty began, not the one its extent was last changed on (#1474)', async () => {
    server.put('sites', { ...site, postalCode: '40213', city: 'Düsseldorf', federalState: 'DE-NW' })
    await mount('/belege/d-1', {
      documents: [document({ siteId: 's-1' })],
      document_lines: [line('l-1', 1, { designation: 'PV-Modul 450 Wp', vatRate: 'zero' })],
    })

    await screen.findByText('Solarpflicht in Nordrhein-Westfalen')
    await userEvent.selectOptions(screen.getByLabelText(/Anlass/), 'new_parking')

    expect(await screen.findByText('Gilt ab dem 01.01.2024.')).toBeTruthy()
    expect(screen.queryByText('Gilt ab dem 19.06.2024.')).toBeNull()
    // The federal one beside it is meant for roofed car parks alone.
    expect(
      screen.getByText('Nur überdachte Parkplätze, die an ein Gebäude angrenzen.'),
    ).toBeTruthy()
  })

  it('names the federal duty as one, also in a state without a duty of its own (#1474)', async () => {
    server.put('sites', { ...site, postalCode: '99084', city: 'Erfurt' })
    await mount('/belege/d-1', {
      documents: [document({ siteId: 's-1' })],
      document_lines: [line('l-1', 1, { designation: 'PV-Modul 450 Wp', vatRate: 'zero' })],
    })

    await screen.findByText('Solarpflicht in Thüringen')
    await userEvent.selectOptions(screen.getByLabelText(/Anlass/), 'new_building')

    expect(await screen.findByText('Öffentliche Gebäude')).toBeTruthy()
    expect(screen.getByText('Bei mehr als 250 m² Nutzfläche.')).toBeTruthy()
    expect(screen.getByText('Gilt ab dem 01.01.2030.')).toBeTruthy()
    expect(screen.getAllByText('Bundesrecht')).toHaveLength(3)
    expect(screen.queryByText(/eine Frage dazu ist aber noch offen/)).toBeNull()

    await userEvent.selectOptions(screen.getByLabelText(/Anlass/), 'existing_building')

    expect(await screen.findByText(/eine Frage dazu ist aber noch offen/)).toBeTruthy()
  })

  it('stands beside an issued quote as well', async () => {
    server.put('sites', site)
    await mount('/belege/d-1', {
      documents: [document({ siteId: 's-1', status: 'issued', number: 'AN-2026-0512' })],
      document_lines: [line('l-1', 1, { designation: 'PV-Modul 450 Wp', vatRate: 'zero' })],
    })

    expect(await screen.findByText('Solarpflicht in Baden-Württemberg')).toBeTruthy()
  })

  it('has none beside a quote that is not for a PV system', async () => {
    server.put('sites', site)
    await mount('/belege/d-1', {
      documents: [document({ siteId: 's-1' })],
      document_lines: [line('l-1', 1)],
    })

    await screen.findByText('Zählerschrank setzen')
    expect(screen.queryByText(/Solarpflicht/)).toBeNull()
  })

  it('reads the rate of the lines that are still there, not of a removed one', async () => {
    server.put('sites', site)
    await mount('/belege/d-1', {
      documents: [document({ siteId: 's-1' })],
      document_lines: [
        line('l-1', 1),
        line('l-2', 2, {
          designation: 'PV-Modul',
          vatRate: 'zero',
          deletedAt: '2026-09-21T08:00:00.000Z',
        }),
      ],
    })

    await screen.findByText('Zählerschrank setzen')
    expect(screen.queryByText(/Solarpflicht/)).toBeNull()
  })

  it('finds the site through the installation, whose kind says it is a PV system', async () => {
    server.put('sites', site)
    server.put('installations', {
      id: 'i-1',
      customerId: 'c-1',
      siteId: 's-1',
      kind: 'pv_system',
      designation: 'PV-Anlage Dach',
      version: 1,
      deletedAt: null,
    })
    await mount('/belege/d-1', {
      documents: [document({ installationId: 'i-1' })],
      document_lines: [line('l-1', 1)],
    })

    expect(await screen.findByText('Solarpflicht in Baden-Württemberg')).toBeTruthy()
  })

  it('has none beside a quote for a storage whose installation was removed', async () => {
    server.put('sites', site)
    server.put('installations', {
      id: 'i-1',
      customerId: 'c-1',
      siteId: 's-1',
      kind: 'battery',
      designation: 'Speicher Keller',
      version: 2,
      deletedAt: '2026-09-21T08:00:00.000Z',
    })
    await mount('/belege/d-1', {
      documents: [document({ siteId: 's-1', installationId: 'i-1' })],
      document_lines: [line('l-1', 1, { designation: 'Speicher 10 kWh', vatRate: 'zero' })],
    })

    await screen.findByText('Speicher 10 kWh')
    expect(screen.queryByText(/Solarpflicht/)).toBeNull()
  })

  it('has none while the installation of the quote is not on this device', async () => {
    server.put('sites', site)
    await mount('/belege/d-1', {
      documents: [document({ siteId: 's-1', installationId: 'i-unknown' })],
      document_lines: [line('l-1', 1, { designation: 'Speicher 10 kWh', vatRate: 'zero' })],
    })

    await screen.findByText('Speicher 10 kWh')
    expect(screen.queryByText(/Solarpflicht/)).toBeNull()
  })

  it('has none beside an order confirmation, though it is for a PV system', async () => {
    server.put('sites', site)
    await mount('/belege/d-1', {
      documents: [document({ siteId: 's-1', kind: 'order_confirmation' })],
      document_lines: [line('l-1', 1, { designation: 'PV-Modul 450 Wp', vatRate: 'zero' })],
    })

    await screen.findByText('PV-Modul 450 Wp')
    expect(screen.queryByText(/Solarpflicht/)).toBeNull()
  })

  it('names both versions of a duty with the end of the older one (#1315)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      server.put('sites', { ...site, postalCode: '24103', city: 'Kiel' })
      await mount('/belege/d-1', {
        documents: [document({ siteId: 's-1', documentDate: '2026-03-01' })],
        document_lines: [line('l-1', 1, { designation: 'PV-Modul 450 Wp', vatRate: 'zero' })],
      })

      await screen.findByText('Solarpflicht in Schleswig-Holstein')
      await userEvent.selectOptions(screen.getByLabelText(/Anlass/), 'new_parking')

      expect(await screen.findByText('Gilt vom 29.03.2025 bis zum 28.03.2026.')).toBeTruthy()
      expect(screen.getByText('Bei mehr als 100 Stellplätzen.')).toBeTruthy()
      expect(screen.getByText('Gilt ab dem 29.03.2026.')).toBeTruthy()
      expect(screen.getByText('Bei mehr als 70 Stellplätzen.')).toBeTruthy()
      expect(errors.mock.calls.some((call) => String(call[0]).includes('same key'))).toBe(false)
    } finally {
      errors.mockRestore()
    }
  })

  it('has none beside a quote for a site abroad, where the law of the states does not hold', async () => {
    server.put('sites', { ...site, country: 'AT', postalCode: '6020', city: 'Innsbruck' })
    await mount('/belege/d-1', {
      documents: [document({ siteId: 's-1' })],
      document_lines: [line('l-1', 1, { designation: 'PV-Modul 450 Wp', vatRate: 'zero' })],
    })

    await screen.findByText('PV-Modul 450 Wp')
    expect(screen.queryByText(/Solarpflicht/)).toBeNull()
  })

  it('says so where the postal code of the site does not tell the state', async () => {
    server.put('sites', { ...site, postalCode: null })
    await mount('/belege/d-1', {
      documents: [document({ siteId: 's-1' })],
      document_lines: [line('l-1', 1, { designation: 'PV-Modul 450 Wp', vatRate: 'zero' })],
    })

    expect(await screen.findByText(/das sagt seine Postleitzahl\s+nicht/)).toBeTruthy()
  })
})
