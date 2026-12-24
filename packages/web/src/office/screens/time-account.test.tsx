import type { AccountDay, IsoDate } from '@opengewerk/domain'
import { addDays } from '@opengewerk/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { type ReactNode, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { AccountPanel } from './time-account.js'

/**
 * The time account in the office (#289): the months of a year with what came
 * over from the year before and where the account stands, asked of the server
 * for the person chosen; and why there is none without a file.
 */

function inQueries(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return (
    <QueryClientProvider client={client}>
      <InRouter>{node}</InRouter>
    </QueryClientProvider>
  )
}

const asked: string[] = []

function serving(body: Record<string, unknown>) {
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    asked.push(String(input))

    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
  })
}

function year(): AccountDay[] {
  const all: AccountDay[] = []

  for (let on = '2026-01-01' as IsoDate; on <= '2026-12-31'; on = addDays(on, 1)) {
    const weekday = new Date(`${on}T12:00:00Z`).getUTCDay() % 6 !== 0

    all.push({
      on,
      targetMinutes: weekday ? 480 : 0,
      workedMinutes: weekday ? (on.endsWith('-02') ? 570 : 480) : 0,
      counted: on <= '2026-11-04',
    })
  }

  return all
}

beforeEach(() => {
  asked.length = 0
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-05T10:00:00Z') })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the time account in the office', () => {
  it('shows the months of the year after what came over, and where the account stands', async () => {
    serving({
      hasFile: true,
      startsOn: '2023-03-01',
      countedUntil: '2026-11-04',
      carriedThrough: null,
      state: 'DE-BW',
      balanceBeforeMinutes: 390,
      paidOut: [],
      balanceMinutes: 1485,
      days: year(),
    })
    render(inQueries(<AccountPanel userId="anna" />))

    const table = await screen.findByRole('table', { name: 'Zeitkonto 2026 nach Monaten' })
    const rows = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => row.textContent)

    expect(rows[0]).toBe('Übertrag aus 2025+6:30 Std.')
    expect(rows.at(-1)).toBe('November, bis 04.11.24:00 Std.25:30 Std.+1:30 Std.+20:00 Std.')
    expect(screen.getByText('Stand bis gestern, 04.11.2026: +24:45 Std.')).toBeTruthy()
    expect(asked.some((url) => url.includes('userId=anna&from=2026-01-01&to=2026-12-31'))).toBe(
      true,
    )
  })

  it('begins where it was summed up to, and offers no year before (#1329)', async () => {
    serving({
      hasFile: true,
      startsOn: '2023-03-01',
      countedUntil: '2026-11-04',
      carriedThrough: '2025-11-30',
      state: 'DE-BW',
      balanceBeforeMinutes: 390,
      paidOut: [],
      balanceMinutes: 390,
      days: year().map((each) => ({ ...each, counted: false })),
    })
    render(inQueries(<AccountPanel userId="anna" />))

    const years = within(await screen.findByRole('group', { name: 'Jahr' }))

    expect(years.getAllByRole('button').map((each) => each.textContent)).toEqual(['2025', '2026'])
    fireEvent.click(years.getByRole('button', { name: '2025' }))

    const table = await screen.findByRole('table', { name: 'Zeitkonto 2025 nach Monaten' })

    expect(asked.at(-1)).toContain('from=2025-01-01&to=2025-12-31')
    expect(
      within(table).getByRole('row', { name: /^Stand am 30\.11\.2025/ }).textContent,
    ).toContain('+6:30 Std.')
  })

  it('leads back out of a year the account of the next person does not reach (#1329)', async () => {
    const account = {
      hasFile: true,
      startsOn: '2023-03-01',
      countedUntil: '2026-11-04',
      carriedThrough: null,
      state: 'DE-BW',
      balanceBeforeMinutes: 0,
      paidOut: [],
      balanceMinutes: 0,
      days: [],
    }
    const offered = async () =>
      within(await screen.findByRole('group', { name: 'Jahr' }))
        .getAllByRole('button')
        .map((each) => each.textContent)

    // The panel stays while the person above it changes, as on the screen.
    function OfSomebody() {
      const [userId, setUserId] = useState('anna')

      return (
        <>
          <button
            onClick={() => {
              setUserId('lena')
            }}
          >
            Lena
          </button>
          <AccountPanel userId={userId} />
        </>
      )
    }

    serving(account)
    render(inQueries(<OfSomebody />))

    expect(await offered()).toEqual(['2023', '2024', '2025', '2026'])
    fireEvent.click(screen.getByRole('button', { name: '2025' }))
    await screen.findByRole('table', { name: 'Zeitkonto 2025 nach Monaten' })

    // Summed up to the end of 2025, only this year is left to choose.
    serving({ ...account, carriedThrough: '2025-12-31' })
    fireEvent.click(screen.getByRole('button', { name: 'Lena' }))
    await vi.waitFor(async () => {
      expect(await offered()).toEqual(['2025', '2026'])
    })
    fireEvent.click(screen.getByRole('button', { name: '2026' }))
    await screen.findByRole('table', { name: 'Zeitkonto 2026 nach Monaten' })
    expect(asked.at(-1)).toContain('userId=lena&from=2026-01-01')
    expect(screen.queryByRole('group', { name: 'Jahr' })).toBeNull()
  })

  it('takes what was paid out off where the account stands, and names it at its month', async () => {
    serving({
      hasFile: true,
      startsOn: '2023-03-01',
      countedUntil: '2026-11-04',
      carriedThrough: null,
      state: 'DE-BW',
      balanceBeforeMinutes: 390,
      paidOut: [{ month: '2026-10', minutes: 600 }],
      balanceMinutes: 600,
      days: year(),
    })
    render(inQueries(<AccountPanel userId="anna" />))

    const table = await screen.findByRole('table', { name: 'Zeitkonto 2026 nach Monaten' })
    const rowOf = (month: string) =>
      within(table)
        .getAllByRole('row')
        .find((row) => row.textContent.startsWith(month))?.textContent

    expect(rowOf('Oktober')).toMatch(/^Oktober10:00 Std\. ausgezahlt.*\+8:30 Std\.$/)
    expect(rowOf('September')).not.toContain('ausgezahlt')
    expect(rowOf('September')).toMatch(/\+17:00 Std\.$/)
    // Ten hours less than without it, in the month after as well, and where the server has it.
    expect(rowOf('November')).toMatch(/\+10:00 Std\.$/)
    expect(screen.getByText('Stand bis gestern, 04.11.2026: +10:00 Std.')).toBeTruthy()
    cleanup()
    // On a telephone the months are cards, which say the same.
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    render(inQueries(<AccountPanel userId="anna" />))

    const cardOf = (month: string) =>
      screen.getAllByRole('listitem').find((card) => card.textContent.startsWith(month))
        ?.textContent

    await screen.findByRole('list', { name: 'Zeitkonto 2026 nach Monaten' })
    expect(cardOf('Oktober')).toMatch(/ · 10:00 Std\. ausgezahlt · Stand \+8:30 Std\./)
    expect(cardOf('September')).not.toContain('ausgezahlt')
    expect(cardOf('September')).toMatch(/ · Stand \+17:00 Std\./)
    expect(cardOf('November')).toMatch(/ · Stand \+10:00 Std\./)
  })

  it('says why there is none without a file', async () => {
    serving({
      hasFile: false,
      startsOn: null,
      countedUntil: null,
      carriedThrough: null,
      state: 'DE-BW',
      balanceBeforeMinutes: 0,
      paidOut: [],
      balanceMinutes: 0,
      days: [],
    })
    render(inQueries(<AccountPanel userId="lena" />))

    expect(
      await screen.findByText(/keine Akte\. Ohne vereinbarte Arbeitszeit gibt es kein Zeitkonto/),
    ).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })
})
