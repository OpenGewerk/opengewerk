import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { type TaxFirm, taxFirmsKey } from '../../session/tax-firms.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { TaxFirmsScreen } from './tax-firms.js'

/** The connected tax firms (#351), on the screen. */

const connected: TaxFirm = {
  id: 'k-1',
  name: 'Kanzlei Sommer',
  scopes: ['read:ledger', 'read:documents'],
  state: 'connected',
  invitedUntil: '2026-12-20T09:00:00Z',
  connectedAt: '2026-12-19T10:00:00Z',
  lastAccessAt: '2026-12-20T05:00:00Z',
  endedAt: null,
  endedBecause: null,
}

let role: string
let firms: readonly TaxFirm[]
let refused: string | null
/** With what the server answers a question for the firms instead of its content. */
let failing: number | null
let waiting: Promise<void> | null
let queries: QueryClient
let calls: { readonly method: string; readonly path: string; readonly body: unknown }[]

const open = () =>
  render(
    <QueryClientProvider client={queries}>
      <InRouter>
        <TaxFirmsScreen />
      </InRouter>
    </QueryClientProvider>,
  )
const sent = () =>
  calls.filter((each) => each.method !== 'GET').map((each) => [each.method, each.path, each.body])

beforeEach(() => {
  role = 'owner'
  firms = [connected]
  refused = null
  failing = null
  waiting = null
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  calls = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      method,
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    })

    if (waiting !== null && method === 'GET' && path === '/tax-firms') {
      await waiting
    }

    if (failing !== null && method === 'GET' && path === '/tax-firms') {
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Das geht gerade nicht.' }), { status: failing }),
      )
    }

    if (refused !== null && method !== 'GET') {
      return Promise.resolve(new Response(JSON.stringify({ message: refused }), { status: 400 }))
    }

    if (method === 'PUT' || method === 'DELETE') {
      return Promise.resolve(new Response(null, { status: 204 }))
    }

    const answers: Readonly<Record<string, unknown>> = {
      'GET /api/auth/get-session': {
        user: { id: 'u-1', email: 'moritz@nord.example.de', name: 'Moritz Meister' },
        session: { activeTenantId: 't-1' },
      },
      'GET /auth/tenants': [aTenantChoice([role])],
      'GET /tax-firms': firms,
      'POST /tax-firms': {
        id: 'k-2',
        code: 'ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345',
        address: 'https://nord.example.de',
        until: '2026-12-21T09:00:00Z',
      },
    }

    return Promise.resolve(
      new Response(JSON.stringify(answers[`${method} ${path}`] ?? {}), { status: 200 }),
    )
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the tax firms of a business', () => {
  it('are invited with what they may see, and the code is shown with the address', async () => {
    firms = []
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Kanzlei einladen' }))
    await userEvent.click(screen.getByRole('button', { name: 'Code erzeugen' }))
    expect(await screen.findByText('Der Name der Kanzlei fehlt.')).toBeTruthy()
    expect(sent()).toEqual([])
    await userEvent.type(screen.getByLabelText(/Name der Kanzlei/), 'Kanzlei Winter')
    await userEvent.click(screen.getByRole('checkbox', { name: /Belege/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Code erzeugen' }))
    expect((await screen.findByLabelText('Einladungscode')).textContent).toBe(
      'ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345',
    )
    expect(screen.getByLabelText('Adresse').textContent).toBe('https://nord.example.de')
    expect(sent()).toEqual([
      ['POST', '/tax-firms', { name: 'Kanzlei Winter', scopes: ['read:ledger', 'read:periods'] }],
    ])

    // A code that is shown once and was not copied is gone, so the screen says so.
    const copy = screen.getByRole('button', { name: 'Einladungscode kopieren' })
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('no'))

    await userEvent.click(copy)
    expect((await screen.findByRole('alert')).textContent).toContain('von Hand kopieren')
    await userEvent.click(copy)
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull()
    })
    expect(write).toHaveBeenLastCalledWith('ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345')
  })

  it('are cut only after a question', async () => {
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Trennen, Kanzlei Sommer' }))
    expect(sent()).toEqual([])
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Trennen' }),
    )
    await waitFor(() => {
      expect(sent()).toEqual([['DELETE', '/tax-firms/k-1', null]])
    })
  })

  it('see something else from now on, and never nothing at all', async () => {
    open()
    expect(await screen.findByText('Darf sehen: Journal und offene Posten, Belege')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Freigaben ändern, Kanzlei Sommer' }))
    await userEvent.click(screen.getByRole('checkbox', { name: /Journal/ }))
    await userEvent.click(screen.getByRole('checkbox', { name: /Belege/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText(/trenne sie/)).toBeTruthy()
    expect(sent()).toEqual([])
    await userEvent.click(screen.getByRole('checkbox', { name: /Monate/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(sent()).toEqual([['PUT', '/tax-firms/k-1/scopes', { scopes: ['read:periods'] }]])
    })
  })

  it('say why a connection is locked, and offer nothing for one that ended', async () => {
    firms = [
      { ...connected, state: 'ended', endedAt: '2026-12-20T06:00:00Z', endedBecause: 'copied' },
    ]
    open()
    expect(await screen.findByText(/deutet auf eine Kopie hin/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Trennen/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Freigaben/ })).toBeNull()
  })

  it('say what the server refused', async () => {
    refused = 'Diese Verbindung gibt es nicht mehr.'
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Trennen, Kanzlei Sommer' }))
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Trennen' }),
    )
    expect(await screen.findByText(refused)).toBeTruthy()
  })

  it('are not asked for by anybody but the owner', async () => {
    role = 'office'
    open()
    // The sentence stands there before the rights are known as well.
    await waitFor(() => {
      expect(calls.map((each) => each.path)).toContain('/auth/tenants')
      expect(queries.isFetching()).toBe(0)
    })
    expect(screen.getByText('Kanzleien verbindet der Inhaber.')).toBeTruthy()
    expect(calls.map((each) => each.path)).not.toContain('/tax-firms')
  })
})

describe('the firms read anew and not answered', () => {
  const again = 'Noch einmal laden'
  /** Holds the answers from now on until what it gives back is called. */
  const held = () => {
    let free = () => undefined as void

    waiting = new Promise<void>((resolve) => {
      free = resolve
    })

    return () => {
      waiting = null
      free()
    }
  }

  it('are left as they were read, and asked for once more', async () => {
    open()
    await screen.findByText('Verbunden')
    failing = 500
    await act(() => queries.invalidateQueries({ queryKey: taxFirmsKey }))
    expect(await screen.findByRole('button', { name: again })).toBeTruthy()
    expect(screen.getByText('Verbunden')).toBeTruthy()
    failing = null
    firms = [{ ...connected, name: 'Kanzlei Herbst' }]
    await userEvent.click(screen.getByRole('button', { name: again }))
    expect(await screen.findByText('Kanzlei Herbst')).toBeTruthy()
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: again })).toBeNull()
    })
  })

  it('are gone where the server says no to them now', async () => {
    open()
    await screen.findByText('Verbunden')
    failing = 403
    await act(() => queries.invalidateQueries({ queryKey: taxFirmsKey }))
    expect(await screen.findByText('Das geht gerade nicht.')).toBeTruthy()
    expect(screen.queryByText('Verbunden')).toBeNull()
    expect(screen.queryByRole('button', { name: again })).toBeNull()
  })

  it('are asked for once more also where they never came', async () => {
    const answer = held()

    failing = 500
    open()
    // Nothing has failed yet.
    await waitFor(() => {
      expect(calls.map((each) => each.path)).toContain('/tax-firms')
    })
    expect(screen.getByText('Wird geladen.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: again })).toBeNull()
    answer()
    expect(await screen.findByText('Das geht gerade nicht.')).toBeTruthy()

    const answerAnew = held()

    await userEvent.click(screen.getByRole('button', { name: again }))
    expect(await screen.findByText('Wird geladen.')).toBeTruthy()
    // Whoever came by the keyboard is still on it.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: again }))
    failing = null
    answerAnew()
    expect(await screen.findByText('Verbunden')).toBeTruthy()
    expect(screen.queryByRole('button', { name: again })).toBeNull()
  })
})
