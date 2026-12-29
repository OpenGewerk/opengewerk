import 'fake-indexeddb/auto'

import type { RecordState } from '@opengewerk/domain'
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
import {
  asFundingProgram,
  FundingProgramList,
  FundingProgramScreen,
  NewFundingProgramScreen,
} from './funding-programs.js'
import { InstallationScreen } from './installations.js'
import { asInstallation, installationCheck, installationForForm, ratingOf } from './sites.js'

/**
 * Wallbox and battery in the office (#307): the funding programmes as
 * templates with their proofs, the card "Förderunterlagen" at an installation,
 * and the capacity and power in the form of an installation.
 */

let server: TestServer
let counter = 0
let roles: readonly string[] = ['office']
const posted: { path: string; body: unknown }[] = []

const programmes = [
  {
    id: 'f-1',
    name: 'Ladeinfrastruktur 2026',
    sponsor: 'Stadtwerke Neckartal',
    url: null,
    kinds: ['wallbox'],
    evidence: [
      { source: 'invoice', label: 'Rechnung' },
      { source: 'operator', label: 'Kontoauszug' },
    ],
    declaration: null,
  },
  {
    id: 'f-2',
    name: 'Batteriespeicher 2026',
    sponsor: null,
    url: null,
    kinds: ['battery'],
    evidence: [{ source: 'invoice', label: 'Rechnung' }],
    declaration: null,
  },
]

const rows: Readonly<Record<string, RecordState[]>> = {
  customers: [{ id: 'c-1', kind: 'private', name: 'Familie Weber' }],
  sites: [{ id: 's-1', customerId: 'c-1', designation: 'Wohnhaus' }],
  installations: [
    {
      id: 'w-1',
      siteId: 's-1',
      kind: 'wallbox',
      designation: 'Wallbox Garage',
      ratedPowerW: 11_000,
    },
    {
      id: 'b-1',
      siteId: 's-1',
      kind: 'battery',
      designation: 'Speicher Keller',
      usableCapacityWh: 7680,
      ratedPowerW: 5000,
    },
    { id: 'm-1', siteId: 's-1', kind: 'meter', designation: 'Zähler' },
  ],
}

async function mount(path: string) {
  for (const [entity, list] of Object.entries(rows)) {
    for (const row of list) {
      server.put(entity, row)
    }
  }

  const client = await SyncClient.start({
    store: await openLocalStore(`office-funding${String((counter += 1))}`),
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
        path: '/foerderprogramme',
        component: FundingProgramList,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/foerderprogramme/neu',
        component: NewFundingProgramScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/foerderprogramme/$fundingProgramId',
        component: FundingProgramScreen,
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
  roles = ['office']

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
      return answer(200, [aTenantChoice([...roles])])
    }

    if (path === '/funding-programs' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>

      posted.push({ path, body })

      return answer(201, { ...body, id: 'f-9' })
    }

    if (path === '/funding-programs') {
      return answer(200, programmes)
    }

    if (path === '/funding-programs/f-1') {
      if (refusedWith !== null) {
        return answer(refusedWith, { message: 'Nein.' })
      }

      if (init?.method === 'PATCH') {
        since = JSON.parse(String(init.body)) as Record<string, unknown>

        const stored = { ...programmes[0], ...since, updatedAt: '2026-10-01T10:00:00.000Z' }

        return saving.then(() => answer(200, stored))
      }

      const stands = { ...programmes[0], ...since }

      return reading.then(() => answer(200, stands))
    }

    if (path.endsWith('/grid-operator')) {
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

describe('the card "Förderunterlagen" at an installation (#307)', () => {
  it('offers the programmes for its kind and leads to their papers', async () => {
    const user = userEvent.setup()

    await mount('/anlagen/w-1')

    const card = await screen.findByRole('region', { name: 'Förderunterlagen' })
    const choice = await within(card).findByLabelText('Förderprogramm')

    expect(
      within(choice as HTMLElement)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Ladeinfrastruktur 2026, Stadtwerke Neckartal'])
    expect(within(card).getByRole('link', { name: 'Förderunterlagen' }).getAttribute('href')).toBe(
      '/installations/w-1/funding/f-1',
    )

    await user.selectOptions(choice, 'f-1')
    expect(within(card).getByRole('link', { name: 'Förderunterlagen' }).getAttribute('href')).toBe(
      '/installations/w-1/funding/f-1',
    )
  })

  it('says where a programme comes from when none is for the kind yet', async () => {
    programmes.splice(1, 1)

    try {
      await mount('/anlagen/b-1')

      const card = await screen.findByRole('region', { name: 'Förderunterlagen' })

      expect(
        await within(card).findByText(/Noch kein Förderprogramm für einen Speicher/),
      ).toBeTruthy()
      expect(within(card).queryByRole('link', { name: 'Förderunterlagen' })).toBeNull()
    } finally {
      programmes.push({
        id: 'f-2',
        name: 'Batteriespeicher 2026',
        sponsor: null,
        url: null,
        kinds: ['battery'],
        evidence: [{ source: 'invoice', label: 'Rechnung' }],
        declaration: null,
      })
    }
  })

  it('stands not at a meter', async () => {
    await mount('/anlagen/m-1')

    expect(await screen.findByRole('heading', { name: 'Zähler' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Förderunterlagen' })).toBeNull()
  })

  it('stands not for a technician, who has no right to the programmes', async () => {
    roles = ['technician']

    await mount('/anlagen/w-1')

    expect(await screen.findByRole('heading', { name: 'Wallbox Garage' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Förderunterlagen' })).toBeNull()
  })
})

describe('the capacity and the power of an installation (#307)', () => {
  it('stand in its facts in kilowatt hours and kilowatts', async () => {
    await mount('/anlagen/b-1')

    const facts = await screen.findByRole('region', { name: 'Anlage' })

    expect(await within(facts).findByText('7,68 kWh')).toBeTruthy()
    expect(within(facts).getByText('5 kW')).toBeTruthy()
  })

  it('are typed in kilowatt hours and kilowatts and kept in watt hours and watts', () => {
    expect(ratingOf('7,68')).toBe(7680)
    expect(ratingOf('11')).toBe(11_000)
    expect(ratingOf('1.5')).toBe(1500)
    // A dot before three figures is one of thousands, as everywhere else (#1430).
    expect(ratingOf('1.200')).toBe(1_200_000)
    expect(ratingOf('-1')).toBeUndefined()
    expect(ratingOf(' ')).toBeNull()
    expect(ratingOf('elf')).toBeUndefined()
    expect(ratingOf('1,2345')).toBeUndefined()
    expect(
      asInstallation({
        designation: 'Speicher',
        kind: 'battery',
        usableCapacityWh: '7,68',
        ratedPowerW: '5',
      }),
    ).toMatchObject({ usableCapacityWh: 7680, ratedPowerW: 5000 })
    // A field the kind does not show comes back empty and goes as nothing.
    expect(asInstallation({ designation: 'Zähler', kind: 'meter', ratedPowerW: '' })).toMatchObject(
      {
        usableCapacityWh: null,
        ratedPowerW: null,
      },
    )
    expect(
      installationForForm({ id: 'b-1', usableCapacityWh: 7680, ratedPowerW: 11_000 }),
    ).toMatchObject({
      usableCapacityWh: '7,68',
      ratedPowerW: '11',
    })
  })

  it('are refused before the sync is asked when they are no number above none', () => {
    expect(installationCheck({ kind: 'battery', usableCapacityWh: 'viel' })).toBe(
      'Die nutzbare Speicherkapazität ist eine Zahl in kWh über null, etwa 7,68.',
    )
    expect(installationCheck({ kind: 'wallbox', ratedPowerW: '0' })).toBe(
      'Die Bemessungsleistung ist eine Zahl in kW über null, etwa 11.',
    )
    expect(installationCheck({ kind: 'wallbox', ratedPowerW: '11' })).toBeNull()
  })
})

describe('the funding programmes of the business (#307)', () => {
  it('list the name, who funds it, what it is for and how many proofs it asks', async () => {
    await mount('/foerderprogramme')

    const table = await screen.findByRole('table')

    expect(await within(table).findByText('Ladeinfrastruktur 2026')).toBeTruthy()
    expect(within(table).getByText('Wallbox')).toBeTruthy()
    expect(within(table).getByText('Speicher')).toBeTruthy()
  })

  it('send each proof with its name trimmed, a page with https before a bare host', () => {
    expect(
      asFundingProgram({
        name: ' Ladeinfrastruktur ',
        sponsor: ' ',
        url: 'stadtwerke.example.org/foerderung',
        kinds: ['wallbox'],
        evidence: [{ source: 'operator', label: ' Kontoauszug ' }],
        declaration: '  ',
      }),
    ).toEqual({
      name: 'Ladeinfrastruktur',
      sponsor: null,
      url: 'https://stadtwerke.example.org/foerderung',
      kinds: ['wallbox'],
      evidence: [{ source: 'operator', label: 'Kontoauszug' }],
      declaration: null,
    })
  })

  it('send the proofs in the order they are put in, and refuse a declaration without its text', async () => {
    const user = userEvent.setup()

    await mount('/foerderprogramme/neu')

    const who = await screen.findByRole('region', { name: 'Förderprogramm' })

    await user.type(within(who).getByLabelText(/^Name/), 'Ladeinfrastruktur 2026')
    await user.click(within(who).getByLabelText('Wallbox'))

    const proofs = screen.getByRole('region', { name: 'Nachweise' })

    await user.click(within(proofs).getByRole('button', { name: 'Nachweis hinzufügen' }))

    const names = within(proofs).getAllByLabelText('Wie das Programm ihn nennt')

    await user.type(names[1] as HTMLElement, 'Kontoauszug')
    await user.selectOptions(
      within(proofs).getAllByLabelText('Kommt aus')[0] as HTMLElement,
      'declaration',
    )
    await user.click(screen.getByRole('button', { name: 'Förderprogramm anlegen' }))

    expect(
      await screen.findByText('Eine Fachunternehmererklärung braucht ihren Text.'),
    ).toBeTruthy()
    expect(posted).toEqual([])

    await user.click(within(proofs).getByRole('button', { name: 'Kontoauszug nach oben' }))
    await user.type(screen.getByLabelText(/^Text der Erklärung/), 'Hiermit bestätigt {{betrieb} …')
    await user.click(screen.getByRole('button', { name: 'Förderprogramm anlegen' }))

    await vi.waitFor(() => {
      expect(posted).toEqual([
        {
          path: '/funding-programs',
          body: expect.objectContaining({
            name: 'Ladeinfrastruktur 2026',
            kinds: ['wallbox'],
            evidence: [
              { source: 'operator', label: 'Kontoauszug' },
              { source: 'declaration', label: 'Rechnung' },
            ],
            declaration: 'Hiermit bestätigt {betrieb} …',
          }) as unknown,
        },
      ])
    })
  })
})

describe('one entry that is read anew (#1365)', () => {
  const nameField = () => screen.getByLabelText<HTMLInputElement>(/^Name/)

  it.each([
    [404, 'Dieses Förderprogramm gibt es nicht mehr.'],
    // Not theirs to see says nothing about whether it is there.
    [403, 'Das Förderprogramm ließ sich nicht laden.'],
    [503, 'Das Förderprogramm ließ sich nicht laden.'],
  ])('says in its own words that it did not come (%i)', async (status, words) => {
    refusedWith = status
    await mount('/foerderprogramme/f-1')
    expect(await screen.findByText(words)).toBeTruthy()
  })

  it('shows what somebody else changed once it is read again, and keeps what is typed', async () => {
    const { queries } = await mount('/foerderprogramme/f-1')
    const sponsor = () => screen.getByLabelText<HTMLInputElement>('Fördergeber')

    await screen.findByLabelText(/^Name/)
    await vi.waitFor(() => {
      expect(sponsor().readOnly).toBe(false)
    })
    await userEvent.type(sponsor(), ' Nord')
    refusedWith = 503
    await act(() => queries.invalidateQueries())

    const typed = sponsor().value

    refusedWith = null
    since = { name: 'Speicherbonus 2027', sponsor: 'Land' }
    await userEvent.click(await screen.findByRole('button', { name: 'Noch einmal laden' }))
    await vi.waitFor(() => {
      expect(nameField().value).toBe('Speicherbonus 2027')
    })
    expect(sponsor().value).toBe(typed)
  })

  it('shows after a save what was kept', async () => {
    await mount('/foerderprogramme/f-1')
    await screen.findByLabelText(/^Name/)

    const page = screen.getByLabelText<HTMLInputElement>(/^Seite im Internet/)

    // Who may write is known a moment after the entry.
    await vi.waitFor(() => {
      expect(page.readOnly).toBe(false)
    })
    await userEvent.clear(page)
    await userEvent.type(page, 'foerderung.example')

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
      expect(page.value).toBe('https://foerderung.example')
    })
    expect(nameField().value).toBe(typed)
  })

  it('keeps what was put back while it was saving, also once it is read again', async () => {
    const { queries } = await mount('/foerderprogramme/f-1')

    await screen.findByLabelText(/^Name/)
    await vi.waitFor(() => {
      expect(nameField().readOnly).toBe(false)
    })

    const before = nameField().value
    let answered: () => void = () => undefined

    saving = new Promise((resolve) => {
      answered = resolve
    })
    await userEvent.type(nameField(), ' neu')
    await userEvent.clear(screen.getByLabelText(/^Seite im Internet/))
    await userEvent.type(screen.getByLabelText(/^Seite im Internet/), 'foerderung.example')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await userEvent.type(nameField(), '{Backspace>4/}')
    expect(nameField().value).toBe(before)
    answered()
    await vi.waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>(/^Seite im Internet/).value).toBe(
        'https://foerderung.example',
      )
    })
    await act(() => queries.invalidateQueries())
    expect(since['name']).toBe(`${before} neu`)
    expect(nameField().value).toBe(before)
  })

  it('keeps what was put back while it was saving, where what was saved is read before the answer', async () => {
    const { queries } = await mount('/foerderprogramme/f-1')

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
    const { queries } = await mount('/foerderprogramme/f-1')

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
    await mount('/foerderprogramme/f-1')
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
    const { queries } = await mount('/foerderprogramme/f-1')

    await screen.findByLabelText(/^Name/)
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
    const { queries } = await mount('/foerderprogramme/f-1')

    await screen.findByLabelText(/^Name/)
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
    const { queries } = await mount('/foerderprogramme/f-1')

    await userEvent.type(await screen.findByLabelText(/^Name/), ' neu')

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
