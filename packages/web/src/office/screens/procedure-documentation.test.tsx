import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { saveFile } from '../../app/save-file.js'
import { type ProcedureDocumentation, proceduresKey } from '../../session/procedures.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { ProcedureDocumentationScreen } from './procedure-documentation.js'

/** The documentation of the procedures (#346), on the screen. */

vi.mock('../../app/save-file.js', () => ({ saveFile: vi.fn() }))

let kept: ProcedureDocumentation
let role: string
let found: number | null
/** With what the server answers a question for the documentation instead of its content. */
let failing: number | null
let queries: QueryClient
let calls: { readonly method: string; readonly path: string; readonly body: unknown }[]

const open = () =>
  render(
    <QueryClientProvider client={queries}>
      <InRouter>
        <ProcedureDocumentationScreen />
      </InRouter>
    </QueryClientProvider>,
  )
const sent = () =>
  calls.filter((each) => each.method !== 'GET').map((each) => [each.method, each.path, each.body])

beforeEach(() => {
  vi.mocked(saveFile).mockClear()
  calls = []
  role = 'owner'
  found = null
  failing = null
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  kept = {
    notes: { paper: 'Im Ordner', controls: null, outside: null, operation: null },
    versions: [
      {
        id: 'v-2',
        number: 2,
        changed: ['Nummernkreise'],
        program: '0.12.0',
        createdAt: '2026-12-20T02:00:00Z',
      },
      { id: 'v-1', number: 1, changed: [], program: null, createdAt: '2026-12-01T02:00:00Z' },
    ],
  }
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      method,
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    })

    if (failing !== null && method === 'GET' && path === '/procedure-documentation') {
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Das geht gerade nicht.' }), { status: failing }),
      )
    }

    if (path.endsWith('/pdf')) {
      return Promise.resolve(
        new Response('%PDF-1.7', { headers: { 'content-type': 'application/pdf' } }),
      )
    }

    if (method === 'PUT' && typeof init?.body === 'string') {
      const notes = JSON.parse(init.body) as Partial<ProcedureDocumentation['notes']>

      kept = { ...kept, notes: { ...kept.notes, ...notes } }
    }

    const answer =
      path === '/api/auth/get-session'
        ? {
            user: { id: 'u-1', email: 'moritz@nord.example.de', name: 'Moritz Meister' },
            session: { activeTenantId: 't-1' },
          }
        : path === '/auth/tenants'
          ? [aTenantChoice([role])]
          : method === 'POST'
            ? { number: found }
            : kept

    return Promise.resolve(
      method === 'PUT'
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify(answer), { status: 200 }),
    )
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the documentation of the procedures', () => {
  it('lists its versions with what changed, and hands each over as a PDF', async () => {
    open()

    const table = await screen.findByRole('table')

    expect(within(table).getByText('Nummernkreise')).toBeTruthy()
    expect(within(table).getByText('Erste Fassung')).toBeTruthy()

    for (const number of ['1', '2']) {
      await userEvent.click(
        within(table).getByRole('button', { name: `Fassung ${number} als PDF herunterladen` }),
      )
      await waitFor(() => {
        expect(saveFile).toHaveBeenLastCalledWith(
          expect.anything(),
          `Verfahrensdokumentation Fassung ${number}.pdf`,
        )
      })
      expect(calls.at(-1)?.path).toBe(`/procedure-documentation/versions/v-${number}/pdf`)
    }
  })

  it('compares at once where somebody asks, and says what came of it', async () => {
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Jetzt abgleichen' }))
    expect(
      await screen.findByText('Seit der letzten Fassung hat sich nichts geändert.'),
    ).toBeTruthy()
    found = 3
    kept = {
      ...kept,
      versions: [
        {
          id: 'v-3',
          number: 3,
          changed: ['Steuern'],
          program: '0.12.0',
          createdAt: '2026-12-21T10:00:00Z',
        },
        ...kept.versions,
      ],
    }
    await userEvent.click(screen.getByRole('button', { name: 'Jetzt abgleichen' }))
    expect(await screen.findByText('Fassung 3 ist da.')).toBeTruthy()
    expect(sent().map(([method, path]) => [method, path])).toEqual([
      ['POST', '/procedure-documentation/versions'],
      ['POST', '/procedure-documentation/versions'],
    ])
    // The new one stands in the list without loading the page anew.
    expect(
      await screen.findByRole('button', { name: 'Fassung 3 als PDF herunterladen' }),
    ).toBeTruthy()
  })

  it('keeps the texts that were typed, and names the ones that are missing', async () => {
    open()
    expect(
      await screen.findByText(/Es fehlt noch: Kontrollen, Andere Programme, Betrieb des Servers\./),
    ).toBeTruthy()
    for (const [label, text] of [
      ['Kontrollen', 'Jeden Freitag'],
      ['Andere Programme', 'Lohn bei der Kanzlei'],
      ['Betrieb des Servers', 'Im Büro'],
    ] as const) {
      await userEvent.type(screen.getByLabelText(label), text)
    }

    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    // What nobody touched is not sent: somebody else may be at it.
    await waitFor(() => {
      expect(sent()).toEqual([
        [
          'PUT',
          '/procedure-documentation/notes',
          {
            controls: 'Jeden Freitag',
            outside: 'Lohn bei der Kanzlei',
            operation: 'Im Büro',
          },
        ],
      ])
    })
    await screen.findByText('Gespeichert.')
    expect(
      ['Kontrollen', 'Andere Programme', 'Betrieb des Servers'].map(
        (label) => screen.getByLabelText<HTMLTextAreaElement>(label).value,
      ),
    ).toEqual(['Jeden Freitag', 'Lohn bei der Kanzlei', 'Im Büro'])
    await userEvent.type(screen.getByLabelText('Belege auf Papier'), ' 2026')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(sent().at(-1)?.[2]).toEqual({ paper: 'Im Ordner 2026' })
    })
  })

  it('is only read where somebody may not change the settings', async () => {
    role = 'office'
    open()
    await screen.findByRole('table')
    expect(screen.queryByRole('button', { name: 'Jetzt abgleichen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()

    for (const label of [
      'Belege auf Papier',
      'Kontrollen',
      'Andere Programme',
      'Betrieb des Servers',
    ]) {
      expect([label, screen.getByLabelText(label).hasAttribute('readonly')]).toEqual([label, true])
    }
  })
})

describe('the documentation read anew and not answered', () => {
  const again = 'Noch einmal laden'
  const paper = () => screen.getByLabelText<HTMLTextAreaElement>('Belege auf Papier')
  /** Whether nothing can be changed or sent, by the browser and not by a look of the fields. */
  const held = () => paper().closest('fieldset')?.disabled

  it('leaves what is typed, and takes no change until it is read anew', async () => {
    open()
    await screen.findByLabelText('Belege auf Papier')
    await userEvent.type(paper(), ', Raum 2')
    expect(held()).toBe(false)
    failing = 500
    await act(() => queries.invalidateQueries({ queryKey: proceduresKey }))
    expect(await screen.findByText(/Ändern lässt es sich erst wieder/)).toBeTruthy()
    expect(held()).toBe(true)
    failing = null
    await userEvent.click(screen.getByRole('button', { name: again }))
    await waitFor(() => {
      expect(held()).toBe(false)
    })
    expect(paper().value).toBe('Im Ordner, Raum 2')
  })

  it('stays locked after the texts are saved until it shows them', async () => {
    open()
    await screen.findByLabelText('Belege auf Papier')
    await userEvent.type(paper(), ', Raum 2')
    failing = 500
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await userEvent.click(await screen.findByRole('button', { name: again }))
    expect(paper().readOnly).toBe(true)
    expect(paper().value).toBe('Im Ordner, Raum 2')
    expect(screen.queryByText('Gespeichert.')).toBeNull()

    failing = null
    kept = { ...kept, notes: { ...kept.notes, paper: 'Im Ordner, Raum 2' } }
    await userEvent.click(await screen.findByRole('button', { name: again }))
    expect(await screen.findByText('Gespeichert.')).toBeTruthy()
    expect(paper().readOnly).toBe(false)
    expect(paper().value).toBe('Im Ordner, Raum 2')
  })

  it('is gone where the server says no to it now', async () => {
    open()
    await screen.findByLabelText('Belege auf Papier')
    failing = 403
    await act(() => queries.invalidateQueries({ queryKey: proceduresKey }))
    expect(await screen.findByText('Das geht gerade nicht.')).toBeTruthy()
    expect(screen.queryByLabelText('Belege auf Papier')).toBeNull()
  })
})
