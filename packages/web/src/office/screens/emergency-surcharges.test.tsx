import type { RoleKey } from '@opengewerk/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { EmergencySurchargesScreen } from './emergency-surcharges.js'

/**
 * The settings of the surcharges of an emergency call (#293): what applies,
 * saving a percentage or a flat amount from the next day possible, and only
 * with the right to change settings.
 */

let calls: { path: string; method: string; body: unknown }[]
let answers: Map<string, unknown>

function mount(...roles: RoleKey[]) {
  answers.set('/api/auth/get-session', {
    user: { id: 'u-1', email: 'chefin@nord.example.de', name: 'Christa Chefin' },
    session: { activeTenantId: 't-1' },
  })
  answers.set('/auth/tenants', [aTenantChoice(roles)])

  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <InRouter>
        <EmergencySurchargesScreen />
      </InRouter>
    </QueryClientProvider>,
  )
}

/** What went out in the one request a save is (#1365): all of it is kept or nothing. */
async function sent() {
  await waitFor(() => {
    expect(calls.filter((call) => call.method === 'POST').map(({ path }) => path)).toEqual([
      '/settings/parameters/together',
    ])
  })

  return (
    calls.find((call) => call.method === 'POST')?.body as {
      settings: { key: string; from: string; value: number }[]
    }
  ).settings
}

/** What a save is answered with where it does not come through, a 503 for one that is lost. */
let refused: number | null

beforeEach(() => {
  calls = []
  refused = null
  answers = new Map()
  answers.set('/settings/parameters', [
    {
      id: 'p-1',
      key: 'emergency.night_flat_cents',
      validFrom: '2026-01-01',
      validUntil: null,
      value: 4500,
      note: null,
    },
  ])

  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : null

    calls.push({ path, method, body })

    if (method === 'POST' && refused !== null) {
      return Promise.resolve(new Response(null, { status: refused }))
    }

    const answer = method === 'POST' ? { id: 'x', ...(body as object) } : (answers.get(path) ?? {})

    return Promise.resolve(
      new Response(JSON.stringify(answer), {
        status: method === 'POST' ? 201 : answers.has(path) ? 200 : 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** What the weekend costs from a day on, as it is read from now on. */
function stands(id: string, validFrom: string, value: number) {
  answers.set('/settings/parameters', [
    {
      id,
      key: 'emergency.weekend_flat_cents',
      validFrom,
      validUntil: null,
      value,
      note: null,
    },
  ])
}

describe('the settings of the surcharges (#293)', () => {
  it('show what applies and save a percentage, the flat amount set to nothing from the same day', async () => {
    mount('owner')

    expect(await screen.findByText(/45,00 € je Einsatz seit dem/)).toBeTruthy()

    const weekend = screen
      .getByRole('heading', { name: 'Wochenende' })
      .closest('section') as HTMLElement

    await userEvent.click(
      within(weekend).getByLabelText('Aufschlag auf die Arbeitszeit', { exact: false }),
    )
    await userEvent.type(within(weekend).getByLabelText('Aufschlag in %'), '50')
    await userEvent.click(within(weekend).getByRole('button', { name: 'Speichern' }))

    expect((await sent()).map((one) => [one.key, one.value])).toEqual([
      ['emergency.weekend_basis_points', 5000],
      ['emergency.weekend_flat_cents', 0],
    ])
  })

  it('apply from the day they are saved on, not from the one the page was opened on (#1378)', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T10:00:00Z') })
    mount('owner')

    const weekend = (await screen.findByRole('heading', { name: 'Wochenende' })).closest(
      'section',
    ) as HTMLElement

    await userEvent.type(within(weekend).getByLabelText('Betrag in €'), '60')
    // The next morning, with nothing touched in between.
    vi.setSystemTime(new Date('2026-12-23T10:00:00Z'))
    stands('mine', '2026-12-23', 6_000)
    await userEvent.click(within(weekend).getByRole('button', { name: 'Speichern' }))

    expect(await within(weekend).findByText('Gespeichert, gilt ab dem 23.12.2026.')).toBeTruthy()
    expect((await sent()).map(({ from }) => from)).toEqual(['2026-12-23', '2026-12-23'])
  })

  it.each([
    ['as they were kept', 503, '2026-12-22', 6_000, 0, true],
    ['not where they were not', 503, '2026-01-01', 4_500, 0, false],
    ['not where it was no', 409, '2026-12-22', 6_000, 0, false],
    // Theirs from the same day, or the same amount from another one.
    ['not where somebody else has set another amount', 503, '2026-12-22', 7_000, 0, false],
    ['not where it stands from another day', 503, '2026-12-21', 6_000, 0, false],
    ['not where only one of the two stands', 503, '2026-12-22', 6_000, 2_500, false],
  ])('are called saved after a lost answer, %s (#1365)', async (...of) => {
    const [, status, validFrom, cents, points, saved] = of

    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T10:00:00Z') })
    mount('owner')

    const weekend = (await screen.findByRole('heading', { name: 'Wochenende' })).closest(
      'section',
    ) as HTMLElement
    const amount = within(weekend).getByLabelText<HTMLInputElement>('Betrag in €')
    const period = (key: string, value: number) => ({
      id: key,
      key: `emergency.weekend_${key}`,
      validFrom,
      validUntil: null,
      value,
      note: null,
    })

    await userEvent.type(amount, '60')
    refused = status
    answers.set('/settings/parameters', [
      period('flat_cents', cents),
      period('basis_points', points),
    ])
    await userEvent.click(within(weekend).getByRole('button', { name: 'Speichern' }))
    await vi.waitFor(() => {
      expect(
        calls.filter(({ method, path }) => method === 'GET' && path === '/settings/parameters'),
      ).toHaveLength(2)
      expect(amount.readOnly).toBe(false)
    })
    expect(within(weekend).queryByText('Gespeichert, gilt ab dem 22.12.2026.') !== null).toBe(saved)
    expect(within(weekend).queryByRole('alert') === null).toBe(saved)
    expect(amount.value).toBe(saved ? '60,00' : '60')
  })

  it.each([
    ['before it is read anew', true, 7_000, '70,00'],
    ['before it is read anew, the same amount from another day', true, 6_000, '60,00'],
    ['later on', false, 7_000, '70,00'],
  ])('are not called saved beside what somebody else has set %s (#1365)', async (...of) => {
    const [, atOnce, cents, shows] = of

    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T10:00:00Z') })
    mount('owner')

    const weekend = (await screen.findByRole('heading', { name: 'Wochenende' })).closest(
      'section',
    ) as HTMLElement
    const amount = () => within(weekend).getByLabelText<HTMLInputElement>('Betrag in €')
    const word = () => within(weekend).queryByText(/^Gespeichert/)
    const theirs = () => {
      stands('theirs', '2026-12-23', cents)
    }

    await userEvent.type(amount(), '60')

    if (atOnce) {
      theirs()
    } else {
      stands('mine', '2026-12-22', 6_000)
    }

    await userEvent.click(within(weekend).getByRole('button', { name: 'Speichern' }))

    if (!atOnce) {
      await vi.waitFor(() => {
        expect([amount().value, amount().readOnly]).toEqual(['60,00', false])
      })
      expect(word()).not.toBeNull()
      theirs()
      act(() => {
        window.dispatchEvent(new Event('visibilitychange'))
      })
    }

    await vi.waitFor(() => {
      expect([amount().value, amount().readOnly]).toEqual([shows, false])
    })
    expect(word()).toBeNull()
  })

  it('are not called saved beside another end of the night either (#1365)', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T10:00:00Z') })
    mount('owner')

    const night = (await screen.findByRole('heading', { name: 'Nacht' })).closest(
      'section',
    ) as HTMLElement
    const until = () => within(night).getByLabelText<HTMLInputElement>('bis')
    const word = () => within(night).queryByText(/^Gespeichert/)
    const period = (id: string, key: string, value: number, validFrom = '2026-12-22') => ({
      id,
      key: `emergency.night_${key}`,
      validFrom,
      validUntil: null,
      value,
      note: null,
    })
    const mine = [
      period('flat', 'flat_cents', 4_500),
      period('percent', 'basis_points', 0),
      period('from', 'from_minute', 1_200),
      period('until', 'until_minute', 300),
    ]

    await userEvent.clear(until())
    await userEvent.type(until(), '05:00')
    answers.set('/settings/parameters', mine)
    await userEvent.click(within(night).getByRole('button', { name: 'Speichern' }))
    await vi.waitFor(() => {
      expect([until().value, until().readOnly, word() === null]).toEqual(['05:00', false, false])
    })
    answers.set('/settings/parameters', [
      ...mine,
      period('theirs', 'until_minute', 420, '2026-12-23'),
    ])
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    await vi.waitFor(() => {
      expect(until().value).toBe('07:00')
    })
    expect(word()).toBeNull()
  })

  it('save the night with its hours', async () => {
    mount('owner')

    const night = (await screen.findByRole('heading', { name: 'Nacht' })).closest(
      'section',
    ) as HTMLElement

    await userEvent.clear(within(night).getByLabelText('Nacht von'))
    await userEvent.type(within(night).getByLabelText('Nacht von'), '19:00')
    await userEvent.click(within(night).getByRole('button', { name: 'Speichern' }))

    expect((await sent()).map((one) => [one.key, one.value])).toEqual([
      ['emergency.night_flat_cents', 4500],
      ['emergency.night_basis_points', 0],
      ['emergency.night_from_minute', 1140],
      ['emergency.night_until_minute', 360],
    ])
  })

  it('are only read without the right to change settings', async () => {
    mount('office')

    expect(await screen.findByText(/45,00 € je Einsatz seit dem/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
  })
})
