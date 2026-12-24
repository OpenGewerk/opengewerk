import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { useMay } from '../../app/queries.js'
import type { IncomeYear } from '../../session/income-statements.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { csvOf, IncomeStatementScreen } from './income-statements.js'

// The button of the PDF asks whether the device is online, which is no question here.
vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useSyncStatus: () => ({ online: true }),
}))

/** The profit as receipts less expenses (EÜR, #341) on the screen and as a file. */

const line = (
  number: number,
  section: string,
  field: string,
  label: string,
  cents: number,
  nondeductible: readonly [string, number] | null = null,
) => ({
  line: number,
  section,
  label,
  field,
  cents,
  nondeductibleField: nondeductible?.[0] ?? null,
  nondeductibleCents: nondeductible?.[1] ?? 0,
})

const year = {
  year: 2026,
  chart: 'skr03',
  form: {
    name: 'Anlage EÜR 2026',
    source: 'BMF, Schreiben vom 01.09.2026, Az. 1',
    url: 'https://x.de/',
    incomeLine: { line: 23, field: '159' },
    expenseLine: { line: 76, field: '199' },
    withdrawals: { line: 107, field: '122' },
    contributions: { line: 108, field: '123' },
  },
  statement: {
    lines: [
      line(15, 'income', '112', 'Umsatzsteuerpflichtige Betriebseinnahmen', 1_000_000),
      line(17, 'income', '140', 'Vereinnahmte Umsatzsteuer', 190_000),
      line(31, 'expenses', '120', 'Ausgaben für eigenes Personal', 400_000),
      line(64, 'limited', '175', 'Bewirtungsaufwendungen', 7_000, ['165', 3_000]),
    ],
    incomeCents: 1_190_000,
    expenseCents: 407_000,
    profitCents: 783_000,
    withdrawalsCents: 50_000,
    contributionsCents: 0,
    outside: [{ account: '2380', name: 'Spenden', cents: 4_000 }],
  },
  pending: false,
} as const satisfies IncomeYear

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
        <IncomeStatementScreen />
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
    ['/income-statements/2026', year],
    ['/income-statements/2027', { year: 2027, chart: 'skr03', form: null, statement: null }],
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

describe('the profit of a year', () => {
  it('has its lines as the form has them, with what lessens no profit beside', async () => {
    shown()

    const limited = within(
      await screen.findByRole('region', { name: 'Beschränkt abziehbare Betriebsausgaben' }),
    )

    expect(limited.getAllByRole('row').slice(1).map(words)).toEqual([
      '64Bewirtungsaufwendungen16530,00 €17570,00 €',
    ])
    expect(words(screen.getByRole('region', { name: 'Gewinn' }))).toContain(
      '7.830,00 €Einnahmen 11.900,00 € (Zeile 23), Ausgaben 4.070,00 € (Zeile 76)',
    )
    expect(words(screen.getByRole('region', { name: 'Grundlage' }))).toContain(
      '2380 Spenden 40,00 €',
    )
    expect(screen.getByText(/nicht abgabefertig/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Betriebseinnahmen' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Raumkosten und Grundstücke' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Als PDF' }).getAttribute('href')).toBe(
      '/income-statements/2026/pdf',
    )
    expect(screen.queryByText(/noch nicht vollständig nachgebucht/)).toBeNull()
  })

  it('says so in the file as well, where payments from before may be missing', async () => {
    const text = await csvOf({ ...year, pending: true }).text()

    expect(text).toContain('Zahlungen von früher sind noch nicht vollständig nachgebucht')
    expect(await csvOf(year).text()).not.toContain('nachgebucht')
  })

  it('says where payments from before may be missing in it', async () => {
    answers.set('/income-statements/2026', { ...year, pending: true })
    shown()
    expect(
      await screen.findByText(/Zahlungen von früher sind noch nicht vollständig nachgebucht/),
    ).toBeTruthy()
  })

  it('saves no figures from before once they could not be read afresh', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <InRouter>
          <IncomeStatementScreen />
        </InRouter>
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('button', { name: 'Als CSV speichern' })).toBeTruthy()
    answers.delete('/income-statements/2026')
    await act(() => client.invalidateQueries({ queryKey: ['income-statements'] }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Als CSV speichern' })).toBeNull()
    })
  })

  it('has none for a year without its form, and is asked for by nobody who may not read it', async () => {
    const { unmount } = shown()

    await userEvent.setup().click(await screen.findByRole('button', { name: '2027' }))
    expect(await screen.findByText(/Vordruck für 2027 ist hier nicht hinterlegt/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Als CSV speichern' })).toBeNull()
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
    expect(calls.some((path) => path.startsWith('/income-statements'))).toBe(false)
  })

  it('goes out as a file with a field to a line', async () => {
    const text = await csvOf(year).text()

    expect(text.replace(String.fromCharCode(0xfeff), '').trimEnd().split('\r\n')).toEqual([
      '"Einnahmenüberschussrechnung 2026";"Anlage EÜR 2026";"Vorschau, nicht abgabefertig"',
      '"Zeile";"Kennzahl";"Bezeichnung";"Betrag in Euro"',
      '"15";"112";"Umsatzsteuerpflichtige Betriebseinnahmen";"10000,00"',
      '"17";"140";"Vereinnahmte Umsatzsteuer";"1900,00"',
      '"31";"120";"Ausgaben für eigenes Personal";"4000,00"',
      '"64";"175";"Bewirtungsaufwendungen";"70,00"',
      '"64";"165";"Nicht abziehbar: Bewirtungsaufwendungen";"30,00"',
      '"23";"159";"Summe Betriebseinnahmen";"11900,00"',
      '"76";"199";"Summe Betriebsausgaben";"4070,00"',
      '"";"";"Gewinn oder Verlust";"7830,00"',
      '"107";"122";"Entnahmen";"500,00"',
      '"108";"123";"Einlagen";"0,00"',
      '"";"2380";"Ohne Zeile: Spenden";"40,00"',
    ])
  })
})
