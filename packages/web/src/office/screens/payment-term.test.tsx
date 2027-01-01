import type { RoleKey } from '@opengewerk/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { PaymentTermScreen, paymentTermOn } from './payment-term.js'
import { aTenantChoice } from '../../session/test-tenants.js'

/**
 * The screen "Zahlungsziel": how many days a customer has to pay, for every
 * document that states no term of its own. Set from today on by the owner,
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

const periods = [
  {
    id: 'p-1',
    key: 'invoice.payment_term_days',
    validFrom: '2026-01-01',
    validUntil: '2026-08-31',
    value: 14,
    note: null,
  },
  {
    id: 'p-2',
    key: 'invoice.payment_term_days',
    validFrom: '2026-09-01',
    validUntil: null,
    value: 30,
    note: null,
  },
] as const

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

describe('the QR code for the transfer (#1468)', () => {
  const codeSince = (validFrom: string, value: number) => ({
    id: `c-${validFrom}`,
    key: 'invoice.transfer_code',
    validFrom,
    validUntil: null,
    value,
    note: null,
  })

  it('is on before anything was set, and is switched off from today', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [...periods])
    render(inQueries(<PaymentTermScreen />))

    expect(await screen.findByText('An, die Vorgabe von OpenGewerk.')).toBeTruthy()

    serverSays('GET', '/settings/parameters', [...periods, codeSince('2026-09-22', 0)])
    await userEvent.setup().click(screen.getByRole('button', { name: 'Ausschalten' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
        key: 'invoice.transfer_code',
        from: '2026-09-22',
        value: 0,
        note: null,
        over: null,
      })
    })
    expect(await screen.findByText('Aus seit dem 22.09.2026.')).toBeTruthy()
    // The payment term beside it stays what it was, and nobody sent one.
    expect(screen.getByText(/^30 Tage/)).toBeTruthy()
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('says that a second change on one day begins the day after', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [codeSince('2026-09-22', 0)])
    render(inQueries(<PaymentTermScreen />))

    expect(await screen.findByText('Aus seit dem 22.09.2026.')).toBeTruthy()
    serverSays('GET', '/settings/parameters', [
      codeSince('2026-09-22', 0),
      codeSince('2026-09-23', 1),
    ])
    await userEvent.setup().click(screen.getByRole('button', { name: 'Einschalten' }))

    expect(await screen.findByText('An ab dem 23.09.2026.')).toBeTruthy()
    expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      key: 'invoice.transfer_code',
      from: '2026-09-23',
      value: 1,
    })
  })

  it('says why the server refused it only until the next attempt', async () => {
    signedInAs('owner')
    serverSays('POST', '/settings/parameters', { message: 'Das geht heute nicht.' }, 400)
    render(inQueries(<PaymentTermScreen />))

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Ausschalten' }))
    expect(await screen.findByText('Das geht heute nicht.')).toBeTruthy()

    // The next one is on its way, and nobody knows yet how it ends.
    const answered = globalThis.fetch

    vi.stubGlobal('fetch', (input: RequestInfo, init?: RequestInit) =>
      init?.method === 'POST' ? new Promise<Response>(() => undefined) : answered(input, init),
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'Ausschalten' }))
    expect(await screen.findByRole('button', { name: 'Einen Moment' })).toBeTruthy()
    expect(screen.queryByText('Das geht heute nicht.')).toBeNull()
  })

  it('says at once why the server refused it, while the settings are read anew', async () => {
    signedInAs('owner')
    serverSays('POST', '/settings/parameters', { message: 'Das hat schon jemand geändert.' }, 409)
    render(inQueries(<PaymentTermScreen />))

    const change = await screen.findByRole('button', { name: 'Ausschalten' })
    const answered = globalThis.fetch

    vi.stubGlobal('fetch', (input: RequestInfo, init?: RequestInit) =>
      init?.method === 'POST' ? answered(input, init) : new Promise<Response>(() => undefined),
    )
    await userEvent.setup().click(change)
    expect(await screen.findByText('Das hat schon jemand geändert.')).toBeTruthy()
  })

  it('is switched on again, and only by the owner', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [codeSince('2026-09-01', 0)])

    const { unmount } = render(inQueries(<PaymentTermScreen />))

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Einschalten' }))
    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
        key: 'invoice.transfer_code',
        value: 1,
      })
    })
    unmount()

    signedInAs('office')
    render(inQueries(<PaymentTermScreen />))
    expect(await screen.findByText('Aus seit dem 01.09.2026.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Einschalten' })).toBeNull()
  })
})

describe('the payment term, as the owner sets it', () => {
  it('shows the default before anything was set, and saves a new term from today', async () => {
    signedInAs('owner')
    render(inQueries(<PaymentTermScreen />))

    expect(await screen.findByText('14 Tage, die Vorgabe von OpenGewerk.')).toBeTruthy()

    const days = await screen.findByLabelText('Tage')
    const user = userEvent.setup()
    await user.clear(days)
    await user.type(days, '30')
    serverSays('GET', '/settings/parameters', [
      { ...periods.at(-1), validFrom: '2026-09-22', value: 30 },
    ])
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
        key: 'invoice.payment_term_days',
        from: '2026-09-22',
        value: 30,
        note: null,
        over: null,
      })
    })
    expect(await screen.findByRole('status')).toBeTruthy()
  })

  it('says what applies since when, and how it was before', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', periods)
    render(inQueries(<PaymentTermScreen />))

    expect(await screen.findByText('30 Tage seit dem 01.09.2026.')).toBeTruthy()
    expect(screen.getByText('Ab 01.01.2026: 14 Tage')).toBeTruthy()
    expect(screen.getByText('Ab 01.09.2026: 30 Tage')).toBeTruthy()
  })

  it('follows what somebody else set as long as nobody types here, and keeps what was typed', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', periods)
    render(inQueries(<PaymentTermScreen />))

    const field = await screen.findByLabelText<HTMLInputElement>('Tage')
    const user = userEvent.setup()
    const setTo = async (value: number, from: string) => {
      serverSays('GET', '/settings/parameters', [
        ...periods.slice(0, -1),
        { ...periods.at(-1), id: `p-${String(value)}`, validFrom: from, value },
      ])
      await act(() => queries.invalidateQueries())
    }

    expect(field.value).toBe('30')
    // Saved as it stood here, it would take back what a colleague has just set.
    await setTo(21, '2026-09-10')
    await waitFor(() => {
      expect(field.value).toBe('21')
    })
    expect(screen.getByRole('button', { name: 'Speichern' })).toHaveProperty('disabled', true)

    await user.clear(field)
    await user.type(field, '10')
    await setTo(45, '2026-09-15')
    expect(await screen.findByText(/seit dem 15\.09\.2026/)).toBeTruthy()
    expect(field.value).toBe('10')
  })

  it('shows what was saved in its own words, and follows it from there', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', periods)
    render(inQueries(<PaymentTermScreen />))

    const field = await screen.findByLabelText<HTMLInputElement>('Tage')
    const user = userEvent.setup()

    await user.clear(field)
    await user.type(field, '014')
    serverSays('GET', '/settings/parameters', [
      ...periods.slice(0, -1),
      { ...periods.at(-1), id: 'p-9', value: 14 },
    ])
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText(/^Gespeichert/)).toBeTruthy()
    await waitFor(() => {
      expect(field.value).toBe('14')
    })

    serverSays('GET', '/settings/parameters', [
      ...periods.slice(0, -1),
      { ...periods.at(-1), id: 'p-10', value: 21 },
    ])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(field.value).toBe('21')
    })
    // That one was not saved here.
    expect(screen.queryByText(/^Gespeichert/)).toBeNull()
    // With the focus on it, it says so and stays in reach.
    expect(screen.getByRole('button', { name: 'Speichern' }).getAttribute('aria-disabled')).toBe(
      'true',
    )
  })

  it('refuses what no document may state, before anything is sent', async () => {
    signedInAs('owner')
    render(inQueries(<PaymentTermScreen />))

    const days = await screen.findByLabelText('Tage')
    const user = userEvent.setup()
    await user.clear(days)
    await user.type(days, '400')

    expect(
      screen.getByText('Das Zahlungsziel liegt zwischen 0 und 365 Tagen, 0 heißt sofort zahlbar.'),
    ).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('says why the server refused the change', async () => {
    signedInAs('owner')
    serverSays(
      'POST',
      '/settings/parameters',
      { message: 'Für invoice.payment_term_days gilt bereits ein Wert ab 2026-09-22.' },
      400,
    )
    render(inQueries(<PaymentTermScreen />))

    const days = await screen.findByLabelText('Tage')
    const user = userEvent.setup()
    await user.clear(days)
    await user.type(days, '21')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Für invoice.payment_term_days gilt bereits ein Wert ab 2026-09-22.',
    )
  })
})

describe('the payment term, as the office sees it', () => {
  it('is shown with nothing to press', async () => {
    signedInAs('office')
    serverSays('GET', '/settings/parameters', periods)
    render(inQueries(<PaymentTermScreen />))

    expect(await screen.findByText('30 Tage seit dem 01.09.2026.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
  })
})

describe('the term of a day', () => {
  it('is the period that covered it, or the default before any', () => {
    expect(paymentTermOn(periods, '2026-05-10')).toBe(14)
    expect(paymentTermOn(periods, '2026-09-01')).toBe(30)
    expect(paymentTermOn(periods, '2025-12-31')).toBe(14)
    expect(paymentTermOn([], '2026-09-22')).toBe(14)
  })
})
