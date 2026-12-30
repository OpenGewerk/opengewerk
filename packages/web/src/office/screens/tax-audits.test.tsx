import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { saveFile } from '../../app/save-file.js'
import { auditDataKey, type TaxAudit, taxAuditsKey } from '../../session/tax-audits.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { AuditDataScreen, TaxAuditsScreen } from './tax-audits.js'

/** The audit of the tax office (#345), on the screen. */

vi.mock('../../app/save-file.js', () => ({ saveFile: vi.fn() }))

const audit: TaxAudit = {
  id: 'a-1',
  from: '2024-01-01' as never,
  until: '2024-12-31' as never,
  openUntil: '2099-01-31' as never,
  closedAt: null,
  exportedAt: null,
}

let answers: Map<string, unknown>
let failing: boolean
/** With what the server answers a question for the audits instead of its content. */
let refusing: number | null
/** What a change waits for before the server answers it. */
let waiting: Promise<void>
let queries: QueryClient
let calls: { readonly method: string; readonly path: string; readonly body: unknown }[]

function signedInAs(role: string) {
  answers.set('/api/auth/get-session', {
    user: { id: 'u-1', email: 'paul@finanzamt.example', name: 'Paul Prüfer' },
    session: { activeTenantId: 't-1' },
  })
  answers.set('/auth/tenants', [aTenantChoice([role])])
}

const open = (page: ReactNode) =>
  render(
    <QueryClientProvider client={queries}>
      <InRouter>{page}</InRouter>
    </QueryClientProvider>,
  )

const sent = () =>
  calls.filter((each) => each.method !== 'GET').map((each) => [each.method, each.path, each.body])
const asked = () =>
  calls.map((each) => each.path).filter((path) => path.startsWith('/tax-audit-data/'))

beforeEach(() => {
  vi.mocked(saveFile).mockClear()
  failing = false
  refusing = null
  waiting = Promise.resolve()
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  calls = []
  answers = new Map<string, unknown>([
    ['/tax-audits', [audit]],
    ['/tax-audit-data', [audit]],
  ])
  signedInAs('owner')
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      method,
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    })

    if (refusing !== null && ['/tax-audits', '/tax-audit-data'].includes(path)) {
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Das geht gerade nicht.' }), { status: refusing }),
      )
    }

    if (failing && path.startsWith('/tax-audit-data/a-1/')) {
      return Promise.resolve(new Response('{}', { status: 500 }))
    }

    if (path === '/tax-audits/a-1/files') {
      return Promise.resolve(
        failing
          ? new Response(JSON.stringify({ message: 'Das geht gerade nicht.' }), { status: 500 })
          : new Response('PK', { headers: { 'content-type': 'application/zip' } }),
      )
    }

    const answer = path.startsWith('/tax-audit-data/a-1/')
      ? {
          rows: path.includes('/journal')
            ? [
                {
                  entry: '2024-1',
                  position: 1,
                  bookedOn: '2024-05-02',
                  account: path.includes('page=1') ? '4220' : '4210',
                  amount: 50_000,
                },
              ]
            : [{ account: '4210', name: 'Miete' }],
          total: 250,
        }
      : answers.get(path)

    return Promise.resolve(
      method === 'GET'
        ? new Response(JSON.stringify(answer ?? {}), { status: answer === undefined ? 404 : 200 })
        : waiting.then(() => new Response(null, { status: 204 })),
    )
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('an audit in the office', () => {
  it('is set up with its days, and not without the last day of the access', async () => {
    open(<TaxAuditsScreen />)
    await userEvent.click(await screen.findByRole('button', { name: 'Prüfung anlegen' }))

    const dialog = within(screen.getByRole('dialog'))

    await userEvent.click(dialog.getByRole('button', { name: 'Anlegen' }))
    expect(dialog.getByText('Es fehlt der Tag, bis zu dem der Prüfer Zugang hat.')).toBeTruthy()
    await userEvent.clear(dialog.getByLabelText(/Prüfungszeitraum von/))
    await userEvent.type(dialog.getByLabelText(/Prüfungszeitraum von/), '2023-01-01')
    await userEvent.clear(dialog.getByLabelText(/Prüfungszeitraum bis/))
    await userEvent.type(dialog.getByLabelText(/Prüfungszeitraum bis/), '2024-12-31')
    await userEvent.type(dialog.getByLabelText(/Zugang für den Prüfer bis/), '2099-03-31')
    await userEvent.click(dialog.getByRole('button', { name: 'Anlegen' }))
    await waitFor(() => {
      expect(sent()).toEqual([
        [
          'POST',
          '/tax-audits',
          { from: '2023-01-01', until: '2024-12-31', openUntil: '2099-03-31' },
        ],
      ])
    })
  })

  it('keeps its days while it is sent, and lets them be changed after a refusal', async () => {
    open(<TaxAuditsScreen />)
    await userEvent.click(await screen.findByRole('button', { name: 'Prüfung anlegen' }))

    const dialog = within(screen.getByRole('dialog'))
    const last = dialog.getByLabelText(/Zugang für den Prüfer bis/)
    const held = () => last.closest('fieldset')?.disabled
    let answer = () => {}

    const days = [/Prüfungszeitraum von/, /Prüfungszeitraum bis/, /Zugang für den Prüfer bis/]
    const typed = ['2022-04-01', '2023-06-30', '2099-03-31']

    for (const [at, label] of days.entries()) {
      await userEvent.clear(dialog.getByLabelText(label))
      await userEvent.type(dialog.getByLabelText(label), typed[at] ?? '')
    }

    refusing = 409
    await userEvent.click(dialog.getByRole('button', { name: 'Anlegen' }))
    expect(await dialog.findByText('Das geht gerade nicht.')).toBeTruthy()
    expect(held()).toBe(false)
    expect(days.map((label) => dialog.getByLabelText<HTMLInputElement>(label).value)).toEqual(typed)
    refusing = null
    waiting = new Promise((resolve) => {
      answer = resolve
    })
    await userEvent.click(dialog.getByRole('button', { name: 'Anlegen' }))
    expect(held()).toBe(true)
    answer()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(sent().at(-1)?.[2]).toEqual({ from: typed[0], until: typed[1], openUntil: typed[2] })
  })

  it('hands over its data as one file, and says so where that fails', async () => {
    open(<TaxAuditsScreen />)

    const button = await screen.findByRole('button', { name: /^Daten herunterladen/ })

    failing = true
    await userEvent.click(button)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(saveFile).not.toHaveBeenCalled()
    failing = false
    await userEvent.click(button)
    await waitFor(() => {
      expect(saveFile).toHaveBeenCalledWith(expect.anything(), 'Betriebsprüfung.zip')
    })
    expect(sent()).toEqual([
      ['POST', '/tax-audits/a-1/files', null],
      ['POST', '/tax-audits/a-1/files', null],
    ])
  })

  it('is ended only after a question', async () => {
    open(<TaxAuditsScreen />)
    await userEvent.click(await screen.findByRole('button', { name: /^Zugang beenden/ }))
    expect(sent()).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Beenden' }))
    await waitFor(() => {
      expect(sent()).toEqual([['PUT', '/tax-audits/a-1/closed', {}]])
    })
  })

  it('is nothing for an office that does not keep the books', async () => {
    signedInAs('office')
    open(<TaxAuditsScreen />)
    // Until it knows who is there, the screen says so to everybody.
    await waitFor(() => {
      expect(queries.isFetching()).toBe(0)
      expect(calls.map((each) => each.path)).toContain('/auth/tenants')
    })
    expect(screen.getByText('Betriebsprüfungen sehen Inhaber und Buchhaltung.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Prüfung anlegen' })).toBeNull()
  })
})

describe('the tables of the auditor', () => {
  beforeEach(() => {
    signedInAs('tax_auditor')
  })

  it('are searched, sorted and turned over by the server', async () => {
    const sorted = () =>
      screen.getAllByRole('columnheader').flatMap((head) => head.getAttribute('aria-sort') ?? [])

    open(<AuditDataScreen />)
    expect(await screen.findByText('1 bis 100 von 250')).toBeTruthy()
    // The server counts in cents and writes a day as a machine does.
    expect(screen.getByRole('cell', { name: /^500,00/ })).toBeTruthy()
    expect(screen.getByRole('cell', { name: '02.05.2024' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Weiter' }))
    expect(await screen.findByText('101 bis 200 von 250')).toBeTruthy()
    // The rows are those of the page, and no part of them is cut off here.
    expect(await screen.findByText('4220')).toBeTruthy()
    expect(screen.queryByText('4210')).toBeNull()
    // Another order begins at its first page.
    await userEvent.click(screen.getByRole('button', { name: 'Nach Betrag sortieren' }))
    expect(sorted()).toEqual(['ascending'])
    await userEvent.click(screen.getByRole('button', { name: 'Nach Betrag sortieren' }))
    expect(sorted()).toEqual(['descending'])
    await userEvent.type(screen.getByLabelText('Suchen nach'), 'M')
    await userEvent.click(screen.getByRole('button', { name: 'Suchen' }))
    await waitFor(() => {
      expect(asked()).toEqual([
        '/tax-audit-data/a-1/journal?page=0',
        '/tax-audit-data/a-1/journal?page=1',
        '/tax-audit-data/a-1/journal?page=0&sort=amount&down=0',
        '/tax-audit-data/a-1/journal?page=0&sort=amount&down=1',
        '/tax-audit-data/a-1/journal?page=0&find=M&sort=amount&down=1',
      ])
    })
  })

  it('are sorted on a phone as well, where the rows are cards without heads', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    open(<AuditDataScreen />)
    expect(await screen.findByText('1 bis 100 von 250')).toBeTruthy()
    expect(screen.queryByRole('columnheader')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Weiter' }))
    expect(await screen.findByText('101 bis 200 von 250')).toBeTruthy()
    await userEvent.selectOptions(screen.getByLabelText('Sortieren nach'), 'Betrag')
    await userEvent.click(await screen.findByRole('button', { name: 'Aufsteigend' }))
    expect(await screen.findByRole('button', { name: 'Absteigend' })).toBeTruthy()
    await userEvent.selectOptions(
      screen.getByLabelText('Sortieren nach'),
      'Reihenfolge der Tabelle',
    )
    expect(screen.queryByRole('button', { name: /steigend$/ })).toBeNull()
    expect(asked()).toEqual([
      '/tax-audit-data/a-1/journal?page=0',
      '/tax-audit-data/a-1/journal?page=1',
      '/tax-audit-data/a-1/journal?page=0&sort=amount&down=0',
      '/tax-audit-data/a-1/journal?page=0&sort=amount&down=1',
      '/tax-audit-data/a-1/journal?page=0',
    ])
  })

  it('are asked for again where the same search is sent after a failure', async () => {
    failing = true
    open(<AuditDataScreen />)
    await waitFor(() => {
      expect(asked()).toHaveLength(1)
    })
    failing = false
    await userEvent.click(screen.getByRole('button', { name: 'Suchen' }))
    expect(await screen.findByText('1 bis 100 von 250')).toBeTruthy()

    // Blanks around it make no other search, and none that is never sent.
    failing = true
    await userEvent.type(screen.getByLabelText('Suchen nach'), 'Miete')
    await userEvent.click(screen.getByRole('button', { name: 'Suchen' }))
    await waitFor(() => {
      expect(screen.queryByText('1 bis 100 von 250')).toBeNull()
    })
    failing = false
    await userEvent.type(screen.getByLabelText('Suchen nach'), ' ')
    await userEvent.click(screen.getByRole('button', { name: 'Suchen' }))
    expect(await screen.findByText('1 bis 100 von 250')).toBeTruthy()
    expect(asked().slice(2)).toEqual([
      '/tax-audit-data/a-1/journal?page=0&find=Miete',
      '/tax-audit-data/a-1/journal?page=0&find=Miete',
    ])
  })

  it('stay where they are read anew and it fails, with a way to ask again', async () => {
    open(<AuditDataScreen />)
    expect(await screen.findByText('1 bis 100 von 250')).toBeTruthy()
    failing = true
    await act(() => queries.refetchQueries({ queryKey: auditDataKey }))

    const again = await screen.findByRole('button', { name: 'Noch einmal laden' })

    expect(screen.getByRole('cell', { name: '02.05.2024' })).toBeTruthy()
    expect(screen.getByText('1 bis 100 von 250')).toBeTruthy()
    failing = false
    await userEvent.click(again)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Noch einmal laden' })).toBeNull()
    })
    expect(screen.getByRole('cell', { name: '02.05.2024' })).toBeTruthy()
  })

  it('go back from a page that failed to the one before it', async () => {
    open(<AuditDataScreen />)
    expect(await screen.findByText('4210')).toBeTruthy()
    failing = true
    await userEvent.click(screen.getByRole('button', { name: 'Weiter' }))
    await waitFor(() => {
      expect(screen.queryByRole('table')).toBeNull()
    })
    expect(screen.getByRole('button', { name: 'Weiter' }).getAttribute('aria-disabled')).toBe(
      'true',
    )
    failing = false
    await userEvent.click(screen.getByRole('button', { name: 'Zurück' }))
    expect(await screen.findByText('1 bis 100 von 250')).toBeTruthy()
    expect(screen.getByText('4210')).toBeTruthy()
  })

  it('say that nothing is open', async () => {
    answers.set('/tax-audit-data', [])
    open(<AuditDataScreen />)
    expect(await screen.findByText(/Gerade ist keine Prüfung offen/)).toBeTruthy()
    expect(asked()).toEqual([])
  })
})

describe('audits read anew and not answered', () => {
  const again = 'Noch einmal laden'
  const anew = () => act(() => queries.invalidateQueries({ queryKey: taxAuditsKey }))
  const auditors = () =>
    act(() => queries.invalidateQueries({ queryKey: auditDataKey, exact: true }))

  it.each([
    ['one', [audit], 'Zugang bis 31.01.2099'],
    ['none', [], 'Es ist noch keine Betriebsprüfung angelegt.'],
  ])('leave what the office read before, with %s', async (_, before, text) => {
    answers.set('/tax-audits', before)
    open(<TaxAuditsScreen />)
    await screen.findByText(text)
    expect(screen.queryByRole('button', { name: again })).toBeNull()
    refusing = 500
    await anew()
    expect(await screen.findByRole('button', { name: again })).toBeTruthy()
    expect(screen.getByText(text)).toBeTruthy()
    refusing = null
    await userEvent.click(screen.getByRole('button', { name: again }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: again })).toBeNull()
    })
  })

  it('leave the auditor the table and what is typed', async () => {
    signedInAs('tax_auditor')
    open(<AuditDataScreen />)
    await userEvent.type(await screen.findByLabelText('Suchen nach'), 'Miete')
    expect((await screen.findAllByText('2024-1')).length).toBeGreaterThan(0)
    refusing = 500
    await auditors()
    expect(await screen.findByRole('button', { name: again })).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Suchen nach').value).toBe('Miete')
    expect(screen.getAllByText('2024-1').length).toBeGreaterThan(0)
  })

  it('say above that none is open as well that this is from before', async () => {
    answers.set('/tax-audit-data', [])
    signedInAs('tax_auditor')
    open(<AuditDataScreen />)
    await screen.findByText(/^Gerade ist keine Prüfung offen/)
    refusing = 500
    await auditors()
    expect(await screen.findByRole('button', { name: again })).toBeTruthy()
    expect(screen.getByText(/^Gerade ist keine Prüfung offen/)).toBeTruthy()
  })

  it('are gone where the server says no to them now', async () => {
    open(<TaxAuditsScreen />)
    await screen.findByText('Zugang bis 31.01.2099')
    refusing = 403
    await anew()
    expect(await screen.findByText('Das geht gerade nicht.')).toBeTruthy()
    expect(screen.queryByText('Zugang bis 31.01.2099')).toBeNull()
    cleanup()

    refusing = null
    signedInAs('tax_auditor')
    queries.clear()
    open(<AuditDataScreen />)
    await screen.findByLabelText('Suchen nach')
    refusing = 403
    await auditors()
    expect(await screen.findByText('Das geht gerade nicht.')).toBeTruthy()
    expect(screen.queryByLabelText('Suchen nach')).toBeNull()
    expect(screen.queryByText(/^Zeitraum/)).toBeNull()
  })
})
