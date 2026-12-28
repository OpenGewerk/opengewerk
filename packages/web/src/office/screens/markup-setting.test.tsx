import type { RoleKey } from '@opengewerk/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { MarkupSettingScreen } from './markup-setting.js'
import { aTenantChoice } from '../../session/test-tenants.js'

/**
 * The screen "Aufschlag auf Material" (#463): what comes on an article's
 * purchase price to make its selling price. Set from today on by the owner,
 * seen by the office.
 */

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
}

let queries: QueryClient
let calls: Call[]
let answers: Map<string, { status: number; body: unknown }>

function serverSays(method: string, path: string, body: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body })
}

function inQueries(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  queries = client

  // In a router, for the links at the side of every settings screen (#219).
  return (
    <QueryClientProvider client={client}>
      <InRouter>{node}</InRouter>
    </QueryClientProvider>
  )
}

function signedInAs(...roles: RoleKey[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'chefin@nord.example.de', name: 'Christa Chefin' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(roles)])
}

beforeEach(() => {
  calls = []
  answers = new Map()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-22T10:00:00Z') })

  serverSays('GET', '/settings/parameters', [])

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

const periods = [
  {
    id: 'p-1',
    key: 'material.markup_basis_points',
    validFrom: '2026-01-01',
    validUntil: '2026-08-31',
    value: 2000,
    note: null,
  },
  {
    id: 'p-2',
    key: 'material.markup_basis_points',
    validFrom: '2026-09-01',
    validUntil: null,
    value: 2500,
    note: null,
  },
] as const

describe('the markup on material, as the owner sets it', () => {
  it('says that none is set, and saves one in hundredths of a percent from today', async () => {
    signedInAs('owner')
    render(inQueries(<MarkupSettingScreen />))

    expect(await screen.findByText('Noch kein Aufschlag eingestellt.')).toBeTruthy()

    const markup = await screen.findByLabelText('Aufschlag')
    const user = userEvent.setup()
    await user.type(markup, '22,5')
    serverSays('GET', '/settings/parameters', [
      { ...periods.at(-1), validFrom: '2026-09-22', value: 2250 },
    ])
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
        key: 'material.markup_basis_points',
        from: '2026-09-22',
        value: 2250,
        note: null,
        over: null,
      })
    })
    expect(
      await screen.findByText('Gespeichert. Die Verkaufspreise rechnen sich im Hintergrund neu.'),
    ).toBeTruthy()
  })

  it('says what applies since when, and how it was before', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', periods)
    render(inQueries(<MarkupSettingScreen />))

    expect(await screen.findByText('25 % seit dem 01.09.2026.')).toBeTruthy()
    expect(screen.getByText('Ab 01.01.2026: 20 %')).toBeTruthy()
    expect((screen.getByLabelText('Aufschlag') as HTMLInputElement).value).toBe('25')
  })

  it('follows what somebody else set as long as nobody types here, and keeps what was typed', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', periods)
    render(inQueries(<MarkupSettingScreen />))

    const field = await screen.findByLabelText<HTMLInputElement>('Aufschlag')
    const user = userEvent.setup()
    const setTo = async (value: number, from: string) => {
      serverSays('GET', '/settings/parameters', [
        ...periods.slice(0, -1),
        { ...periods.at(-1), id: `p-${String(value)}`, validFrom: from, value },
      ])
      await act(() => queries.invalidateQueries())
    }

    expect(field.value).toBe('25')
    // Saved as it stood here, it would take back what a colleague has just set.
    await setTo(3000, '2026-09-10')
    await waitFor(() => {
      expect(field.value).toBe('30')
    })
    expect(screen.getByRole('button', { name: 'Speichern' })).toHaveProperty('disabled', true)

    await user.clear(field)
    await user.type(field, '27,5')
    await setTo(3500, '2026-09-15')
    expect(await screen.findByText(/seit dem 15\.09\.2026/)).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Aufschlag').value).toBe('27,5')
  })

  it('shows what was saved in its own words, and follows it from there', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', periods)
    render(inQueries(<MarkupSettingScreen />))

    const field = await screen.findByLabelText<HTMLInputElement>('Aufschlag')
    const user = userEvent.setup()

    await user.clear(field)
    await user.type(field, '22,50')
    serverSays('GET', '/settings/parameters', [
      ...periods.slice(0, -1),
      { ...periods.at(-1), id: 'p-9', value: 2250 },
    ])
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText(/^Gespeichert/)).toBeTruthy()
    await waitFor(() => {
      expect(field.value).toBe('22,5')
    })

    serverSays('GET', '/settings/parameters', [
      ...periods.slice(0, -1),
      { ...periods.at(-1), id: 'p-10', value: 3000 },
    ])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(field.value).toBe('30')
    })
    // That one was not saved here.
    expect(screen.queryByText(/^Gespeichert/)).toBeNull()
    // With the focus on it, it says so and stays in reach.
    const button = screen.getByRole('button', { name: 'Speichern' })

    expect(button.getAttribute('aria-disabled')).toBe('true')
    await user.click(button)
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('refuses a markup out of range, before anything is sent', async () => {
    signedInAs('owner')
    render(inQueries(<MarkupSettingScreen />))

    const markup = await screen.findByLabelText('Aufschlag')
    const user = userEvent.setup()
    await user.type(markup, '22,555')

    expect(
      screen.getByText(
        'Ein Aufschlag liegt zwischen 0 und 1.000 % und hat höchstens zwei Stellen nach dem Komma.',
      ),
    ).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })
})

describe('the markup on material, as the office sees it', () => {
  it('shows what applies with nothing to change', async () => {
    signedInAs('office')
    serverSays('GET', '/settings/parameters', periods)
    render(inQueries(<MarkupSettingScreen />))

    expect(await screen.findByText('25 % seit dem 01.09.2026.')).toBeTruthy()
    expect(screen.queryByLabelText('Aufschlag')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
  })
})

describe('the markup on the metal surcharge (#462)', () => {
  it('is off until the owner switches it on, from today', async () => {
    signedInAs('owner')
    render(inQueries(<MarkupSettingScreen />))

    expect(
      await screen.findByText('Aus: der Metallzuschlag geht ohne Aufschlag in den Einzelpreis.'),
    ).toBeTruthy()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Einschalten' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
        key: 'material.markup_on_metal',
        from: '2026-09-22',
        value: 1,
        note: null,
        over: null,
      })
    })
  })

  it('says since when it is on, and the office cannot switch it', async () => {
    signedInAs('office')
    serverSays('GET', '/settings/parameters', [
      ...periods,
      {
        id: 'm-1',
        key: 'material.markup_on_metal',
        validFrom: '2026-09-01',
        validUntil: null,
        value: 1,
        note: null,
      },
    ])
    render(inQueries(<MarkupSettingScreen />))

    expect(
      await screen.findByText(
        'An seit dem 01.09.2026: auch auf den Metallzuschlag kommt der Aufschlag.',
      ),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ausschalten' })).toBeNull()
  })
})
