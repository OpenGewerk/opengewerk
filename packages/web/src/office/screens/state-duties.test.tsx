import 'fake-indexeddb/auto'

import type { RecordState, RoleKey } from '@opengewerk/domain'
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
import { render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { aTenantChoice } from '../../session/test-tenants.js'
import { SyncClient } from '../../sync/client.js'
import { SiteScreen } from './sites.js'

/**
 * The inspections of a state's ordinance at a site in the office (#1293),
 * after the boards of the site with the law of its state, taking a duty
 * over, with and without an interval, and choosing the state: the state from the
 * postal code, the kind of building, the smoke alarms of the state, what is
 * taken over with its next day and what the ordinance suggests, which only
 * the office takes over.
 */

let server: TestServer
let counter = 0
let roles: RoleKey[]
let calls: { key: string; body: unknown }[]
let duties: unknown[]
let failDuties: boolean
let holdPosts: boolean
let refusePosts: boolean

const market: RecordState = {
  id: 's-1',
  customerId: 'c-1',
  designation: 'Markt Lindenthal',
  street: 'Dürener Straße',
  houseNumber: '200',
  postalCode: '50931',
  city: 'Köln',
  country: 'DE',
  federalState: null,
  buildingKind: 'retail',
}

const electrical = {
  id: 'd-1',
  siteId: 's-1',
  installationId: 'i-1',
  installation: 'Hauptverteilung, Keller',
  state: 'DE-NW',
  ruleKey: 'technical_installations',
  ruleValidFrom: '2019-01-01',
  buildingKind: 'retail',
  systemKind: 'electrical_installation',
  intervalMonths: 72,
  intervalFromOrdinance: true,
  inspector: 'certified_expert',
  recurringBySkilledPerson: false,
  // Not what the package says today.
  systemNote: 'nur Anlagen im Verkaufsraum',
  retentionYears: 6,
  source: '§§ 1 und 2 PrüfVO NRW',
  law: 'Prüfverordnung NRW',
  lastInspectedOn: '2022-03-14',
  takenOverOn: '2026-12-01',
  dueOn: '2028-03-14',
}

function answer(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  )
}

async function mount(site: RecordState = market) {
  server.put('customers', { id: 'c-1', kind: 'business', name: 'Lindenthaler Einzelhandel GmbH' })
  server.put('sites', site)
  server.put('installations', {
    id: 'i-1',
    siteId: 's-1',
    kind: 'meter_cabinet',
    designation: 'Hauptverteilung, Keller',
  })

  const client = await SyncClient.start({
    store: await openLocalStore(`office-state-duties${String((counter += 1))}`),
    transport: server,
    writer: server,
    deviceId: 'office-computer',
    entities: ['customers', 'sites', 'installations', 'jobs'],
    onSignedOut: () => {},
  })

  await client.synchronise()

  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/objekte/$siteId', component: SiteScreen }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/objekte/s-1'] }),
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

  await screen.findByRole('heading', { name: String(site['designation']) })

  return client
}

function dutiesCard() {
  return screen.findByRole('region', { name: 'Prüfpflichten des Landes' })
}

function posted() {
  return calls.filter((call) => call.key === 'POST /sites/s-1/state-duties')
}

beforeEach(() => {
  server = new TestServer()
  roles = ['office']
  calls = []
  duties = [electrical]
  failDuties = false
  holdPosts = false
  refusePosts = false
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: /min-width:\s*(37\.5|64)rem/.test(query),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${path}`

    calls.push({
      key,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    })

    if (key === 'GET /api/auth/get-session') {
      return answer({
        user: { id: 'u-1', email: 'britta@nord.example.de', name: 'Britta Büro' },
        session: { activeTenantId: 't-1' },
      })
    }

    if (key === 'GET /auth/tenants') {
      return answer([aTenantChoice(roles)])
    }

    if (key === 'GET /sites/s-1/state-duties') {
      return failDuties ? answer({ message: 'Der Server antwortet nicht.' }, 500) : answer(duties)
    }

    if (key === 'POST /sites/s-1/state-duties') {
      if (refusePosts) {
        return answer({ message: 'Diese Prüfpflicht ist am Objekt schon übernommen.' }, 409)
      }

      return holdPosts ? new Promise<Response>(() => {}) : answer({ ...electrical, id: 'd-2' }, 201)
    }

    if (key.startsWith('DELETE /sites/s-1/state-duties/')) {
      duties = []

      return Promise.resolve(new Response(null, { status: 204 }))
    }

    if (key.startsWith('PATCH /sites/s-1/state-duties/')) {
      const sent = JSON.parse(String(init?.body)) as { lastInspectedOn?: string }
      const changed = { ...electrical, lastInspectedOn: sent.lastInspectedOn, dueOn: '2032-12-16' }

      duties = [changed]

      return answer(changed)
    }

    return answer({}, 404)
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the state and the kind of building at a site', () => {
  it('shows the state from the postal code, the kind and the smoke alarms of the state', async () => {
    await mount()

    expect(await screen.findByText('Nordrhein-Westfalen · aus der Postleitzahl')).toBeTruthy()
    expect(screen.getAllByText('Verkaufsstätte').length).toBeGreaterThan(0)

    const alarms = await screen.findByRole('region', {
      name: 'Rauchwarnmelder in Nordrhein-Westfalen',
    })

    expect(within(alarms).getByText('Keine Pflicht außerhalb von Wohnungen')).toBeTruthy()
    expect(within(alarms).getByText(/BauO NRW/)).toBeTruthy()
  })

  it('shows the state the office chose without the postal code beside it', async () => {
    await mount({ ...market, federalState: 'DE-RP' })

    expect(await screen.findByText('Rheinland-Pfalz')).toBeTruthy()
    expect(screen.queryByText(/aus der Postleitzahl/)).toBeNull()
  })

  it('says when the postal code names no state, and suggests nothing', async () => {
    duties = []
    await mount({ ...market, postalCode: null })

    const card = await dutiesCard()

    expect(within(card).getByText(/Wähle das Bundesland beim Objekt/)).toBeTruthy()
    expect(within(card).queryByRole('button', { name: 'Übernehmen' })).toBeNull()
  })

  it('sends the state and the kind the office chose', async () => {
    duties = []
    const patch = vi.spyOn(server, 'patch').mockResolvedValue({})

    await mount({ ...market, buildingKind: null, version: 1, deletedAt: null })
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Bearbeiten' }))

    const state = screen.getByLabelText<HTMLSelectElement>('Bundesland')

    expect(state.selectedOptions[0]?.textContent).toBe('Aus der Postleitzahl: Nordrhein-Westfalen')

    await user.selectOptions(state, 'DE-RP')
    await user.selectOptions(screen.getByLabelText('Gebäudeart'), 'assembly')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await vi.waitFor(() => {
      expect(patch.mock.calls.map((call) => call[2])).toEqual([
        { federalState: 'DE-RP', buildingKind: 'assembly' },
      ])
    })
  })

  it('sends a kind set back after the answer got lost (#1522)', async () => {
    duties = []
    const patch = vi
      .spyOn(server, 'patch')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({})

    await mount({ ...market, buildingKind: null, version: 1, deletedAt: null })
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Bearbeiten' }))

    const kind = screen.getByLabelText<HTMLSelectElement>('Gebäudeart')
    const before = kind.value

    await user.selectOptions(kind, 'assembly')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('alert')
    await user.selectOptions(kind, before)
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await vi.waitFor(() => {
      expect(patch.mock.calls.map((call) => call[2])).toEqual([
        { buildingKind: 'assembly' },
        { buildingKind: null },
      ])
    })
  })

  it('shows nothing of the law of the states for a site abroad', async () => {
    duties = []
    // A German postal code, so that only the country keeps the law away.
    await mount({ ...market, country: 'AT', postalCode: '50931' })
    await vi.waitFor(() => {
      expect(calls.some((call) => call.key === 'GET /sites/s-1/state-duties')).toBe(true)
    })
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(screen.queryByRole('region', { name: 'Prüfpflichten des Landes' })).toBeNull()
    expect(screen.queryByText(/Rauchwarnmelder/)).toBeNull()
    // The kind stays stored, and neither the header nor the facts name it.
    expect(screen.queryByText('Verkaufsstätte')).toBeNull()
  })

  it('still shows a duty taken over before the site moved abroad, to change or remove', async () => {
    await mount({ ...market, country: 'AT', postalCode: '1010' })
    const card = await dutiesCard()

    expect(await within(card).findByText('Elektrische Anlagen')).toBeTruthy()
    expect(
      within(card).getByRole('button', { name: 'Elektrische Anlagen bearbeiten' }),
    ).toBeTruthy()
  })

  it('says the duties failed to load rather than that the state is open', async () => {
    failDuties = true
    await mount({ ...market, postalCode: null })

    expect(await screen.findByText(/lassen sich gerade nicht laden/)).toBeTruthy()
    expect(screen.queryByText(/Wähle das Bundesland beim Objekt/)).toBeNull()
  })
})

describe('the inspections of the state at a site', () => {
  it('shows what is taken over with its next day, and what the ordinance suggests beside it', async () => {
    await mount()
    const card = await dutiesCard()

    expect(await within(card).findByText('Elektrische Anlagen')).toBeTruthy()
    expect(within(card).getByText('14.03.2028')).toBeTruthy()
    // Checked a second time at its source, so nothing says otherwise.
    expect(within(card).queryByText('Eine Frage ist noch offen')).toBeNull()
    expect(within(card).getAllByRole('button', { name: 'Übernehmen' })).toHaveLength(6)

    await userEvent
      .setup()
      .click(within(card).getByRole('button', { name: /weitere Anlagen der Verordnung anzeigen/ }))

    // Twelve more of the ordinance; what is taken over is not suggested again.
    expect(within(card).getAllByRole('button', { name: 'Übernehmen' })).toHaveLength(12)
    expect(within(card).getByText('Brandmeldeanlagen')).toBeTruthy()
    expect(within(card).getAllByText('Elektrische Anlagen')).toHaveLength(1)
  })

  it('sends what the office takes over, with the installation and the last inspection, and no interval of its own', async () => {
    await mount()
    const card = await dutiesCard()
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole('button', { name: /weitere Anlagen der Verordnung anzeigen/ }),
    )

    const row = within(card).getByText('Brandmeldeanlagen').closest('li')

    expect(row).not.toBeNull()
    await user.click(within(row as HTMLElement).getByRole('button', { name: 'Übernehmen' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Prüfpflicht übernehmen: Brandmeldeanlagen',
    })

    await user.selectOptions(within(dialog).getByLabelText('Anlage'), 'i-1')
    await user.type(within(dialog).getByLabelText('Letzte Prüfung'), '2024-06-18')

    expect(within(dialog).getByLabelText<HTMLInputElement>('Nächste Prüfung').value).toBe(
      '18.06.2027',
    )

    await user.click(within(dialog).getByRole('button', { name: 'Übernehmen' }))

    expect(posted().map((call) => call.body)).toEqual([
      {
        ruleKey: 'technical_installations',
        systemKind: 'fire_alarm',
        state: 'DE-NW',
        ruleValidFrom: '2019-01-01',
        buildingKind: 'retail',
        systemNote: null,
        installationId: 'i-1',
        lastInspectedOn: '2024-06-18',
        intervalMonths: null,
      },
    ])
  })

  it('takes a duty over once more for a further installation, while one is left (#1304)', async () => {
    server.put('installations', {
      id: 'i-2',
      siteId: 's-1',
      kind: 'meter_cabinet',
      designation: 'Unterverteilung, Lager',
    })
    await mount()

    const card = await dutiesCard()
    const user = userEvent.setup()
    const further = 'Elektrische Anlagen für eine weitere Anlage übernehmen'

    await user.click(await within(card).findByRole('button', { name: further }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Für eine weitere Anlage übernehmen: Elektrische Anlagen',
    })
    const installation = within(dialog).getByLabelText(/^Anlage/)

    // Only what has no such duty yet, and one of them has to be named.
    expect(
      within(installation)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Bitte wählen', 'Unterverteilung, Lager'])
    expect(within(dialog).getByText(/Schon übernommen für Hauptverteilung, Keller\./)).toBeTruthy()
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Übernehmen' }).disabled,
    ).toBe(true)

    await user.selectOptions(installation, 'i-2')
    await user.type(within(dialog).getByLabelText('Letzte Prüfung'), '2025-02-20')
    duties = [
      electrical,
      { ...electrical, id: 'd-2', installationId: 'i-2', installation: 'Unterverteilung, Lager' },
    ]
    await user.click(within(dialog).getByRole('button', { name: 'Übernehmen' }))

    expect(posted().map((call) => call.body)).toEqual([
      expect.objectContaining({
        systemKind: 'electrical_installation',
        installationId: 'i-2',
        lastInspectedOn: '2025-02-20',
        further: true,
      }),
    ])
    // Both have it now: nothing is left to take over, and each says whose it is.
    expect(
      await within(card).findByRole('button', {
        name: 'Elektrische Anlagen, Unterverteilung, Lager bearbeiten',
      }),
    ).toBeTruthy()
    expect(within(card).queryByRole('button', { name: further })).toBeNull()
  })

  it('offers no further installation where the site has none left', async () => {
    await mount()

    expect(
      await within(await dutiesCard()).findByRole('button', {
        name: 'Elektrische Anlagen bearbeiten',
      }),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: /für eine weitere Anlage/ })).toBeNull()
  })

  it('asks the interval in Bavaria, where the ordinance names none, and sends it', async () => {
    duties = []
    await mount({ ...market, postalCode: '80331', buildingKind: 'school' })
    const card = await dutiesCard()
    const user = userEvent.setup()

    // Three entries of the ordinance, two of them from the same place.
    expect(within(card).getByText(/^Bayern · /).textContent).toMatch(
      / · §§ 1 und 2 SPrüfV · § 2 Abs\. 4 SPrüfV$/,
    )
    expect(
      within(card)
        .getByText(/^Bayern · /)
        .textContent?.split('§§ 1 und 2 SPrüfV'),
    ).toHaveLength(2)

    await user.click(
      within(card).getByRole('button', { name: /weitere Anlagen der Verordnung anzeigen/ }),
    )

    const row = within(card).getByText('Blitzschutzanlagen').closest('li')

    await user.click(within(row as HTMLElement).getByRole('button', { name: 'Übernehmen' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Prüfpflicht übernehmen: Blitzschutzanlagen',
    })
    const take = within(dialog).getByRole('button', { name: 'Übernehmen' })

    expect(within(dialog).getByText('Nennt die Verordnung nicht')).toBeTruthy()
    expect((take as HTMLButtonElement).disabled).toBe(true)

    await user.type(within(dialog).getByLabelText(/^Frist/), '48')
    await user.selectOptions(within(dialog).getByLabelText('Anlage'), 'i-1')
    expect(within(dialog).getByLabelText<HTMLInputElement>('Nächste Prüfung').value).toBe('Sofort')
    await user.click(take)

    expect(posted().map((call) => call.body)).toEqual([
      {
        ruleKey: 'safety_installations',
        systemKind: 'lightning_protection',
        state: 'DE-BY',
        ruleValidFrom: '2018-09-01',
        buildingKind: 'school',
        systemNote: null,
        installationId: 'i-1',
        lastInspectedOn: null,
        intervalMonths: 48,
      },
    ])
  })

  it('tells the two duties for risers in Bavaria apart, taken over and suggested (#1410)', async () => {
    const riser = {
      ...electrical,
      state: 'DE-BY',
      buildingKind: 'school',
      systemKind: 'manual_extinguishing',
      installationId: null,
      installation: null,
    }
    const wet = 'Nichtselbsttätige Feuerlöschanlagen mit nassen Steigleitungen'
    const dry = 'Nichtselbsttätige Feuerlöschanlagen mit trockenen Steigleitungen'

    duties = [
      { ...riser, id: 'd-wet', ruleKey: 'wet_risers' },
      // From before the two were apart: which riser it has nobody said.
      { ...riser, id: 'd-unsaid', ruleKey: 'safety_installations' },
    ]
    await mount({ ...market, postalCode: '80331', buildingKind: 'school' })
    const card = await dutiesCard()
    const user = userEvent.setup()

    expect(await within(card).findByRole('button', { name: `${wet} bearbeiten` })).toBeTruthy()
    expect(
      within(card).getByRole('button', { name: 'Nichtselbsttätige Feuerlöschanlagen bearbeiten' }),
    ).toBeTruthy()

    await user.click(
      within(card).getByRole('button', { name: /weitere Anlagen der Verordnung anzeigen/ }),
    )

    const suggested = within(card).getByText(dry).closest('li')

    await user.click(within(suggested as HTMLElement).getByRole('button', { name: 'Übernehmen' }))

    const dialog = await screen.findByRole('dialog', { name: `Prüfpflicht übernehmen: ${dry}` })
    const note = 'nur Anlagen mit trockenen Steigleitungen, soweit bauordnungsrechtlich verlangt'

    // What it shows goes along, for the server to hold against the package.
    expect(within(dialog).getByText(note, { exact: false })).toBeTruthy()
    await user.type(within(dialog).getByLabelText(/^Frist/), '24')
    await user.click(within(dialog).getByRole('button', { name: 'Übernehmen' }))
    expect(posted().map((call) => call.body)).toEqual([
      expect.objectContaining({ ruleKey: 'dry_risers', systemNote: note }),
    ])
  })

  it('sends a duty once while its answer is outstanding', async () => {
    holdPosts = true
    await mount()
    const card = await dutiesCard()
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole('button', { name: /weitere Anlagen der Verordnung anzeigen/ }),
    )
    const row = within(card).getByText('Brandmeldeanlagen').closest('li')
    await user.click(within(row as HTMLElement).getByRole('button', { name: 'Übernehmen' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Prüfpflicht übernehmen: Brandmeldeanlagen',
    })
    const take = within(dialog).getByRole('button', { name: 'Übernehmen' })

    await user.click(take)
    await user.click(take)

    expect(posted()).toHaveLength(1)
    expect(take.getAttribute('aria-disabled')).toBe('true')
  })

  it('says why a taking over failed, and lets the office try again', async () => {
    refusePosts = true
    await mount()
    const card = await dutiesCard()
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole('button', { name: /weitere Anlagen der Verordnung anzeigen/ }),
    )
    const row = within(card).getByText('Brandmeldeanlagen').closest('li')
    await user.click(within(row as HTMLElement).getByRole('button', { name: 'Übernehmen' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Prüfpflicht übernehmen: Brandmeldeanlagen',
    })
    const take = within(dialog).getByRole('button', { name: 'Übernehmen' })

    await user.click(take)

    expect(await within(dialog).findByText(/schon übernommen/)).toBeTruthy()
    expect(take.getAttribute('aria-disabled')).not.toBe('true')
    await user.click(take)
    expect(posted()).toHaveLength(2)
  })

  it('removes a duty taken over once the office confirms it', async () => {
    await mount()
    const card = await dutiesCard()
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole('button', { name: 'Elektrische Anlagen bearbeiten' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Prüfpflicht bearbeiten: Elektrische Anlagen',
    })

    await user.click(within(dialog).getByRole('button', { name: 'Entfernen' }))
    expect(calls.filter((call) => call.key.startsWith('DELETE'))).toEqual([])

    const confirm = await screen.findByRole('alertdialog', { name: 'Prüfpflicht entfernen?' })
    await user.click(within(confirm).getByRole('button', { name: 'Entfernen' }))

    await vi.waitFor(() => {
      expect(calls.filter((call) => call.key.startsWith('DELETE')).map((call) => call.key)).toEqual(
        ['DELETE /sites/s-1/state-duties/d-1'],
      )
      expect(screen.queryByRole('button', { name: 'Elektrische Anlagen bearbeiten' })).toBeNull()
    })
  })

  it('moves a duty taken over with a new last inspection', async () => {
    await mount()
    const card = await dutiesCard()
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole('button', { name: 'Elektrische Anlagen bearbeiten' }),
    )

    const dialog = await screen.findByRole('dialog', {
      name: 'Prüfpflicht bearbeiten: Elektrische Anlagen',
    })

    // What the ordinance added when the duty was taken over (#1308).
    expect(within(dialog).getByText('nur Anlagen im Verkaufsraum')).toBeTruthy()
    expect(within(dialog).queryByText(/dem Krankenhausbetrieb dienenden/)).toBeNull()

    const last = within(dialog).getByLabelText('Letzte Prüfung')

    await user.clear(last)
    await user.type(last, '2024-06-18')
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }))

    expect(
      calls
        .filter((call) => call.key === 'PATCH /sites/s-1/state-duties/d-1')
        .map((call) => call.body),
    ).toEqual([{ lastInspectedOn: '2024-06-18' }])
    // The dialog closes, and the card shows the next day the server answered.
    expect(
      await within(await dutiesCard()).findByText((content) => content.includes('16.12.2032')),
    ).toBeTruthy()
    expect(
      screen.queryByRole('dialog', { name: 'Prüfpflicht bearbeiten: Elektrische Anlagen' }),
    ).toBeNull()
  })

  it.each([
    // Nobody answered: it may have come through, and the next inspection would go by it.
    [502, [{ lastInspectedOn: '2024-06-18' }, { lastInspectedOn: '2022-03-14' }]],
    // Refused, nothing changed, and the day set back is no change.
    [400, [{ lastInspectedOn: '2024-06-18' }]],
  ])('sends a day set back only after a %i left open what stands (#1522)', async (status, sent) => {
    const through = globalThis.fetch
    let refusing = true

    await mount()
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const answered = await through(path, init)

      return refusing && init?.method === 'PATCH'
        ? answer({ message: 'Gerade nicht.' }, status)
        : answered
    })

    const user = userEvent.setup()

    await user.click(
      await within(await dutiesCard()).findByRole('button', {
        name: 'Elektrische Anlagen bearbeiten',
      }),
    )

    const dialog = await screen.findByRole('dialog')
    const last = within(dialog).getByLabelText('Letzte Prüfung')
    const save = async (day: string) => {
      await user.clear(last)
      await user.type(last, day)
      await user.click(within(dialog).getByRole('button', { name: 'Speichern' }))
    }

    await save('2024-06-18')
    await within(dialog).findByRole('alert')
    refusing = false
    await save('2022-03-14')
    await vi.waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(calls.filter((call) => call.key.startsWith('PATCH')).map((call) => call.body)).toEqual(
      sent,
    )
  })

  it('says how long the reports are kept at a suggestion asked under the rule for every building', async () => {
    roles = ['technician']
    duties = []
    // Berlin asks every building, for the installations building law requires.
    await mount({ ...market, postalCode: '10115', buildingKind: null })
    const card = await dutiesCard()

    expect(
      (await within(card).findAllByText('Berichte fünf Jahre aufbewahren')).length,
    ).toBeGreaterThan(0)
  })

  it('offers the technician neither taking over nor changing, only what is there', async () => {
    roles = ['technician']
    await mount()
    const card = await dutiesCard()

    expect(await within(card).findByText('Elektrische Anlagen')).toBeTruthy()
    expect(within(card).queryByRole('button', { name: 'Übernehmen' })).toBeNull()
    expect(
      within(card).queryByRole('button', { name: 'Elektrische Anlagen bearbeiten' }),
    ).toBeNull()
  })
})
