import type { TableFile } from '@opengewerk/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { saveFile } from '../../app/save-file.js'
import type { ShownRow } from '../../session/data-import.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { DataImportScreen } from './data-import.js'

/** Master data from a table and into one (#349), on the screen. */

vi.mock('../../app/save-file.js', () => ({ saveFile: vi.fn() }))

const synchronise = vi.fn(() => Promise.resolve())

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<object>()),
  useSync: () => ({ synchronise }),
}))

const file: TableFile = {
  name: 'kunden.xlsx',
  sheets: [
    {
      name: 'Kunden',
      rows: [
        ['Firma', 'Mail', 'Umsatz'],
        ['Krause KG', 'info@krause.example', '12'],
      ],
    },
    { name: 'Leer', rows: [['Irgendwas'], ['x']] },
  ],
}
const planned: readonly ShownRow[] = [
  { line: 2, name: 'Krause KG', state: 'new', reason: null, mayStill: false },
  { line: 3, name: 'Berg', state: 'double', reason: 'Gibt es wohl schon: Berg.', mayStill: true },
  { line: 4, name: '', state: 'refused', reason: '„Name“ fehlt.', mayStill: false },
]

let role: string
let refused: string | null
let refusedAs: number
let refusedAt: string
let plan: readonly ShownRow[]
let held: Promise<void> | null
let heldAt: string
let calls: { readonly method: string; readonly path: string; readonly body: unknown }[]

const open = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <InRouter>
        <DataImportScreen />
      </InRouter>
    </QueryClientProvider>,
  )
const sent = (path: string) => calls.filter((each) => each.path === path).map((each) => each.body)
const choose = async () => {
  await userEvent.upload(
    await screen.findByLabelText('Datei wählen', { selector: 'input' }),
    new File(['x'], 'kunden.xlsx'),
    { applyAccept: false },
  )
  await screen.findByText('kunden.xlsx')
}

beforeEach(() => {
  vi.mocked(saveFile).mockClear()
  synchronise.mockClear()
  role = 'owner'
  refused = null
  refusedAs = 422
  refusedAt = '/data-import'
  plan = planned
  held = null
  heldAt = '/data-import/plan'
  calls = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      method,
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    })

    if (path.startsWith('/data-export/')) {
      return new Response('x', {
        headers: {
          'content-type': path.endsWith('csv')
            ? 'text/csv; charset=utf-8'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
      })
    }

    if (path === heldAt) {
      await held
    }

    if (path === refusedAt && refused !== null) {
      return new Response(JSON.stringify({ message: refused }), { status: refusedAs })
    }

    const answers: Readonly<Record<string, unknown>> = {
      '/api/auth/get-session': {
        user: { id: 'u-1', email: 'moritz@nord.example.de', name: 'Moritz Meister' },
        session: { activeTenantId: 't-1' },
      },
      '/auth/tenants': [aTenantChoice([role])],
      '/data-import/file': file,
      '/data-import/plan': plan,
      '/data-import': { taken: 2, left: 1 },
    }

    return new Response(JSON.stringify(answers[path] ?? {}), { status: 200 })
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('taking a list over', () => {
  it('finds the columns, shows what every row becomes and writes only after that', async () => {
    open()
    await choose()
    expect((screen.getByLabelText('Feld für Firma') as HTMLSelectElement).value).toBe('name')
    expect((screen.getByLabelText('Feld für Umsatz') as HTMLSelectElement).value).toBe('')
    await userEvent.click(screen.getByRole('button', { name: 'Vorschau' }))
    expect(
      await screen.findByText('Neu: 1 Kunde. Wohl schon da: 1. Nicht übernehmbar: 1.'),
    ).toBeTruthy()
    // Shown by the same columns it is written by below.
    expect(sent('/data-import/plan')).toEqual([
      { kind: 'customers', sheet: file.sheets[0], mapping: { name: 0, email: 1 } },
    ])
    expect(sent('/data-import')).toEqual([])
    expect(screen.getByRole('button', { name: '1 Kunde übernehmen' })).toBeTruthy()
    await userEvent.click(screen.getByRole('checkbox', { name: /Zeile 3/ }))
    await userEvent.click(screen.getByRole('button', { name: '2 Kunden übernehmen' }))
    expect(await screen.findByText('2 Kunden übernommen. 1 Zeile blieb außen vor.')).toBeTruthy()
    expect(sent('/data-import')).toEqual([
      { kind: 'customers', sheet: file.sheets[0], mapping: { name: 0, email: 1 }, still: [3] },
    ])
    expect(synchronise).toHaveBeenCalledTimes(1)
    // Written once: nothing is left to press.
    expect(screen.queryByRole('button', { name: /übernehmen$/ })).toBeNull()
  })

  it('offers nothing for a row that is refused, and no preview without the columns it needs', async () => {
    open()
    await choose()
    await userEvent.click(screen.getByRole('button', { name: 'Vorschau' }))

    const table = await screen.findByRole('table', { name: /nicht einfach übernommen/ })

    expect(within(table).getAllByRole('checkbox')).toHaveLength(1)
    expect(within(table).getByText('Bleibt außen vor')).toBeTruthy()
    // Another column: the preview is of the choice before, and goes.
    await userEvent.selectOptions(screen.getByLabelText('Feld für Firma'), '')
    expect(screen.queryByRole('table', { name: /nicht einfach übernommen/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Vorschau' }).hasAttribute('disabled')).toBe(true)
  })

  it('looks the columns up anew for another kind and another sheet', async () => {
    open()
    await choose()
    await userEvent.selectOptions(screen.getByLabelText('Was steht in der Tabelle?'), 'contacts')
    expect((screen.getByLabelText('Feld für Firma') as HTMLSelectElement).value).toBe('customer')
    await userEvent.selectOptions(screen.getByLabelText('Blatt'), '1')
    expect((screen.getByLabelText('Feld für Irgendwas') as HTMLSelectElement).value).toBe('')
  })

  it('says why nothing was written, and lets somebody try again', async () => {
    refused = 'Die Datei passt nicht.'
    open()
    await choose()
    await userEvent.click(screen.getByRole('button', { name: 'Vorschau' }))
    await userEvent.click(await screen.findByRole('button', { name: '1 Kunde übernehmen' }))
    expect(await screen.findByText(refused)).toBeTruthy()
    refused = null
    await userEvent.click(screen.getByRole('button', { name: '1 Kunde übernehmen' }))
    expect(await screen.findByText(/2 Kunden übernommen/)).toBeTruthy()
    expect(sent('/data-import')).toHaveLength(2)
  })

  it('asks for a new preview where the rows may be written already', async () => {
    refused = 'Bad Gateway'
    refusedAs = 502
    open()
    await choose()
    await userEvent.click(screen.getByRole('button', { name: 'Vorschau' }))
    await userEvent.click(await screen.findByRole('checkbox', { name: /Zeile 3/ }))
    await userEvent.click(screen.getByRole('button', { name: '2 Kunden übernehmen' }))
    expect(await screen.findByText(/Vielleicht ist alles schon übernommen/)).toBeTruthy()
    // Nothing to press again, and nothing wanted any more.
    expect(screen.queryByRole('button', { name: /übernehmen$/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Vorschau' }))
    expect(await screen.findByRole('button', { name: '1 Kunde übernehmen' })).toBeTruthy()
  })

  it('shows no preview of columns that were chosen differently meanwhile', async () => {
    let answer = () => undefined as void

    held = new Promise((resolve) => {
      answer = resolve
    })
    open()
    await choose()
    await userEvent.click(screen.getByRole('button', { name: 'Vorschau' }))
    await userEvent.selectOptions(screen.getByLabelText('Feld für Umsatz'), 'notes')
    answer()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Vorschau' }).hasAttribute('disabled')).toBe(false)
    })
    expect(screen.queryByRole('table', { name: /nicht einfach übernommen/ })).toBeNull()
  })

  it('says nothing of a refusal of columns that were chosen differently meanwhile', async () => {
    let answer = () => undefined as void

    held = new Promise((resolve) => {
      answer = resolve
    })
    refused = 'Diese Spalten gehen nicht.'
    refusedAt = '/data-import/plan'
    open()
    await choose()
    await userEvent.click(screen.getByRole('button', { name: 'Vorschau' }))
    await userEvent.selectOptions(screen.getByLabelText('Feld für Umsatz'), 'notes')
    answer()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Vorschau' }).hasAttribute('disabled')).toBe(false)
    })
    expect(screen.queryByText(refused)).toBeNull()
    // The same answer to what is chosen now is said.
    await userEvent.click(screen.getByRole('button', { name: 'Vorschau' }))
    expect(await screen.findByText(refused)).toBeTruthy()
  })

  it('lets every double be wanted, also behind the first ones it shows', async () => {
    plan = Array.from({ length: 201 }, (_, index) => ({
      line: index + 2,
      name: `Berg ${String(index)}`,
      state: 'double' as const,
      reason: 'Gibt es wohl schon: Berg.',
      mayStill: true,
    }))
    open()
    await choose()
    await userEvent.click(screen.getByRole('button', { name: 'Vorschau' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Weitere zeigen' }))
    await userEvent.click(screen.getByRole('checkbox', { name: /Zeile 202\)/ }))
    expect(screen.getByRole('button', { name: '1 Kunde übernehmen' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Weitere zeigen' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '1 Kunde übernehmen' }))
    await screen.findByText(/übernommen\./)
    expect(sent('/data-import')).toMatchObject([{ still: [202] }])
  })

  it('keeps the choice while the rows are written, and says what became of them', async () => {
    let answer = () => undefined as void

    held = new Promise((resolve) => {
      answer = resolve
    })
    heldAt = '/data-import'
    open()
    await choose()
    await userEvent.click(screen.getByRole('button', { name: 'Vorschau' }))
    await userEvent.click(await screen.findByRole('button', { name: '1 Kunde übernehmen' }))

    await userEvent.upload(
      screen.getByLabelText('Datei wählen', { selector: 'input' }),
      new File(['y'], 'andere.xlsx'),
      { applyAccept: false },
    )
    expect(calls.filter((each) => each.path === '/data-import/file')).toHaveLength(1)

    for (const name of ['Was steht in der Tabelle?', 'Blatt', 'Feld für Firma']) {
      expect([name, (screen.getByLabelText(name) as HTMLSelectElement).disabled]).toEqual([
        name,
        true,
      ])
    }

    answer()
    expect(await screen.findByText(/2 Kunden übernommen/)).toBeTruthy()
    // Written: another sheet of the same file may follow.
    expect((screen.getByLabelText('Blatt') as HTMLSelectElement).disabled).toBe(false)
  })
})

describe('taking a list away', () => {
  it('is offered for what somebody may read, in both formats', async () => {
    role = 'bookkeeping'
    open()

    for (const [words, format] of [
      ['CSV', 'csv'],
      ['Excel-Datei', 'xlsx'],
    ] as const) {
      await userEvent.click(
        await screen.findByRole('button', { name: `Kunden als ${words} herunterladen` }),
      )
      await waitFor(() => {
        expect(saveFile).toHaveBeenLastCalledWith(expect.anything(), `Kunden.${format}`)
      })
      expect(calls.at(-1)?.path).toBe(`/data-export/customers?format=${format}`)
    }

    // All it may read and nothing beside: no sites, nothing at one and no articles.
    expect(
      screen
        .getAllByRole('button', { name: / herunterladen$/ })
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(
      ['Kunden', 'Ansprechpartner'].flatMap((list) => [
        `${list} als Excel-Datei herunterladen`,
        `${list} als CSV herunterladen`,
      ]),
    )
    // It creates no customer, and so takes none over.
    expect(screen.queryByText('Was steht in der Tabelle?')).toBeNull()
  })
})
