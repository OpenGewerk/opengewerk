import 'fake-indexeddb/auto'

import { addDays, type IsoDate, type RecordState } from '@opengewerk/domain'
import { today } from '@opengewerk/platform-web/format'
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
import { act, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { aTenantChoice } from '../../session/test-tenants.js'
import { SyncClient } from '../../sync/client.js'
import { asGridOperatorLink } from './grid-documents.js'
import {
  asGridOperator,
  GridOperatorList,
  GridOperatorScreen,
  NewGridOperatorScreen,
  registrationState,
} from './grid-operators.js'
import { InstallationScreen } from './installations.js'

/**
 * The grid operators in the office (#306): their list with the state of the
 * entry of the business, their form, the card with the papers at a PV system
 * and at a wallbox of its own, and the grid operator in the form of an
 * installation.
 */

let server: TestServer
let counter = 0
const posted: { path: string; body: unknown }[] = []

const soon = addDays(today(), 30)
const operators = [
  {
    id: 'g-1',
    name: 'Stadtwerke Neckartal Netze GmbH',
    portalUrl: 'https://netzportal.neckartal-netze.de',
    requirements: null,
    contactName: null,
    contactEmail: null,
    contactPhone: null,
    registrationNumber: 'IV-2023-0417',
    registeredUntil: soon,
    responsibleElectrician: 'Moritz Kohm',
    installations: 1,
  },
  {
    id: 'g-2',
    name: 'Netze Bergstraße GmbH',
    portalUrl: null,
    requirements: null,
    contactName: null,
    contactEmail: null,
    contactPhone: null,
    registrationNumber: 'NB-77',
    registeredUntil: '2020-12-31',
    responsibleElectrician: null,
    installations: 0,
  },
  {
    id: 'g-3',
    name: 'Netz ohne Eintragung',
    portalUrl: null,
    requirements: null,
    contactName: null,
    contactEmail: null,
    contactPhone: null,
    registrationNumber: null,
    registeredUntil: null,
    responsibleElectrician: null,
    installations: 0,
  },
]

const rows: Readonly<Record<string, RecordState[]>> = {
  customers: [{ id: 'c-1', kind: 'private', name: 'Familie Weber' }],
  sites: [{ id: 's-1', customerId: 'c-1', designation: 'Wohnhaus' }],
  installations: [
    {
      id: 'i-1',
      siteId: 's-1',
      kind: 'pv_system',
      designation: 'PV-Anlage Dach',
      gridOperatorId: 'g-1',
      gridOperatorReference: 'SNN-2026-04711',
    },
    { id: 'w-1', siteId: 's-1', kind: 'wallbox', designation: 'Wallbox Hof' },
    { id: 'b-1', siteId: 's-1', kind: 'battery', designation: 'Speicher', pvSystemId: 'i-1' },
  ],
}

async function mount(path: string) {
  for (const [entity, list] of Object.entries(rows)) {
    for (const row of list) {
      server.put(entity, row)
    }
  }

  const client = await SyncClient.start({
    store: await openLocalStore(`office-grid-operators${String((counter += 1))}`),
    transport: server,
    writer: server,
    deviceId: 'office',
    entities: [
      'customers',
      'sites',
      'installations',
      'jobs',
      'inverters',
      'pv_strings',
      'pv_modules',
    ],
    onSignedOut: () => {},
  })

  await client.synchronise()

  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/anlagen/$installationId',
        component: InstallationScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/netzbetreiber',
        component: GridOperatorList,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/netzbetreiber/neu',
        component: NewGridOperatorScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/netzbetreiber/$gridOperatorId',
        component: GridOperatorScreen,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })

  render(
    <QueryClientProvider client={queries}>
      <SyncProvider client={client}>
        <RouterProvider router={router} />
      </SyncProvider>
    </QueryClientProvider>,
  )

  return { client, router, queries }
}

/** The answer to one entry, where it is not the entry. */
let refusedWith: number | null = null
/** What somebody else changed of the entry since. */
let since: Record<string, unknown> = {}
/** Until when the answer to a save is on its way. */
let saving: Promise<void> = Promise.resolve()
/** Until when the answer to a reading takes. */
let reading: Promise<void> = Promise.resolve()

beforeEach(() => {
  server = new TestServer()
  refusedWith = null
  since = {}
  saving = Promise.resolve()
  reading = Promise.resolve()
  posted.length = 0

  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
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
      return answer(200, [aTenantChoice(['office'])])
    }

    if (path === '/grid-operators' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>

      posted.push({ path, body })

      return answer(201, { ...operators[2], ...body, id: 'g-9', installations: 0 })
    }

    if (path === '/grid-operators') {
      return answer(200, operators)
    }

    if (path === '/grid-operators/g-1') {
      if (refusedWith !== null) {
        return answer(refusedWith, { message: 'Nein.' })
      }

      if (init?.method === 'PATCH') {
        since = JSON.parse(String(init.body)) as Record<string, unknown>

        const stored = { ...operators[0], ...since, updatedAt: '2026-10-01T10:00:00.000Z' }

        return saving.then(() => answer(200, stored))
      }

      const stands = { ...operators[0], ...since, named: [] }

      return reading.then(() => answer(200, stands))
    }

    if (path === '/installations/i-1/grid-operator') {
      return answer(200, {
        operator: { id: 'g-1', name: operators[0]?.name, portalUrl: operators[0]?.portalUrl },
        reference: 'SNN-2026-04711',
      })
    }

    if (path === '/installations/w-1/grid-operator') {
      return answer(200, { operator: null, reference: null })
    }

    if (path.endsWith('/handovers')) {
      return answer(200, [])
    }

    return answer(404, {})
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the card of the grid operator at an installation (#306)', () => {
  it('names the grid operator of a PV system and leads to its papers and the help for the register', async () => {
    await mount('/anlagen/i-1')

    const card = await screen.findByRole('region', {
      name: 'Netzbetreiber und Marktstammdatenregister',
    })

    expect(await within(card).findByText('Kennung SNN-2026-04711')).toBeTruthy()
    expect(within(card).getByRole('link', { name: 'Anmeldung' }).getAttribute('href')).toBe(
      '/installations/i-1/grid-application',
    )
    expect(within(card).getByRole('link', { name: 'Fertigmeldung' }).getAttribute('href')).toBe(
      '/installations/i-1/grid-completion',
    )
    expect(
      within(card)
        .getByRole('link', { name: 'Ausfüllhilfe Marktstammdatenregister' })
        .getAttribute('href'),
    ).toBe('/installations/i-1/market-register')
    expect(within(card).getByRole('link', { name: 'Portal öffnen' }).getAttribute('href')).toBe(
      'https://netzportal.neckartal-netze.de',
    )
  })

  it('asks for a grid operator at a wallbox that names none, and offers it no help for the register', async () => {
    await mount('/anlagen/w-1')

    const card = await screen.findByRole('region', {
      name: 'Netzbetreiber und Marktstammdatenregister',
    })

    expect(await within(card).findByText(/Noch kein Netzbetreiber/)).toBeTruthy()
    expect(within(card).queryByRole('link', { name: 'Anmeldung' })).toBeNull()
    expect(
      within(card).queryByRole('link', { name: 'Ausfüllhilfe Marktstammdatenregister' }),
    ).toBeNull()
  })

  it('stands not at a battery that belongs to a PV system', async () => {
    await mount('/anlagen/b-1')

    expect(await screen.findByRole('heading', { name: 'Speicher' })).toBeTruthy()
    expect(
      screen.queryByRole('region', { name: 'Netzbetreiber und Marktstammdatenregister' }),
    ).toBeNull()
  })
})

describe('the grid operator in the form of an installation', () => {
  it('is kept for a PV system and for a battery or wallbox of its own', () => {
    expect(
      asGridOperatorLink({
        kind: 'pv_system',
        gridOperatorId: 'g-1',
        gridOperatorReference: ' SNN ',
      }),
    ).toEqual({ gridOperatorId: 'g-1', gridOperatorReference: 'SNN' })
    expect(asGridOperatorLink({ kind: 'battery', pvSystemId: '', gridOperatorId: 'g-1' })).toEqual({
      gridOperatorId: 'g-1',
      gridOperatorReference: null,
    })
  })

  it('goes with a kind that names none, and with a PV system chosen', () => {
    expect(
      asGridOperatorLink({ kind: 'meter', gridOperatorId: 'g-1', gridOperatorReference: 'SNN' }),
    ).toEqual({ gridOperatorId: null, gridOperatorReference: null })
    expect(
      asGridOperatorLink({ kind: 'battery', pvSystemId: 'i-1', gridOperatorId: 'g-1' }),
    ).toEqual({ gridOperatorId: null, gridOperatorReference: null })
  })
})

describe('the grid operators of the business', () => {
  it('list the entry of the business with whether it runs out soon or ran out', async () => {
    await mount('/netzbetreiber')

    expect(await screen.findAllByText('Stadtwerke Neckartal Netze GmbH')).not.toHaveLength(0)
    expect(screen.getAllByText('läuft bald ab')).not.toHaveLength(0)
    expect(screen.getAllByText('abgelaufen')).not.toHaveLength(0)
    expect(screen.getAllByText('nicht eingetragen')).not.toHaveLength(0)
  })

  it('tell an entry that runs out within the lead of its deadline from one that holds', () => {
    const on = '2026-11-02' as IsoDate

    expect(
      registrationState({ registrationNumber: 'IV-1', registeredUntil: '2027-01-31' }, on),
    ).toBe('soon')
    expect(
      registrationState({ registrationNumber: 'IV-1', registeredUntil: '2027-02-01' }, on),
    ).toBe('holds')
    expect(
      registrationState({ registrationNumber: 'IV-1', registeredUntil: '2026-11-01' }, on),
    ).toBe('over')
    expect(registrationState({ registrationNumber: 'IV-1', registeredUntil: null }, on)).toBe(
      'holds',
    )
    expect(registrationState({ registrationNumber: null, registeredUntil: null }, on)).toBe('none')
  })

  it('send a portal typed as a bare host with https before it', () => {
    expect(
      asGridOperator({
        name: ' Netze Bergstraße GmbH ',
        portalUrl: 'netzportal.de',
        requirements: '',
        contactName: '',
        contactEmail: '',
        contactPhone: '',
        registrationNumber: '',
        registeredUntil: '',
        responsibleElectrician: '',
      }),
    ).toMatchObject({
      name: 'Netze Bergstraße GmbH',
      portalUrl: 'https://netzportal.de',
      requirements: null,
    })
  })

  it('refuse a last day without the number of the entry before anything is sent', async () => {
    const user = userEvent.setup()

    await mount('/netzbetreiber/neu')

    const who = await screen.findByRole('region', { name: 'Netzbetreiber' })

    await user.type(within(who).getByLabelText(/^Name/), 'Netze Bergstraße GmbH')
    await user.type(screen.getByLabelText(/^Gültig bis/), '2027-06-30')
    await user.click(screen.getByRole('button', { name: 'Netzbetreiber anlegen' }))

    expect(
      await screen.findByText('Ein letzter Tag gehört zu einer Eintragung mit Nummer.'),
    ).toBeTruthy()
    expect(posted).toEqual([])

    await user.type(screen.getByLabelText(/^Nummer/), 'NB-77')
    await user.click(screen.getByRole('button', { name: 'Netzbetreiber anlegen' }))

    await vi.waitFor(() => {
      expect(posted).toEqual([
        {
          path: '/grid-operators',
          body: expect.objectContaining({
            name: 'Netze Bergstraße GmbH',
            registrationNumber: 'NB-77',
            registeredUntil: '2027-06-30',
          }) as unknown,
        },
      ])
    })
  })
})

describe('one entry that is read anew (#1365)', () => {
  const nameField = () => screen.getAllByLabelText<HTMLInputElement>(/^Name/)[0] as HTMLInputElement

  it.each([
    [404, 'Diesen Netzbetreiber gibt es nicht mehr.'],
    // Not theirs to see says nothing about whether it is there.
    [403, 'Der Netzbetreiber ließ sich nicht laden.'],
    [503, 'Der Netzbetreiber ließ sich nicht laden.'],
  ])('says in its own words that it did not come (%i)', async (status, words) => {
    refusedWith = status
    await mount('/netzbetreiber/g-1')
    expect(await screen.findByText(words)).toBeTruthy()
  })

  it('shows what somebody else changed once it is read again, and keeps what is typed', async () => {
    const { queries } = await mount('/netzbetreiber/g-1')
    const portal = () => screen.getByLabelText<HTMLInputElement>(/portal/i)

    await screen.findByDisplayValue(operators[0]?.name ?? '')
    await vi.waitFor(() => {
      expect(portal().readOnly).toBe(false)
    })
    await userEvent.type(portal(), '/neu')
    refusedWith = 503
    await act(() => queries.invalidateQueries())

    const typed = portal().value

    refusedWith = null
    since = { name: 'Netze Nord', portalUrl: 'https://nord.example' }
    await userEvent.click(await screen.findByRole('button', { name: 'Noch einmal laden' }))
    await vi.waitFor(() => {
      expect(nameField().value).toBe('Netze Nord')
    })
    expect(portal().value).toBe(typed)
  })

  it('shows after a save what was kept', async () => {
    await mount('/netzbetreiber/g-1')
    await screen.findByDisplayValue(operators[0]?.name ?? '')

    const portal = screen.getByLabelText<HTMLInputElement>(/portal/i)

    // Who may write is known a moment after the entry.
    await vi.waitFor(() => {
      expect(portal.readOnly).toBe(false)
    })
    await userEvent.clear(portal)
    await userEvent.type(portal, 'netz.example')

    let answered: () => void = () => undefined

    saving = new Promise((resolve) => {
      answered = resolve
    })
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    // Typed while the answer is on its way, that is not taken away.
    await userEvent.type(nameField(), ' neu')

    const typed = nameField().value

    expect(typed.endsWith(' neu')).toBe(true)
    answered()
    await vi.waitFor(() => {
      expect(portal.value).toBe('https://netz.example')
    })
    expect(nameField().value).toBe(typed)
  })

  it('keeps what was put back while it was saving, also once it is read again', async () => {
    const { queries } = await mount('/netzbetreiber/g-1')

    await screen.findByDisplayValue(operators[0]?.name ?? '')
    await vi.waitFor(() => {
      expect(nameField().readOnly).toBe(false)
    })

    const before = nameField().value
    let answered: () => void = () => undefined

    saving = new Promise((resolve) => {
      answered = resolve
    })
    await userEvent.type(nameField(), ' neu')
    await userEvent.clear(screen.getByLabelText(/portal/i))
    await userEvent.type(screen.getByLabelText(/portal/i), 'netz.example')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await userEvent.type(nameField(), '{Backspace>4/}')
    expect(nameField().value).toBe(before)
    answered()
    await vi.waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>(/portal/i).value).toBe('https://netz.example')
    })
    await act(() => queries.invalidateQueries())
    expect(since['name']).toBe(`${before} neu`)
    expect(nameField().value).toBe(before)
  })

  it('keeps what was put back while it was saving, where what was saved is read before the answer', async () => {
    const { queries } = await mount('/netzbetreiber/g-1')

    await vi.waitFor(() => {
      expect(nameField().readOnly).toBe(false)
    })

    const before = nameField().value
    let answered: () => void = () => undefined

    saving = new Promise((resolve) => {
      answered = resolve
    })
    await userEvent.type(nameField(), ' neu')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await userEvent.type(nameField(), '{Backspace>4/}')
    // Read and drawn, and not only read: the answer comes after that.
    await act(async () => {
      await queries.invalidateQueries()
      await new Promise((resolve) => {
        setTimeout(resolve, 20)
      })
    })
    expect(since['name']).toBe(`${before} neu`)
    expect(nameField().value).toBe(before)
    answered()
    await vi.waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Speichern' }).disabled).toBe(
        false,
      )
    })
    expect(nameField().value).toBe(before)
  })

  it.each([
    ['something else', 'West'],
    ['what stood there before', undefined],
  ])('shows %s, saved by somebody else after us and read before our answer', async (_, name) => {
    const { queries } = await mount('/netzbetreiber/g-1')

    await vi.waitFor(() => {
      expect(nameField().readOnly).toBe(false)
    })

    const theirs = name ?? nameField().value
    let answered: () => void = () => undefined

    saving = new Promise((resolve) => {
      answered = resolve
    })
    await userEvent.type(nameField(), ' neu')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    since = { name: theirs, updatedAt: '2026-10-01T10:01:00.000Z' }
    await act(async () => {
      await queries.invalidateQueries()
      await new Promise((resolve) => {
        setTimeout(resolve, 20)
      })
    })
    // And not to be read again, so that nothing else sets it right.
    refusedWith = 503
    answered()
    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()
    await vi.waitFor(() => {
      expect(nameField().value).toBe(theirs)
    })
    expect(screen.getByRole('heading', { level: 1, name: theirs })).toBeTruthy()
  })

  it('shows the old value where somebody else has set it again before it is read anew', async () => {
    await mount('/netzbetreiber/g-1')
    await vi.waitFor(() => {
      expect(nameField().readOnly).toBe(false)
    })

    const before = nameField().value
    let answered: () => void = () => undefined
    let readAgain: () => void = () => undefined

    saving = new Promise((resolve) => {
      answered = resolve
    })
    await userEvent.type(nameField(), ' neu')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    since = {}
    reading = new Promise((resolve) => {
      readAgain = resolve
    })
    // The answer is drawn before the reading comes.
    await act(async () => {
      answered()
      await new Promise((resolve) => {
        setTimeout(resolve, 20)
      })
    })
    expect(nameField().value).toBe(`${before} neu`)
    // The old value and the end of the save are drawn at once.
    await act(async () => {
      readAgain()
      await new Promise((resolve) => {
        setTimeout(resolve, 20)
      })
    })
    expect(nameField().value).toBe(before)
  })

  it('shows what was saved, also where an older state came in between and the next one did not', async () => {
    const { queries } = await mount('/netzbetreiber/g-1')

    await screen.findByDisplayValue(operators[0]?.name ?? '')
    await vi.waitFor(() => {
      expect(nameField().readOnly).toBe(false)
    })

    let answered: () => void = () => undefined

    saving = new Promise((resolve) => {
      answered = resolve
    })
    await userEvent.clear(nameField())
    await userEvent.type(nameField(), 'Süd')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    const saved = since

    // Somebody else saved a moment before, and that is what is read here.
    since = { ...saved, name: 'West', updatedAt: '2026-10-01T09:59:00.000Z' }
    await act(() => queries.invalidateQueries())
    since = saved
    refusedWith = 503
    answered()
    expect(await screen.findByRole('button', { name: 'Noch einmal laden' })).toBeTruthy()
    expect(nameField().value).toBe('Süd')
  })

  it('keeps what is set back after a lost answer (#1417)', async () => {
    const { queries } = await mount('/netzbetreiber/g-1')

    await screen.findByDisplayValue(operators[0]?.name ?? '')
    await vi.waitFor(() => {
      expect(nameField().readOnly).toBe(false)
    })

    const before = nameField().value

    await userEvent.type(nameField(), ' neu')
    refusedWith = 503
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText('Nein.')
    await userEvent.type(nameField(), '{Backspace>4/}')
    expect(nameField().value).toBe(before)
    // It came through all the same.
    refusedWith = null
    since = { name: `${before} neu` }
    await act(async () => {
      await queries.invalidateQueries()
      // What is read is drawn a moment later.
      await new Promise((resolve) => {
        setTimeout(resolve, 20)
      })
    })
    expect(nameField().value).toBe(before)
  })

  it('keeps what is typed without a connection and where reading it anew failed', async () => {
    const { queries } = await mount('/netzbetreiber/g-1')

    await userEvent.type(await screen.findByDisplayValue(operators[0]?.name ?? ''), ' neu')

    const typed = nameField().value

    expect(typed.endsWith(' neu')).toBe(true)
    refusedWith = 503
    await act(() => queries.invalidateQueries())
    expect((await screen.findByText(/ließ sich nicht laden/)).textContent).toContain(
      'Ändern lässt es sich erst wieder',
    )
    expect(nameField().value).toBe(typed)
    // A save sends every field, and would take back what somebody else changed since.
    expect(nameField().closest('fieldset[disabled]')).not.toBeNull()

    for (const name of ['Speichern', 'Entfernen']) {
      expect(screen.getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(true)
    }

    refusedWith = null
    await userEvent.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await vi.waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Speichern' }).disabled).toBe(
        false,
      )
    })
    expect(nameField().closest('fieldset[disabled]')).toBeNull()
    expect(nameField().value).toBe(typed)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    // Without a connection there is nothing to save with, and still what is typed.
    await vi.waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Speichern' }).disabled).toBe(
        true,
      )
    })
    expect(nameField().value).toBe(typed)
  })
})
