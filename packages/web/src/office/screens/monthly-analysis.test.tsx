import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { useMay } from '../../app/queries.js'
import type { MonthlyAnalysisView } from '../../session/monthly-analyses.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { MonthlyAnalysisScreen } from './monthly-analysis.js'

/** The monthly business analysis (BWA, #343) on the screen. */

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useSyncStatus: () => ({ online: true }),
}))

const row = (key: string, label: string, result: boolean, month: number, share: number | null) => ({
  key,
  label,
  result,
  share,
  cents: { month, before: 100, yearBefore: 0, total: month * 2, totalBefore: 0 },
})

const november: MonthlyAnalysisView = {
  period: { year: 2026, month: 11, label: 'November 2026' },
  chart: 'skr03',
  shown: ['month', 'before', 'total'],
  rows: [
    row('revenue', 'Umsatzerlöse', false, 1_000_000, 1000),
    row('output', 'Gesamtleistung', true, 1_000_000, 1000),
    row('personnel', 'Personalkosten', false, 333_000, 333),
    row('preliminary', 'Vorläufiges Ergebnis', true, 667_000, 667),
  ],
  outside: [],
  pending: false,
}

let calls: string[]
let answers: Map<string, unknown>

function signedInAs(rights: readonly string[]) {
  answers.set('/api/auth/get-session', {
    user: { id: 'u-1', email: 'buch@nord.example.de', name: 'Berta Buch' },
    session: { activeTenantId: 't-1' },
  })
  answers.set('/auth/tenants', [aTenantChoice(['bookkeeping'], { rights: [...rights] })])
}

const shown = (
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  beside: React.ReactNode = null,
) =>
  render(
    <QueryClientProvider client={client}>
      <InRouter>
        <MonthlyAnalysisScreen />
        {beside}
      </InRouter>
    </QueryClientProvider>,
  )

/** Says when the rights came in: the screen renders with them in the same pass. */
function RightsIn() {
  return useMay('payment.read') ? <span>Rechte da</span> : null
}

beforeEach(() => {
  calls = []
  answers = new Map<string, unknown>([
    ['/monthly-analyses/2026-11', november],
    ['/monthly-analyses/2026-10', { ...november, chart: null, rows: [] }],
  ])
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00Z') })
  signedInAs(['journal.read'])
  vi.stubGlobal('fetch', (path: string) => {
    calls.push(path)

    return Promise.resolve(
      new Response(JSON.stringify(answers.get(path) ?? {}), {
        status: answers.has(path) ? 200 : 404,
      }),
    )
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const words = (element: Element) => (element.textContent ?? '').replace(/\s+/g, ' ')

describe('the analysis of a month', () => {
  it('opens with the last month that is over, and shows the spans there are books for', async () => {
    shown()
    await screen.findByRole('table')
    expect(screen.getAllByRole('row').map(words)).toEqual([
      'BezeichnungMonat%Vormonatseit Januar',
      'Umsatzerlöse10.000,00 €100,0 %1,00 €20.000,00 €',
      'Gesamtleistung10.000,00 €100,0 %1,00 €20.000,00 €',
      'Personalkosten3.330,00 €33,3 %1,00 €6.660,00 €',
      'Vorläufiges Ergebnis6.670,00 €66,7 %1,00 €13.340,00 €',
    ])
    expect(screen.getByRole('link', { name: 'Als PDF' }).getAttribute('href')).toBe(
      '/monthly-analyses/2026-11/pdf',
    )
    expect(screen.queryByText(/noch nicht vollständig nachgebucht/)).toBeNull()
  })

  it('says where a payment from before may be missing in it', async () => {
    answers.set('/monthly-analyses/2026-11', { ...november, pending: true })
    shown()
    expect(
      await screen.findByText(/Zahlungen von früher sind noch nicht vollständig nachgebucht/),
    ).toBeTruthy()
  })

  it('names what has no row with the spans it moved in, also where this year has none of it', async () => {
    answers.set('/monthly-analyses/2026-11', {
      ...november,
      outside: [
        {
          account: '8500',
          name: 'Provisionen',
          cents: { month: 0, before: -12_300, yearBefore: 0, total: -45_600, totalBefore: 0 },
        },
      ],
    })
    shown()
    expect(
      await screen.findByText(
        /Ohne Zeile: 8500 Provisionen Vormonat 123,00\s€, seit Januar 456,00\s€$/,
      ),
    ).toBeTruthy()
  })

  it('has no PDF without a chart, and is asked for by nobody who may not read it', async () => {
    const { unmount } = shown()

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Oktober 2026' }))
    expect(await screen.findByText(/noch keinen Kontenrahmen/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Als PDF' })).toBeNull()
    unmount()
    calls = []
    signedInAs(['payment.read'])

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    shown(client, <RightsIn />)
    expect(
      await screen.findByText(/Sehen können sie Inhaber, Buchhaltung und Steuerberater/),
    ).toBeTruthy()
    // The sentence stands before the rights came in. Once they did, the screen has them as
    // well, and whatever they let ask has asked by the time every query rests.
    expect(await screen.findByText('Rechte da')).toBeTruthy()
    await waitFor(() => {
      expect(calls).toContain('/auth/tenants')
      expect(client.isFetching()).toBe(0)
    })
    expect(calls.some((path) => path.startsWith('/monthly-analyses'))).toBe(false)
  })
})
