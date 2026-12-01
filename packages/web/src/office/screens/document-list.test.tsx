import 'fake-indexeddb/auto'

import { SyncProvider, openLocalStore } from '@opengewerk/platform-web/sync'
import { TestServer } from '@opengewerk/platform-web/testing'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SyncClient } from '../../sync/client.js'
import { DocumentList } from './document-list.js'
import { aTenantChoice } from '../../session/test-tenants.js'

/**
 * The list of all documents, which the office did not have until #219: a
 * document was only found through its job or its customer.
 */

let server: TestServer
let counter = 0
let answers: Map<string, unknown>

/** Mounts the list, with what the cache of payments held before if given. */
async function mount(openBefore?: unknown) {
  const client = await SyncClient.start({
    store: await openLocalStore(`belege${String((counter += 1))}`),
    transport: server,
    writer: server,
    deviceId: 'office-computer',
    entities: ['customers', 'documents', 'document_lines'],
    onSignedOut: () => {},
  })

  await client.synchronise()

  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/belege', component: DocumentList }),
      createRoute({
        getParentRoute: () => root,
        path: '/belege/$documentId',
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/belege'] }),
  })

  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  if (openBefore !== undefined) {
    queries.setQueryData(['payments', 'open'], openBefore)
  }

  render(
    <QueryClientProvider client={queries}>
      <SyncProvider client={client}>
        <RouterProvider router={router} />
      </SyncProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  server = new TestServer()
  server.put('customers', { id: 'c-1', name: 'Familie Berg', kind: 'private', version: 1 })
  server.put('documents', {
    id: 'd-1',
    customerId: 'c-1',
    kind: 'final_invoice',
    status: 'issued',
    number: 'RE-2026-0231',
    documentDate: '2026-09-19',
    subject: 'Zählerschrank erneuern',
    version: 1,
  })
  server.put('documents', {
    id: 'd-2',
    customerId: 'c-1',
    kind: 'quote',
    status: 'draft',
    number: null,
    documentDate: '2026-09-20',
    subject: 'Wallbox in der Garage',
    version: 1,
  })

  // The office, which reads payments, and one invoice with something open.
  answers = new Map<string, unknown>([
    [
      '/api/auth/get-session',
      {
        user: { id: 'u-1', email: 'buero@nord.example.de', name: 'Britta Büro' },
        session: { activeTenantId: 't-1' },
      },
    ],
    ['/auth/tenants', [aTenantChoice(['office'])]],
    ['/payments/open', [{ documentId: 'd-1', billedCents: 41_876, receivedCents: 20_000 }]],
  ])

  vi.stubGlobal('fetch', (path: string) =>
    Promise.resolve(
      new Response(JSON.stringify(answers.get(path) ?? {}), {
        status: answers.has(path) ? 200 : 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the list of documents', () => {
  it('lists every document with its number, a draft as one without', async () => {
    await mount()

    const table = await screen.findByRole('table', { name: 'Alle Belege des Betriebs' })
    const invoice = within(table).getByRole('link', { name: 'RE-2026-0231' }).closest('tr')
    const quote = within(table).getByRole('link', { name: 'ohne Nummer' }).closest('tr')

    expect(invoice?.textContent).toContain('Rechnung')
    expect(invoice?.textContent).toContain('Festgeschrieben')
    expect(quote?.textContent).toContain('Angebot')
    expect(quote?.textContent).toContain('Entwurf')
  })

  it('narrows to the drafts, and to the invoices with something still open', async () => {
    await mount()
    const user = userEvent.setup()

    const table = await screen.findByRole('table', { name: 'Alle Belege des Betriebs' })

    await user.click(screen.getByRole('button', { name: 'Entwürfe' }))
    expect(within(table).queryByRole('link', { name: 'RE-2026-0231' })).toBeNull()

    // "Offen" comes with the answer of the server, what came in not being on
    // the device.
    await user.click(await screen.findByRole('button', { name: 'Offen' }))
    await waitFor(() => {
      expect(within(table).getByRole('link', { name: 'RE-2026-0231' })).toBeDefined()
    })
    expect(within(table).queryByRole('link', { name: 'ohne Nummer' })).toBeNull()
  })

  it('offers no "Offen" from the cache to whoever may no longer read payments', async () => {
    answers.set('/auth/tenants', [aTenantChoice(['office'], { rights: ['document.read'] })])
    await mount([{ documentId: 'd-1', billedCents: 41_876, receivedCents: 20_000 }])

    await screen.findByRole('table', { name: 'Alle Belege des Betriebs' })
    await screen.findByRole('button', { name: 'Entwürfe' })

    expect(screen.queryByRole('button', { name: 'Offen' })).toBeNull()
  })

  it('shows an issued document with the gross amount it froze, a draft with the one of its lines (#1035)', async () => {
    // Its line comes to 1.071,00 by the rules of this version; it went out at 1.190,00.
    server.put('documents', {
      id: 'd-3',
      customerId: 'c-1',
      kind: 'final_invoice',
      status: 'issued',
      number: 'RE-2026-0232',
      documentDate: '2026-09-21',
      subject: 'Unterverteilung erneuern',
      taxTreatment: 'standard',
      issuedTotals: JSON.stringify({
        netCents: 100_000,
        taxCents: 19_000,
        grossCents: 119_000,
        byRate: [
          {
            rate: 'standard',
            basisPoints: 1900,
            netCents: 100_000,
            taxCents: 19_000,
            grossCents: 119_000,
          },
        ],
        taxNote: null,
      }),
      version: 1,
    })
    for (const [id, documentId, netCents] of [
      ['l-3', 'd-3', 90_000],
      ['l-2', 'd-2', 50_000],
    ] as const) {
      server.put('document_lines', {
        id,
        documentId,
        kind: 'item',
        position: 1,
        designation: 'Arbeit',
        quantityMilli: 1000,
        unit: 'piece',
        unitPriceCents: netCents,
        netCents,
        vatRate: 'standard',
        version: 1,
      })
    }

    await mount()

    const table = await screen.findByRole('table', { name: 'Alle Belege des Betriebs' })
    const issued = within(table).getByRole('link', { name: 'RE-2026-0232' }).closest('tr')
    const quote = within(table).getByRole('link', { name: 'ohne Nummer' }).closest('tr')

    await waitFor(() => {
      expect(issued?.textContent).toContain('1.190,00')
    })
    expect(issued?.textContent).not.toContain('1.071,00')
    expect(quote?.textContent).toContain('595,00')
  })
})
