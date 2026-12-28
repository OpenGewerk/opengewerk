import 'fake-indexeddb/auto'

import { addDays, addMonths, type IsoDate, type RecordState } from '@opengewerk/domain'
import { date, today } from '@opengewerk/platform-web/format'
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
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { aTenantChoice } from '../../session/test-tenants.js'
import { SyncClient } from '../../sync/client.js'
import { ContractsCard } from './contract-card.js'
import {
  EditMaintenanceContractScreen,
  MaintenanceContractList,
  MaintenanceContractScreen,
  NewMaintenanceContractScreen,
} from './maintenance-contracts.js'

/**
 * Maintenance contracts in the office (#294): the list, a contract with its
 * term and the notice, a new one out of an issued quote with what it takes
 * over and the note of § 309 Nr. 9 BGB for a consumer, and the card at a
 * customer, a site and an installation.
 */

let server: TestServer
let counter = 0
let roles: readonly string[] = ['office']
const posted: { path: string; body: unknown }[] = []
const asked: string[] = []
/** What a contract is answered with instead, where the server does not give it. */
let refuses: number | null = null
/** Whether what is sent comes through and its answer does not. */
let losesAnswers = false
const on = today() as IsoDate
// Begun eleven months ago with a first term of two years: the end is thirteen months away.
const startsOn = addMonths(on, -11)
const firstEnd = addDays(addMonths(startsOn, 24), -1)

const contract = {
  id: 'wv-1',
  tenantId: 't-1',
  number: 'WV-2026-0003',
  designation: 'Wartung Elektroanlage Rheinstraße 12',
  customerId: 'c-1',
  siteId: 's-1',
  quoteId: 'q-1',
  installationIds: ['i-1'],
  services: 'Sichtprüfung der Verteiler\nAuslöseprüfung der Fehlerstrom-Schutzeinrichtungen',
  startsOn,
  firstVisitOn: startsOn,
  intervalMonths: 6,
  termMonths: 24,
  renewal: 'fixed',
  renewalMonths: 12,
  noticeMonths: 3,
  priceKind: 'flat',
  flatCents: 48_000,
  paymentRhythm: 'visit',
  issueByItself: false,
  cancelledOn: null,
  endsOn: null,
  createdAt: '2026-01-01T08:00:00Z',
  updatedAt: '2026-01-01T08:00:00Z',
}

// The same contract paid by the month, issued by itself from the second invoice on (#295).
const monthly = {
  ...contract,
  id: 'wv-2',
  paymentRhythm: 'monthly',
  flatCents: 3_900,
  issueByItself: true,
  createdAt: `${startsOn}T08:00:00Z`,
}
const billedFrom = addMonths(on, -1)

const rows: Readonly<Record<string, RecordState[]>> = {
  customers: [
    { id: 'c-1', kind: 'property_management', name: 'Hausverwaltung Süd GmbH', isBusiness: true },
    { id: 'c-2', kind: 'private', name: 'Familie Weber', isBusiness: false },
  ],
  sites: [
    { id: 's-1', customerId: 'c-1', designation: 'Rheinstraße 12' },
    { id: 's-2', customerId: 'c-2', designation: 'Birkenweg 7' },
  ],
  installations: [
    { id: 'i-1', siteId: 's-1', kind: 'meter_cabinet', designation: 'Zählerschrank, Keller' },
    { id: 'p-1', siteId: 's-2', kind: 'pv_system', designation: 'PV-Anlage Dach' },
    { id: 'p-2', siteId: 's-2', kind: 'battery', designation: 'Speicher Keller' },
  ],
  documents: [
    {
      id: 'q-1',
      customerId: 'c-1',
      siteId: 's-1',
      kind: 'quote',
      status: 'issued',
      number: 'AN-2025-0298',
      documentDate: '2025-12-12',
      subject: 'Wartung Elektroanlage',
    },
    {
      id: 'q-2',
      customerId: 'c-2',
      siteId: 's-2',
      kind: 'quote',
      status: 'issued',
      number: 'AN-2026-0436',
      documentDate: '2026-10-28',
      subject: 'Wartung PV-Anlage',
    },
    {
      id: 'r-1',
      customerId: 'c-1',
      siteId: 's-1',
      kind: 'recurring_invoice',
      status: 'issued',
      number: 'RE-2026-0241',
      documentDate: billedFrom,
      serviceFrom: billedFrom,
      serviceUntil: addDays(on, -1),
      maintenanceContractId: 'wv-2',
    },
  ],
  document_lines: [
    {
      id: 'l-1',
      documentId: 'q-2',
      kind: 'item',
      position: 1,
      designation: 'Sichtprüfung der Module',
      netCents: 0,
    },
    {
      id: 'l-2',
      documentId: 'q-2',
      kind: 'item',
      position: 2,
      designation: 'Wartung PV-Anlage, je Wartung',
      netCents: 18_900,
    },
  ],
  jobs: [
    {
      id: 'j-1',
      customerId: 'c-1',
      siteId: 's-1',
      kind: 'service',
      status: 'completed',
      number: 'AU-2026-0161',
      designation: 'Wartung Elektroanlage Rheinstraße 12',
      maintenanceContractId: 'wv-1',
      maintenanceDueOn: startsOn,
    },
  ],
}

async function mount(path: string) {
  for (const [entity, list] of Object.entries(rows)) {
    for (const row of list) {
      server.put(entity, row)
    }
  }

  const client = await SyncClient.start({
    store: await openLocalStore(`office-contracts${String((counter += 1))}`),
    transport: server,
    writer: server,
    deviceId: 'office',
    entities: ['customers', 'sites', 'installations', 'documents', 'document_lines', 'jobs'],
    onSignedOut: () => {},
  })

  await client.synchronise()

  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/wartungsvertraege',
        component: MaintenanceContractList,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/wartungsvertraege/neu/$quoteId',
        component: NewMaintenanceContractScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/wartungsvertraege/$contractId',
        component: MaintenanceContractScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/wartungsvertraege/$contractId/bearbeiten',
        component: EditMaintenanceContractScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/karte',
        component: () => (
          <ContractsCard filter={{ installationId: 'i-1' }} title="Wartungsvertrag" />
        ),
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })

  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  render(
    <QueryClientProvider client={queries}>
      <SyncProvider client={client}>
        <RouterProvider router={router} />
      </SyncProvider>
    </QueryClientProvider>,
  )

  return { client, router, queries }
}

beforeEach(() => {
  server = new TestServer()
  posted.length = 0
  asked.length = 0
  refuses = null
  losesAnswers = false
  roles = ['office']

  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    asked.push(path)
    const answer = (status: number, body: unknown) =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      )

    if (path === '/api/auth/get-session') {
      return answer(200, {
        user: { id: 'u-1', email: 'buero@nord.example.de', name: 'Jonas Brandt' },
        session: { activeTenantId: 't-1' },
      })
    }

    if (path === '/auth/tenants') {
      return answer(200, [aTenantChoice([...roles])])
    }

    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>

      posted.push({ path, body })

      return losesAnswers
        ? Promise.reject(new TypeError('Failed to fetch'))
        : answer(200, { ...contract, ...body })
    }

    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>

      posted.push({ path, body })

      return answer(
        201,
        path.endsWith('/notice')
          ? { ...contract, cancelledOn: on, endsOn: firstEnd }
          : { ...contract, ...body, id: 'wv-9' },
      )
    }

    if (path === '/maintenance-contracts' || path === '/maintenance-contracts?installationId=i-1') {
      return answer(200, [contract])
    }

    if (path === '/maintenance-contracts?quoteId=q-2') {
      return answer(200, [])
    }

    if (path === '/maintenance-contracts/wv-1') {
      return refuses === null
        ? answer(200, contract)
        : answer(refuses, { message: 'Gerade nicht.' })
    }

    if (path === '/maintenance-contracts/wv-2') {
      return answer(200, monthly)
    }

    return answer(404, {})
  })
})

afterEach(() => {
  // The library behind the queries remembers it past one test.
  window.dispatchEvent(new Event('online'))
  vi.unstubAllGlobals()
})

describe('the maintenance contracts of the office (#294)', () => {
  it('lists each with its customer, interval, next maintenance and where it stands', async () => {
    await mount('/wartungsvertraege')

    const row = (await screen.findByText('WV-2026-0003')).closest('tr') as HTMLElement

    expect(within(row).getByText('Hausverwaltung Süd GmbH')).toBeTruthy()
    expect(within(row).getByText('alle 6 Monate')).toBeTruthy()
    expect(within(row).getByText(date(addMonths(startsOn, 12)))).toBeTruthy()
    expect(within(row).getByText(`Läuft bis ${date(firstEnd)}`)).toBeTruthy()
  })

  it('shows a contract with its services, its maintenances and the last day for a notice', async () => {
    await mount('/wartungsvertraege/wv-1')

    expect(
      await screen.findByText('Auslöseprüfung der Fehlerstrom-Schutzeinrichtungen'),
    ).toBeTruthy()
    expect(screen.getByRole('link', { name: 'AU-2026-0161' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Zählerschrank, Keller' })).toBeTruthy()
    expect(screen.getByText('480,00 € netto je Wartung, Pauschale')).toBeTruthy()
    expect(screen.getByText(date(addDays(addMonths(addDays(firstEnd, 1), -3), -1)))).toBeTruthy()
  })

  it('takes a notice on the day it came and says when the contract ends', async () => {
    const user = userEvent.setup()
    await mount('/wartungsvertraege/wv-1')

    await user.click(await screen.findByRole('button', { name: 'Kündigen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Wartungsvertrag kündigen' })

    expect(within(dialog).getByText(`Endet am ${date(firstEnd)}.`)).toBeTruthy()

    await user.click(within(dialog).getByRole('button', { name: 'Kündigen' }))

    expect(posted).toEqual([
      { path: '/maintenance-contracts/wv-1/notice', body: { receivedOn: on } },
    ])
  })

  it('names in the notice the issued recurring invoices that bill past the new end (#1040)', async () => {
    const past = addDays(firstEnd, 1)
    const beyond = (id: string, number: string, extra: Record<string, unknown> = {}) => ({
      id,
      customerId: 'c-1',
      siteId: 's-1',
      kind: 'recurring_invoice',
      status: 'issued',
      number,
      documentDate: past,
      serviceFrom: addMonths(past, -1),
      serviceUntil: past,
      maintenanceContractId: 'wv-2',
      ...extra,
    })

    server.put('documents', beyond('r-7', 'RE-2027-0007'))
    // A correction about something else, a discount say, takes back nothing of the rest.
    server.put('documents', {
      id: 'k-7',
      customerId: 'c-1',
      kind: 'credit_note',
      status: 'issued',
      number: 'RK-2026-0009',
      documentDate: addDays(on, -1),
      predecessorDocumentId: 'r-7',
    })
    // Put right by an issued Rechnungskorrektur, cancelled, or still a draft: not named.
    server.put('documents', beyond('r-8', 'RE-2027-0008'))
    server.put('documents', {
      id: 'k-8',
      customerId: 'c-1',
      kind: 'credit_note',
      status: 'issued',
      number: 'RK-2027-0001',
      documentDate: on,
      predecessorDocumentId: 'r-8',
    })
    // It is the one over the rest: its line names the end.
    server.put('document_lines', {
      id: 'kl-8',
      documentId: 'k-8',
      kind: 'item',
      position: 1,
      designation: `Wartung Elektroanlage, nach dem Vertragsende am ${date(firstEnd)}`,
      netCents: -10_000,
    })
    server.put('documents', beyond('r-9', 'RE-2027-0009', { status: 'cancelled' }))
    server.put('documents', beyond('r-10', 'RE-2027-0010', { status: 'draft', number: null }))

    const user = userEvent.setup()
    await mount('/wartungsvertraege/wv-2')

    await user.click(await screen.findByRole('button', { name: 'Kündigen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Wartungsvertrag kündigen' })

    expect(dialog.textContent).toContain(
      `Die Dauerrechnung RE-2027-0007 berechnet den Zeitraum bis ${date(past)}.`,
    )
    expect(dialog.textContent).not.toContain('RE-2027-0008')
    expect(dialog.textContent).not.toContain('RE-2027-0009')
    expect(dialog.textContent).not.toContain('RE-2026-0241')
  })

  it('offers no notice and no change to a technician', async () => {
    roles = ['technician']
    await mount('/wartungsvertraege/wv-1')

    await screen.findByText('Auslöseprüfung der Fehlerstrom-Schutzeinrichtungen')
    // The rights come with the businesses of the person; before they are here
    // nobody may do anything, so the check waits for them.
    await waitFor(() => {
      expect(asked).toContain('/auth/tenants')
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    expect(screen.queryByRole('button', { name: 'Kündigen' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Bearbeiten' })).toBeNull()
  })

  it('makes a new one out of a quote with its lines and total, and names § 309 Nr. 9 BGB for a consumer', async () => {
    const user = userEvent.setup()
    await mount('/wartungsvertraege/neu/q-2')

    const designation = await screen.findByLabelText(/Bezeichnung/)

    expect((designation as HTMLInputElement).value).toBe('Wartung PV-Anlage')
    expect((screen.getByLabelText('Enthaltene Leistungen') as HTMLTextAreaElement).value).toBe(
      'Sichtprüfung der Module\nWartung PV-Anlage, je Wartung',
    )
    expect(
      (screen.getByLabelText('Pauschale netto je Wartung in Euro') as HTMLInputElement).value,
    ).toBe('189,00')
    expect(screen.queryByRole('note')).toBeNull()

    const term = screen.getByLabelText(/Laufzeit in Monaten/)

    await user.clear(term)
    await user.type(term, '36')

    expect(screen.getByRole('note').textContent).toContain(
      'eine Laufzeit über 24 Monate (Buchst. a)',
    )

    await user.click(screen.getByRole('checkbox', { name: /^PV-Anlage Dach/ }))
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    expect(posted[0]).toMatchObject({
      path: '/maintenance-contracts',
      body: {
        quoteId: 'q-2',
        designation: 'Wartung PV-Anlage',
        installationIds: ['p-1'],
        termMonths: 36,
        renewal: 'indefinite',
        noticeMonths: 1,
        priceKind: 'flat',
        flatCents: 18_900,
      },
    })
  })

  it('bills a contract by the month with an invoice per month, the next one still to come', async () => {
    await mount('/wartungsvertraege/wv-2')

    const invoices = await screen.findByRole('table', { name: 'Die Rechnungen der Zeiträume' })

    expect(within(invoices).getByRole('link', { name: 'RE-2026-0241' })).toBeTruthy()
    expect(within(invoices).getByText('noch nicht angelegt')).toBeTruthy()
    expect(
      screen.getByText('monatlich, zu Beginn des Monats; ab der zweiten Rechnung ohne Zutun'),
    ).toBeTruthy()
    expect(screen.getByText('39,00 € netto je Monat, Pauschale')).toBeTruthy()
    // Earlier where its deadline has a lead (#1051).
    expect(
      screen.getByText(
        /oder früher, wenn die Frist „Rechnung eines Wartungsvertrags“ einen Vorlauf hat/,
      ),
    ).toBeTruthy()
  })

  it('names a cancelled invoice so, beside the draft that lays its period out again (#1037)', async () => {
    server.put('documents', {
      id: 'r-0',
      customerId: 'c-1',
      siteId: 's-1',
      kind: 'recurring_invoice',
      status: 'cancelled',
      number: 'RE-2026-0240',
      documentDate: billedFrom,
      serviceFrom: billedFrom,
      serviceUntil: addDays(on, -1),
      maintenanceContractId: 'wv-2',
    })
    await mount('/wartungsvertraege/wv-2')

    const invoices = await screen.findByRole('table', { name: 'Die Rechnungen der Zeiträume' })
    const cancelled = within(invoices).getByRole('link', { name: 'RE-2026-0240' }).closest('tr')
    const issued = within(invoices).getByRole('link', { name: 'RE-2026-0241' }).closest('tr')

    expect(cancelled?.textContent).toContain('Storniert')
    expect(cancelled?.textContent).not.toContain('Festgeschrieben')
    expect(issued?.textContent).toContain('Festgeschrieben')
  })

  it('takes a rhythm and the wish to issue by itself, only with a flat price', async () => {
    const user = userEvent.setup()
    await mount('/wartungsvertraege/neu/q-2')

    await user.selectOptions(await screen.findByLabelText('Abrechnung'), 'monthly')

    expect(screen.queryByRole('radio', { name: /Nach Aufwand/ })).toBeNull()
    expect(screen.getByText(/einen Vorlauf hat, entsteht eine Dauerrechnung über ihn/)).toBeTruthy()

    await user.click(
      screen.getByRole('checkbox', { name: /Ab der zweiten Rechnung ohne Zutun festschreiben/ }),
    )
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    expect(posted[0]).toMatchObject({
      body: { paymentRhythm: 'monthly', issueByItself: true, priceKind: 'flat', flatCents: 18_900 },
    })
  })

  /**
   * The board "Wartungsvertrag bearbeiten, Abrechnung je Zeitraum" (#1037):
   * which day decides the rate of the recurring invoices, the maintenance
   * unless the office says the flat price pays for a running service.
   */
  it('takes the day whose rate the recurring invoices take, the maintenance unless told otherwise', async () => {
    const user = userEvent.setup()
    await mount('/wartungsvertraege/neu/q-2')

    await user.selectOptions(await screen.findByLabelText('Abrechnung'), 'monthly')

    const day = screen.getByLabelText('Steuersatz der Dauerrechnungen')

    expect((day as HTMLSelectElement).value).toBe('visit')

    await user.selectOptions(day, 'period_end')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    expect(posted[0]).toMatchObject({ body: { paymentRhythm: 'monthly', rateDay: 'period_end' } })
  })

  it('keeps what is typed where the server is out of reach, and sends only that (#1429)', async () => {
    const user = userEvent.setup()
    const { queries } = await mount('/wartungsvertraege/wv-1/bearbeiten')
    const name = () => screen.findByLabelText<HTMLInputElement>(/^Bezeichnung/)

    await user.clear(await name())
    await user.type(await name(), 'Wartung')
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(await screen.findByText(/Hier steht, was zuletzt geladen wurde/)).toBeTruthy()
    expect((await name()).value).toBe('Wartung')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Speichern' }).disabled).toBe(true)
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    refuses = 503
    await act(() => queries.invalidateQueries())
    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()
    expect((await name()).value).toBe('Wartung')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    // The page it goes back to shows it, though it does not come anew.
    expect(await screen.findByRole('heading', { name: 'Wartung' })).toBeTruthy()
    expect(posted).toEqual([
      { path: '/maintenance-contracts/wv-1', body: { designation: 'Wartung' } },
    ])
  })

  it('sends together what only holds together (#1429)', async () => {
    const user = userEvent.setup()

    await mount('/wartungsvertraege/wv-1/bearbeiten')
    await user.selectOptions(await screen.findByLabelText('Abrechnung'), 'monthly')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(posted.map(({ body }) => body)).toEqual([
        { paymentRhythm: 'monthly', issueByItself: false, priceKind: 'flat', flatCents: 48_000 },
      ])
    })
  })

  it('sends a price set back after an answer that got lost, with what goes along (#1431)', async () => {
    const user = userEvent.setup()

    await mount('/wartungsvertraege/wv-1/bearbeiten')

    const price = await screen.findByLabelText<HTMLInputElement>(/^Pauschale netto/)
    const before = price.value
    const saves = async (euros: string) => {
      await user.clear(price)
      await user.type(price, euros)
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
    }
    const sent = { priceKind: 'flat', paymentRhythm: 'visit', issueByItself: false }

    losesAnswers = true
    await saves('500')
    expect(await screen.findByRole('alert')).toBeTruthy()
    losesAnswers = false
    await saves(before)
    await waitFor(() => {
      expect(posted.map(({ body }) => body)).toEqual([
        { ...sent, flatCents: 50_000 },
        { ...sent, flatCents: 48_000 },
      ])
    })
  })

  it('is not called gone where it only did not come, only where it is (#1429)', async () => {
    refuses = 503

    const { queries } = await mount('/wartungsvertraege/wv-1')

    expect(await screen.findByText('Der Wartungsvertrag ließ sich nicht laden.')).toBeTruthy()
    refuses = null
    await act(() => queries.invalidateQueries())
    expect(await screen.findByRole('heading', { name: contract.designation })).toBeTruthy()
    refuses = 404
    await act(() => queries.invalidateQueries())
    expect(await screen.findByText('Diesen Wartungsvertrag gibt es nicht mehr.')).toBeTruthy()
  })

  it('shows a notice at once where reading it anew failed (#1429)', async () => {
    const user = userEvent.setup()

    await mount('/wartungsvertraege/wv-1')
    await user.click(await screen.findByRole('button', { name: 'Kündigen' }))

    const dialog = within(await screen.findByRole('dialog'))

    refuses = 503
    await user.click(dialog.getByRole('button', { name: /Kündigung eintragen|Eintragen|Kündigen/ }))
    expect(await screen.findByRole('button', { name: 'Kündigung zurücknehmen' })).toBeTruthy()
  })

  it('shows the contracts of an installation in its card', async () => {
    await mount('/karte')

    expect(
      await screen.findByRole('link', {
        name: 'WV-2026-0003 Wartung Elektroanlage Rheinstraße 12',
      }),
    ).toBeTruthy()
    expect(
      screen.getByText(`alle 6 Monate, nächste am ${date(addMonths(startsOn, 12))}`),
    ).toBeTruthy()
  })
})
