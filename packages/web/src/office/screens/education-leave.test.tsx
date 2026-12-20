import type { RoleKey } from '@opengewerk/domain'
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
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InApplication } from '../../app/in-application.js'
import { InRouter } from '../../app/in-router.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { LeaveRequest, OwnLeave } from '../../site/screens/leave.js'
import { AbsencePersonScreen, AbsencesScreen } from './absences.js'

/**
 * Leave for further education on the screens (#1294): a request the office
 * can turn down until the last day the law gives, and not after; the state a
 * person works in, set in a dialog of its own; and the request on site, which
 * asks for the kind only where the law of the state gives such leave.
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

function inQueries(
  node: ReactNode,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return (
    <QueryClientProvider client={client}>
      <InRouter>{node}</InRouter>
    </QueryClientProvider>
  )
}

/** The request on site at its own address, beside the list of one's leave it goes back to. */
function onSite() {
  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/urlaub/beantragen',
        component: LeaveRequest,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/urlaub',
        component: () => <p>Die Liste des eigenen Urlaubs</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/urlaub/beantragen'] }),
  })

  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <InApplication>
        <RouterProvider router={router} />
      </InApplication>
    </QueryClientProvider>,
  )
}

function signedInAs(...roles: RoleKey[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'chefin@nord.example.de', name: 'Christa Chefin' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(roles)])
}

const leave = {
  year: 2026,
  entitledHalfDays: 60,
  carriedHalfDays: 0,
  approvedHalfDays: 0,
  requestedHalfDays: 0,
  restHalfDays: 60,
  sickHalfDays: 0,
}

const terms = (answerBy: string | null) => ({
  announceBy: '2026-10-05',
  late: true,
  answerBy,
  early: false,
  source: '§§ 3, 4 und 7 BzG BW',
  arbitration: false,
})

const course = (id: string, answerBy: string | null) => ({
  id,
  personId: 'p-anna',
  name: 'Anna Weber',
  kind: 'education_leave',
  state: 'requested',
  firstDay: '2026-12-07',
  lastDay: '2026-12-11',
  startsAtNoon: false,
  endsAtNoon: false,
  note: null,
  answer: null,
  decidedAt: null,
  workingHalfDays: 10,
  leaveHalfDays: 10,
  sickHalfDays: 0,
  holidays: 0,
  terms: terms(answerBy),
  arbitrationAt: null,
  restAfterHalfDays: 0,
  entitledHalfDays: 10,
  period: { from: '2026-01-01', to: '2026-12-31' },
  alsoAway: [],
})

const law = {
  source: '§§ 3 bis 5 AWbG',
  reviewed: false,
  days: 5,
  periodYears: 1,
  waitingMonths: 6,
  noticeWeeks: 6,
  deemedGranted: 'after_request',
  deemedGrantedWeeks: 3,
  note: 'Fünf Arbeitstage im Kalenderjahr. Unter zehn Beschäftigten kann der Arbeitgeber ablehnen.',
  smallEmployer:
    'Ein Betrieb mit weniger als 10 Beschäftigten muss keinen Bildungsurlaub geben (§§ 3 bis 5 AWbG). Ob das hier zutrifft, entscheidet der Betrieb.',
}

const education = {
  state: 'DE-NW',
  stateName: 'Nordrhein-Westfalen',
  own: true,
  law,
  period: { from: '2026-01-01', to: '2026-12-31' },
  entitledHalfDays: 10,
  approvedHalfDays: 0,
  requestedHalfDays: 10,
  restHalfDays: 10,
  waitedOn: '2023-09-01',
}

const year = {
  person: { id: 'p-anna', name: 'Anna Weber', joinedOn: '2023-03-01', leftOn: null },
  year: 2026,
  state: 'DE-BW',
  leave,
  restBefore: 0,
  education,
  absences: [course('a-1', '2026-11-30')],
}

beforeEach(() => {
  calls = []
  answers = new Map()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-16T10:00:00Z') })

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
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a request for leave for further education in the office', () => {
  it('can be turned down until the last day for an answer, and not after it', async () => {
    signedInAs('office')
    serverSays('GET', '/absences?year=2026', {
      year: 2026,
      state: 'DE-BW',
      people: [{ id: 'p-anna', name: 'Anna Weber', leave, awayToday: null }],
      requests: [
        course('a-open', '2026-11-30'),
        course('a-today', '2026-11-16'),
        // The day after the last day for an answer: 16.11.2026 is today.
        course('a-over', '2026-11-15'),
      ],
    })
    render(inQueries(<AbsencesScreen />))

    const open = (await screen.findByText(/Ablehnen bis 30\.11\.2026/)).closest('li')
    const lastDay = screen.getByText(/Ablehnen bis 16\.11\.2026/).closest('li')
    const over = screen.getByText(/bis 15\.11\.2026 kam keine Ablehnung/).closest('li')

    expect(open && within(open).queryByRole('button', { name: 'Ablehnen' })).toBeTruthy()
    expect(lastDay && within(lastDay).queryByRole('button', { name: 'Ablehnen' })).toBeTruthy()
    expect(over && within(over).queryByRole('button', { name: 'Ablehnen' })).toBeNull()
    expect(over && within(over).getByRole('button', { name: 'Freigeben' })).toBeTruthy()
    expect(screen.getAllByText('5 Arbeitstage · Bildungsurlaub 2026 danach 0 von 5')).toHaveLength(
      3,
    )
  })
})

describe('the arbitration board for a course', () => {
  it('is offered where the server allows it, sent to its route, and shown once recorded', async () => {
    signedInAs('office')
    serverSays('GET', '/absences?year=2026', {
      year: 2026,
      state: 'DE-BW',
      people: [{ id: 'p-anna', name: 'Anna Weber', leave, awayToday: null }],
      requests: [
        { ...course('a-open', '2026-11-30'), terms: { ...terms('2026-11-30'), arbitration: true } },
        {
          ...course('a-called', null),
          firstDay: '2026-12-14',
          lastDay: '2026-12-18',
          arbitrationAt: '2026-11-10T09:00:00.000Z',
        },
      ],
    })
    serverSays('POST', '/absences/a-open/arbitration', course('a-open', null))
    render(inQueries(<AbsencesScreen />))

    const called = (await screen.findByText(/Schiedsstelle angerufen am 10\.11\.2026/)).closest(
      'li',
    )
    const open = screen.getByText(/Ablehnen bis 30\.11\.2026/).closest('li')

    expect(
      called && within(called).queryByRole('button', { name: 'Schiedsstelle angerufen' }),
    ).toBeNull()

    const user = userEvent.setup()

    await user.click(
      open ? within(open).getByRole('button', { name: 'Schiedsstelle angerufen' }) : document.body,
    )
    await user.click(await screen.findByRole('button', { name: 'Eintragen' }))

    await waitFor(() => {
      expect(
        calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.path}`),
      ).toEqual(['POST /absences/a-open/arbitration'])
    })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryByRole('dialog', { name: 'Schiedsstelle angerufen' })).toBeNull()
  })

  it('shows the request as recorded once the list comes again', async () => {
    signedInAs('office')

    const list = (arbitrationAt: string | null) => ({
      year: 2026,
      state: 'DE-BW',
      people: [{ id: 'p-anna', name: 'Anna Weber', leave, awayToday: null }],
      requests: [
        {
          ...course('a-open', arbitrationAt === null ? '2026-11-30' : null),
          arbitrationAt,
          terms: {
            ...terms(arbitrationAt === null ? '2026-11-30' : null),
            arbitration: arbitrationAt === null,
          },
        },
      ],
    })

    serverSays('GET', '/absences?year=2026', list(null))
    serverSays('POST', '/absences/a-open/arbitration', course('a-open', null))
    render(inQueries(<AbsencesScreen />))

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Schiedsstelle angerufen' }))
    // What the server holds after the write, read again by the list.
    serverSays('GET', '/absences?year=2026', list('2026-11-16T09:00:00.000Z'))
    await user.click(await screen.findByRole('button', { name: 'Eintragen' }))

    expect(await screen.findByText(/Schiedsstelle angerufen am 16\.11\.2026/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Schiedsstelle angerufen' })).toBeNull()
    expect(screen.queryByText(/Ablehnen bis/)).toBeNull()
  })
})

describe('the leave for further education of a person', () => {
  async function personScreen() {
    const root = createRootRoute()
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({
          getParentRoute: () => root,
          path: '/abwesenheiten/$personId',
          component: AbsencePersonScreen,
        }),
      ]),
      history: createMemoryHistory({ initialEntries: ['/abwesenheiten/p-anna'] }),
    })

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <InApplication>
          <RouterProvider router={router} />
        </InApplication>
      </QueryClientProvider>,
    )

    return screen.findAllByText('Bildungsurlaub')
  }

  it('offers on the cards of a phone what the table offers (#1334)', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    signedInAs('office')
    serverSays('GET', '/absences/people/p-anna?year=2026', {
      ...year,
      absences: [
        course('a-open', '2026-11-30'),
        {
          ...course('a-in', '2026-11-30'),
          state: 'approved',
          firstDay: '2026-12-14',
          answer: 'Viel Spaß',
        },
      ],
    })
    await personScreen()

    const list = await screen.findByRole('list', { name: 'Abwesenheiten 2026' })

    expect(
      within(list)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label') ?? button.textContent),
    ).toEqual([
      'Ablehnen',
      'Freigeben',
      'Bildungsurlaub ab 14.12.2026 ändern',
      'Bildungsurlaub ab 14.12.2026 entfernen',
    ])
    expect(within(list).getByText('„Viel Spaß“')).toBeTruthy()
    expect(
      within(list)
        .getAllByText(/Zählt als Urlaub/)
        .map((line) => line.textContent),
    ).toEqual(['Zählt als Urlaub: Kein Urlaub', 'Zählt als Urlaub: Kein Urlaub'])
  })

  it('offers to turn a course down in the table until its last day for an answer, and not after', async () => {
    signedInAs('office')
    serverSays('GET', '/absences/people/p-anna?year=2026', {
      ...year,
      absences: [
        course('a-open', '2026-11-30'),
        { ...course('a-over', '2026-11-15'), firstDay: '2026-12-14', lastDay: '2026-12-18' },
      ],
    })
    await personScreen()

    const table = await screen.findByRole('table', { name: 'Abwesenheiten 2026' })
    const open = within(table).getByText('Ablehnen bis 30.11.2026').closest('tr')
    const over = within(table).getByText('Gilt als bewilligt').closest('tr')

    expect(open && within(open).queryByRole('button', { name: 'Ablehnen' })).toBeTruthy()
    expect(over && within(over).queryByRole('button', { name: 'Ablehnen' })).toBeNull()
    expect(over && within(over).getByRole('button', { name: 'Freigeben' })).toBeTruthy()
  })

  it('shows the law of the state set for the person, with the hint of a small employer', async () => {
    signedInAs('office')
    serverSays('GET', '/absences/people/p-anna?year=2026', year)
    await personScreen()

    expect(await screen.findByText(/weniger als 10 Beschäftigten/)).toBeTruthy()
    expect(screen.getByText('Was das Gesetz noch sagt')).toBeTruthy()
    expect(screen.getByText(law.note)).toBeTruthy()
    expect(screen.getByText('Nordrhein-Westfalen')).toBeTruthy()
    expect(screen.getByText('6 Monate, erfüllt seit 01.09.2023')).toBeTruthy()
    // A server of the version before sends no grounds.
    expect(screen.queryByText('Ablehnen darf der Betrieb auch, wenn')).toBeNull()
  })

  it('names the grounds the law gives for turning a request down (#1314)', async () => {
    signedInAs('office')
    serverSays('GET', '/absences/people/p-anna?year=2026', {
      ...year,
      education: {
        ...education,
        law: {
          ...law,
          smallEmployer: null,
          refusals: [
            'am 1. Januar weniger als 10 Personen beschäftigt sind',
            'im Jahr schon 10 % der Bildungszeit genommen oder bewilligt sind',
          ],
        },
      },
    })
    await personScreen()

    const grounds = (await screen.findByText('Ablehnen darf der Betrieb auch, wenn')).parentElement

    if (grounds === null) {
      throw new Error('The grounds stand nowhere')
    }

    expect(
      within(grounds)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'am 1. Januar weniger als 10 Personen beschäftigt sind.',
      'im Jahr schon 10 % der Bildungszeit genommen oder bewilligt sind.',
    ])
    expect(within(grounds).getByText('Ob das zutrifft, entscheidet der Betrieb.')).toBeTruthy()
  })

  it('sends the state chosen for the person, and nothing for the state of the business', async () => {
    signedInAs('office')
    serverSays('GET', '/absences/people/p-anna?year=2026', year)
    await personScreen()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Land ändern' }))

    let dialog = await screen.findByRole('dialog', { name: 'Land der Arbeit' })

    await user.selectOptions(
      within(dialog).getByLabelText(/Land, in dem Anna Weber arbeitet/),
      'DE-HE',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      // The state of the person and nothing else: no other write goes out with it.
      expect(
        calls
          .filter((call) => call.method !== 'GET')
          .map((call) => ({ method: call.method, path: call.path, body: call.body })),
      ).toEqual([
        { method: 'PUT', path: '/absences/people/p-anna/state', body: { state: 'DE-HE' } },
      ])
    })

    calls = []
    await user.click(await screen.findByRole('button', { name: 'Land ändern' }))
    dialog = await screen.findByRole('dialog', { name: 'Land der Arbeit' })
    await user.selectOptions(
      within(dialog).getByLabelText(/Land, in dem Anna Weber arbeitet/),
      'Wie der Betrieb: Baden-Württemberg',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      // The state of the person and nothing else: no other write goes out with it.
      expect(
        calls
          .filter((call) => call.method !== 'GET')
          .map((call) => ({ method: call.method, path: call.path, body: call.body })),
      ).toEqual([{ method: 'PUT', path: '/absences/people/p-anna/state', body: { state: null } }])
    })
  })
})

describe('a request on site', () => {
  const count = {
    workingHalfDays: 10,
    leaveHalfDays: 10,
    holidays: 0,
    restAfterHalfDays: 0,
    education: { facts: education, terms: terms('2026-12-07') },
  }

  it('asks for the kind where the law gives leave for further education, and sends it', async () => {
    serverSays('GET', '/absences/mine?year=2026', year)
    serverSays(
      'GET',
      '/absences/mine/days?firstDay=2026-11-16&lastDay=2026-11-16&startsAtNoon=false&endsAtNoon=false&kind=education_leave',
      count,
    )
    serverSays('POST', '/absences/mine', course('a-2', null), 201)
    render(inQueries(<LeaveRequest />))

    const user = userEvent.setup()

    await user.click(await screen.findByRole('radio', { name: /Bildungsurlaub/ }))
    expect(await screen.findByText(/6 Wochen vorher anzukündigen/)).toBeTruthy()
    expect(
      screen.getByText('Lehnt das Büro nicht bis 07.12.2026 ab, gilt der Antrag als bewilligt.'),
    ).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Beantragen' }))

    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/absences/mine')?.body,
      ).toMatchObject({ kind: 'education_leave' })
    })
  })

  it('promises no fiction where the request starts none, and names the weeks of the law on the first day', async () => {
    serverSays('GET', '/absences/mine?year=2026', year)
    serverSays(
      'GET',
      '/absences/mine/days?firstDay=2026-11-16&lastDay=2026-11-16&startsAtNoon=false&endsAtNoon=false&kind=education_leave',
      {
        ...count,
        education: {
          facts: { ...education, law: { ...law, noticeWeeks: 8 } },
          terms: terms(null),
        },
      },
    )
    render(inQueries(<LeaveRequest />))

    await userEvent.setup().click(await screen.findByRole('radio', { name: /Bildungsurlaub/ }))

    expect(await screen.findByText(/8 Wochen vorher anzukündigen/)).toBeTruthy()
    expect(screen.getByText('Ob der Kurs freigegeben wird, entscheidet das Büro.')).toBeTruthy()
    expect(screen.queryByText(/als bewilligt/)).toBeNull()
  })

  it('says so and stays where the server wrote leave instead of a course', async () => {
    serverSays('GET', '/absences/mine?year=2026', year)
    serverSays(
      'GET',
      '/absences/mine/days?firstDay=2026-11-16&lastDay=2026-11-16&startsAtNoon=false&endsAtNoon=false&kind=education_leave',
      count,
    )
    serverSays('POST', '/absences/mine', { ...course('a-4', null), kind: 'vacation' }, 201)
    onSite()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('radio', { name: /Bildungsurlaub/ }))
    await user.click(screen.getByRole('button', { name: 'Beantragen' }))

    expect(await screen.findByText(/steht als Urlaub da/)).toBeTruthy()
    // Still the form, not the list of one's leave it would have gone back to.
    expect(screen.getByRole('button', { name: 'Beantragen' })).toBeTruthy()
    expect(screen.queryByText('Die Liste des eigenen Urlaubs')).toBeNull()
  })

  it('sends the course it was asked for even when the law went away since', async () => {
    serverSays('GET', '/absences/mine?year=2026', year)
    serverSays(
      'POST',
      '/absences/mine',
      { message: 'In Bayern gibt es keinen Bildungsurlaub.' },
      400,
    )

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(inQueries(<LeaveRequest />, client))

    const user = userEvent.setup()

    await user.click(await screen.findByRole('radio', { name: /Bildungsurlaub/ }))
    // The state of the person changed meanwhile, and the year comes again without a law.
    serverSays('GET', '/absences/mine?year=2026', {
      ...year,
      education: { ...education, state: 'DE-BY', stateName: 'Bayern', law: null },
    })
    await client.invalidateQueries()
    await waitFor(() => {
      expect(screen.queryByRole('radio', { name: /Bildungsurlaub/ })).toBeNull()
    })
    await user.click(screen.getByRole('button', { name: 'Beantragen' }))

    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/absences/mine')?.body,
      ).toMatchObject({ kind: 'education_leave' })
    })
  })

  it('lets the person turn a course into leave by their own choice once the law went away', async () => {
    serverSays('GET', '/absences/mine?year=2026', year)
    serverSays('POST', '/absences/mine', { ...course('a-6', null), kind: 'vacation' }, 201)

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(inQueries(<LeaveRequest />, client))

    const user = userEvent.setup()

    await user.click(await screen.findByRole('radio', { name: /Bildungsurlaub/ }))
    serverSays('GET', '/absences/mine?year=2026', {
      ...year,
      education: { ...education, state: 'DE-BY', stateName: 'Bayern', law: null },
    })
    await client.invalidateQueries()
    await user.click(await screen.findByRole('button', { name: 'Stattdessen Urlaub beantragen' }))
    await user.click(screen.getByRole('button', { name: 'Beantragen' }))

    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/absences/mine')?.body,
      ).toMatchObject({ kind: 'vacation' })
    })
  })

  it('asks for leave from a server of the version before, which sends no education', async () => {
    const { education: _left, ...before } = year

    serverSays('GET', '/absences/mine?year=2026', before)
    serverSays('POST', '/absences/mine', { ...course('a-5', null), kind: 'vacation' }, 201)
    onSite()

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Beantragen' }))
    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/absences/mine')?.body,
      ).toMatchObject({ kind: 'vacation' })
    })
    expect(screen.queryByRole('radio', { name: /Bildungsurlaub/ })).toBeNull()
  })

  it('offers no taking back of a course that counts as granted', async () => {
    serverSays('GET', '/absences/mine?year=2026', {
      ...year,
      absences: [
        course('a-open', '2026-11-30'),
        { ...course('a-over', '2026-11-15'), firstDay: '2026-12-14', lastDay: '2026-12-18' },
      ],
    })
    render(inQueries(<OwnLeave />))

    expect(
      await screen.findByText(/Gilt als bewilligt: Das Büro hat nicht rechtzeitig geantwortet/),
    ).toBeTruthy()
    const open = screen.getByText(/07\.12\. bis 11\.12\.2026/).closest('li')
    const over = screen.getByText(/14\.12\. bis 18\.12\.2026/).closest('li')

    expect(open && within(open).queryByRole('button', { name: 'Zurückziehen' })).toBeTruthy()
    expect(over && within(over).queryByRole('button', { name: 'Zurückziehen' })).toBeNull()
    expect(
      over &&
        within(over).getByText(/Gilt als bewilligt: Das Büro hat nicht rechtzeitig geantwortet/),
    ).toBeTruthy()
  })

  it('offers a law still to come, with the day it begins', async () => {
    serverSays('GET', '/absences/mine?year=2026', {
      ...year,
      education: {
        ...education,
        state: 'DE-SN',
        stateName: 'Sachsen',
        law: null,
        ahead: { from: '2027-01-01', law: { ...law, days: 3 } },
      },
    })
    serverSays('POST', '/absences/mine', course('a-6', null), 201)
    serverSays(
      'GET',
      '/absences/mine/days?firstDay=2026-11-16&lastDay=2026-11-16&startsAtNoon=false&endsAtNoon=false&kind=education_leave',
      {
        workingHalfDays: 2,
        leaveHalfDays: 2,
        holidays: 0,
        restAfterHalfDays: -2,
        education: { facts: { ...education, law: null, entitledHalfDays: 0 }, terms: null },
      },
    )
    render(inQueries(<LeaveRequest />))

    const choice = await screen.findByRole('radio', { name: /Bildungsurlaub/ })

    expect(
      screen.getByText('3 Tage im Jahr nach dem Gesetz von Sachsen, ab dem 01.01.2027'),
    ).toBeTruthy()

    const user = userEvent.setup()

    await user.click(choice)
    // Days before the law begins: from when it gives leave, and no "0 von 0 Tagen".
    expect(
      await screen.findByText('Bildungsurlaub gibt es hier ab dem 01.01.2027. Wähle Tage ab dann.'),
    ).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Beantragen' }))
    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/absences/mine')?.body,
      ).toMatchObject({ kind: 'education_leave' })
    })
  })

  it('asks for leave only where the state has no such law', async () => {
    serverSays('GET', '/absences/mine?year=2026', {
      ...year,
      education: { ...education, state: 'DE-BY', stateName: 'Bayern', law: null },
    })
    serverSays('POST', '/absences/mine', course('a-3', null), 201)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(inQueries(<LeaveRequest />, client))

    // The year is loaded and rendered, so that the absence below is the loaded one.
    await waitFor(() => {
      expect(client.getQueryState(['absences', 'mine', 2026])?.status).toBe('success')
    })
    expect(await screen.findByRole('button', { name: 'Beantragen' })).toBeTruthy()
    expect(screen.queryByRole('radio', { name: /Bildungsurlaub/ })).toBeNull()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Beantragen' }))
    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/absences/mine')?.body,
      ).toMatchObject({ kind: 'vacation' })
    })
  })
})
