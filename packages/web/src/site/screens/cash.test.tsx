import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { forgetRemovedCashNotes, JobCashNotes } from './cash.js'

/**
 * The card "Barzahlung" at a job on site (#336): the cash noted here with who
 * noted it and whether the office has taken it, and removing a note, which
 * only its author does, with a connection, while the office has not taken it.
 */

let notes: Record<string, unknown>[]
let synchronised = 0
let mayWrite = true

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useRelated: () => notes,
  useSync: () => ({
    isPending: () => false,
    synchronise: () => {
      synchronised += 1

      return Promise.resolve()
    },
  }),
}))

vi.mock('../../app/queries.js', () => ({ useMay: () => mayWrite }))

vi.mock('../../app/tasks.js', () => ({
  usePeople: () => ({
    me: 'u-jonas',
    people: [
      { userId: 'u-jonas', name: 'Jonas Brandt' },
      { userId: 'u-mia', name: 'Mia Lang' },
    ],
  }),
}))

vi.mock('../../app/defects.js', () => ({
  useAuthorName: () => (userId: unknown) => (userId === 'u-mia' ? 'Mia Lang' : 'Jonas Brandt'),
}))

let deleted: string[]

beforeEach(() => {
  forgetRemovedCashNotes()
  synchronised = 0
  mayWrite = true
  deleted = []
  notes = [
    {
      id: 'n-own',
      jobId: 'j-1',
      amountCents: 18_600,
      receivedAt: '2026-10-09T12:10:00.000Z',
      createdBy: 'u-jonas',
      takenAt: null,
      deletedAt: null,
    },
    {
      id: 'n-other',
      jobId: 'j-1',
      amountCents: 5_000,
      receivedAt: '2026-10-09T13:00:00.000Z',
      createdBy: 'u-mia',
      takenAt: null,
      deletedAt: null,
    },
    {
      id: 'n-taken',
      jobId: 'j-1',
      amountCents: 2_000,
      receivedAt: '2026-10-08T09:00:00.000Z',
      createdBy: 'u-jonas',
      takenAt: '2026-10-08T16:00:00.000Z',
      deletedAt: null,
    },
    {
      id: 'n-gone',
      jobId: 'j-1',
      amountCents: 9_900,
      receivedAt: '2026-10-07T09:00:00.000Z',
      createdBy: 'u-jonas',
      takenAt: null,
      deletedAt: '2026-10-07T10:00:00.000Z',
    },
  ]
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      deleted.push(path)

      return Promise.resolve(new Response(null, { status: 204 }))
    }

    return Promise.resolve(new Response('{}', { status: 200 }))
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function mount() {
  render(
    <InRouter>
      <JobCashNotes job={{ id: 'j-1' }} />
    </InRouter>,
  )
}

describe('the cash noted at a job', () => {
  it('shows each note with who noted it and where it stands, and none that was removed', async () => {
    mount()

    expect(await screen.findByText(/186,00\s€ bar erhalten/)).toBeTruthy()
    expect(screen.getByText(/Jonas Brandt, .*noch nicht abgegeben/)).toBeTruthy()
    expect(screen.getByText(/Mia Lang, .*noch nicht abgegeben/)).toBeTruthy()
    expect(screen.getByText(/vom Büro entgegengenommen/)).toBeTruthy()
    expect(screen.queryByText(/99,00\s€/)).toBeNull()
  })

  it('lets its author remove a note the office has not taken, and nobody else', async () => {
    mount()

    // One button: the own note not taken. Not the note of another, not one taken.
    const removing = await screen.findAllByRole('button', { name: 'Vermerk entfernen' })

    expect(removing).toHaveLength(1)

    await userEvent.setup().click(removing[0] as HTMLElement)

    await waitFor(() => {
      expect(deleted).toEqual(['/cash-notes/n-own'])
    })
    expect(synchronised).toBe(1)
    // Gone at once, before the copy on the device hears of it, and still
    // gone when the job is opened again before a sync came through.
    await waitFor(() => {
      expect(screen.queryByText(/186,00\s€ bar erhalten/)).toBeNull()
    })
    cleanup()
    mount()
    expect(await screen.findByText(/50,00\s€ bar erhalten/)).toBeTruthy()
    expect(screen.queryByText(/186,00\s€ bar erhalten/)).toBeNull()
  })

  it('offers neither noting nor removing without the right to note at a job', async () => {
    mayWrite = false
    mount()

    await screen.findByText(/186,00\s€ bar erhalten/)

    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })
})
