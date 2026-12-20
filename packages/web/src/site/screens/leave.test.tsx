import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { LeaveCard, OwnLeave } from './leave.js'

/**
 * One's own leave on site (#288) is not on the device: without a network the
 * screen says so instead of showing an old state, and without a file of one's
 * own it says who makes one.
 */

function inQueries(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return (
    <QueryClientProvider client={client}>
      <InRouter>{node}</InRouter>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-01T10:00:00Z') })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('one’s own leave on site', () => {
  it('says that it needs a network when there is none', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    render(inQueries(<OwnLeave />))

    expect(
      await screen.findByText(
        'Ohne Netz lässt sich dein Urlaub nicht ansehen und kein Antrag stellen.',
      ),
    ).toBeTruthy()
  })

  it('says who makes the file when there is none of one’s own', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } }),
      ),
    )
    render(inQueries(<OwnLeave />))

    expect(await screen.findByText(/noch keine Akte\. Das Büro legt sie an/)).toBeTruthy()
  })

  describe('asked for in one year for the next', () => {
    const counted = {
      startsAtNoon: false,
      endsAtNoon: false,
      note: null,
      answer: null,
      decidedAt: null,
      arbitrationAt: null,
      workingHalfDays: 6,
      leaveHalfDays: 6,
      sickHalfDays: 0,
      holidays: 0,
      terms: null,
      personId: 'p1',
    }
    const year = {
      person: { id: 'p1', name: 'Anna Weber', joinedOn: null, leftOn: null },
      year: 2026,
      state: 'DE-SN',
      leave: {
        entitledHalfDays: 60,
        carriedHalfDays: 0,
        approvedHalfDays: 0,
        requestedHalfDays: 0,
        restHalfDays: 60,
      },
      restBefore: 0,
      absences: [],
    }
    const later = [
      {
        ...counted,
        id: 'a1',
        kind: 'education_leave',
        state: 'requested',
        firstDay: '2027-03-15',
        lastDay: '2027-03-17',
      },
    ]
    let calls: string[]

    function answering(body: unknown) {
      calls = []
      vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? 'GET'} ${input}`)

        return Promise.resolve(
          init?.method === 'DELETE'
            ? new Response(null, { status: 204 })
            : new Response(JSON.stringify(body), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
        )
      })
    }

    it('stands in a list of its own and goes from it once it is taken back', async () => {
      answering({ ...year, later })
      render(inQueries(<OwnLeave />))

      const title = await screen.findByText('Deine Abwesenheiten ab 2027')
      const list = title.closest('section') as HTMLElement

      expect(within(list).getByText(/15\.03\. bis 17\.03\.2027/)).toBeTruthy()
      expect(screen.getByText('Deine Abwesenheiten 2026')).toBeTruthy()
      // The server lists it no more from here on, and the screen asks it again.
      const waiting = calls

      answering({ ...year, later: [] })
      calls = waiting
      await userEvent.click(within(list).getByRole('button', { name: 'Zurückziehen' }))
      expect(calls.filter((call) => call.startsWith('DELETE'))).toEqual([
        expect.stringMatching(/\/absences\/mine\/a1$/),
      ])
      await waitFor(() => {
        expect(screen.queryByText('Deine Abwesenheiten ab 2027')).toBeNull()
      })
    })

    it('names the year it begins in as well, where it ends in another', async () => {
      const over = { ...later[0], firstDay: '2027-12-27', lastDay: '2028-01-04' }

      answering({ ...year, later: [over] })
      render(inQueries(<OwnLeave />))
      expect(await screen.findByText(/27\.12\.2027 bis 04\.01\.2028/)).toBeTruthy()
    })

    it('is named on "Zeiten" while it waits for the office', async () => {
      answering({ ...year, later })
      render(inQueries(<LeaveCard />))

      expect(
        await screen.findByText('Am 15.03. bis 17.03.2027 wartet dein Antrag auf das Büro.'),
      ).toBeTruthy()
    })

    it('has no list of its own without one, nor from a server of the version before', async () => {
      for (const body of [{ ...year, later: [] }, year]) {
        answering(body)
        const { unmount } = render(inQueries(<OwnLeave />))

        expect(await screen.findByText('Deine Abwesenheiten 2026')).toBeTruthy()
        expect(screen.queryByText('Deine Abwesenheiten ab 2027')).toBeNull()
        unmount()
      }
    })
  })
})
