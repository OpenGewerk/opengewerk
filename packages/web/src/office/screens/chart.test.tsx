import type { RoleKey } from '@opengewerk/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import type { ChartView } from '../../session/chart.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { ChartScreen } from './chart.js'

/**
 * The chart of accounts of a business (#320) on its screen: the owner
 * chooses and keeps own accounts, the office sees the same without anything
 * to press, and what the server refuses stands on the screen in its words.
 */

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
}

let calls: Call[]
let answers: Map<string, { status: number; body: unknown }>

function serverSays(method: string, path: string, body: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body })
}

function signedInAs(...roles: RoleKey[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'chefin@nord.example.de', name: 'Christa Chefin' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(roles)])
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  render(
    <QueryClientProvider client={client}>
      <InRouter>
        <ChartScreen />
      </InRouter>
    </QueryClientProvider>,
  )
}

const kept: ChartView = {
  chart: 'skr03',
  accounts: [
    {
      number: '8400',
      name: 'Erlöse 19 % USt',
      kind: 'Ertrag',
      euer: 'Umsatzsteuerpflichtige Betriebseinnahmen',
      vat: 'Umsätze zum allgemeinen Steuersatz',
      bwa: 'Umsatzerlöse',
    },
    { number: '1200', name: 'Bank', kind: 'Aktivkonto', euer: null, vat: null, bwa: null },
  ],
  own: [
    {
      id: 'a-1',
      number: '4986',
      name: 'Arbeitskleidung',
      kind: 'Aufwand',
      euer: 'Übrige Betriebsausgaben',
      vat: null,
      bwa: 'Sonstige Kosten',
    },
  ],
}

beforeEach(() => {
  calls = []
  answers = new Map()
  serverSays('GET', '/settings/chart', kept)

  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    })

    const answer = answers.get(`${method} ${path}`) ?? { status: 200, body: {} }

    return Promise.resolve(
      new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a business without a chart', () => {
  it('chooses one, and only then sees the accounts', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { chart: null, accounts: [], own: [] })
    serverSays('PUT', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    mount()

    expect(await screen.findByText('Noch kein Kontenrahmen gewählt.')).toBeTruthy()
    expect(screen.queryByRole('table', { name: 'Konten, die OpenGewerk bebucht' })).toBeNull()

    await userEvent.click(screen.getByRole('radio', { name: 'SKR04' }))
    // What the server holds once the choice is made, read again after it.
    serverSays('GET', '/settings/chart', { ...kept, chart: 'skr04', own: [] })
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    expect(await screen.findByText('Gewählt: SKR04.')).toBeTruthy()
    expect(calls.find((call) => call.method === 'PUT')).toMatchObject({
      path: '/settings/chart',
      body: { chart: 'skr04' },
    })
    expect(
      await screen.findByRole('table', { name: 'Konten, die OpenGewerk bebucht' }),
    ).toBeTruthy()
  })
})

describe('a choice on its way', () => {
  it('holds the chart where it is, so that no newer choice is lost when it lands', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { chart: null, accounts: [], own: [] })

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(JSON.stringify({ ...kept, chart: 'skr04', own: [] }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            }
          })
        : answered(path, init),
    )
    mount()

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    const skr03 = screen.getByRole('radio', { name: 'SKR03' })

    await waitFor(() => {
      expect(skr03.hasAttribute('disabled') || skr03.closest('fieldset')?.disabled).toBe(true)
    })
    land?.()
  })

  it('shows what the server took and says so when the chart cannot be read again', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    serverSays('PUT', '/settings/chart', {
      chart: 'skr04',
      accounts: [
        {
          number: '4400',
          name: 'Erlöse 19 % USt',
          kind: 'Ertrag',
          euer: 'Umsatzsteuerpflichtige Betriebseinnahmen',
          vat: 'Umsätze zum allgemeinen Steuersatz',
          bwa: 'Umsatzerlöse',
        },
      ],
      own: [],
    })
    mount()

    await userEvent.click(await screen.findByRole('radio', { name: 'SKR04' }))
    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))

    expect(
      await screen.findByText('Der Kontenrahmen ist gespeichert, ließ sich aber nicht neu laden.'),
    ).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'SKR04', checked: true })).toBeTruthy()
    expect(screen.queryByText('Gespeichert.')).toBeNull()
    // The server holds SKR04 now: that stands as chosen with its accounts, and going back to SKR03
    // is a change to send.
    expect(screen.getByText('Gewählt: SKR04.')).toBeTruthy()

    const table = screen.getByRole('table', { name: 'Konten, die OpenGewerk bebucht' })

    expect(within(table).getByRole('row', { name: /4400/ })).toBeTruthy()
    expect(within(table).queryByRole('row', { name: /8400/ })).toBeNull()

    // A button that keeps the focus is locked with aria-disabled, one without it with disabled.
    const locked = () => {
      const button = screen.getByRole('button', { name: 'Speichern' })

      return button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true'
    }

    expect(locked()).toBe(true)

    await userEvent.click(screen.getByRole('radio', { name: 'SKR03' }))

    expect(locked()).toBe(false)
  })
})

describe('the accounts', () => {
  it('show where each goes in the reports, and "keine" where it has no place', async () => {
    signedInAs('owner')
    mount()

    const table = await screen.findByRole('table', { name: 'Konten, die OpenGewerk bebucht' })
    const revenue = within(table).getByRole('row', { name: /8400/ })
    const bank = within(table).getByRole('row', { name: /1200/ })

    expect(within(revenue).getByText('Umsätze zum allgemeinen Steuersatz')).toBeTruthy()
    expect(within(bank).getAllByText('keine')).toHaveLength(3)
  })

  it('show an own account among the automatic accounts with its group in the VAT return', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/chart', {
      ...kept,
      own: [
        {
          id: 'a-2',
          number: '8401',
          name: 'Erlöse Montage',
          kind: 'Ertrag',
          euer: 'Umsatzsteuerpflichtige Betriebseinnahmen',
          vat: 'Umsätze zum allgemeinen Steuersatz',
          bwa: 'Umsatzerlöse',
        },
      ],
    })
    mount()

    const table = await screen.findByRole('table', { name: 'Eigene Konten' })
    const own = within(table).getByRole('row', { name: /8401/ })

    expect(within(own).getByText('Umsätze zum allgemeinen Steuersatz')).toBeTruthy()
  })
})

describe('the office', () => {
  it('sees the chart and the accounts with nothing to press', async () => {
    signedInAs('office')
    mount()

    expect(await screen.findByText('Gewählt: SKR03.')).toBeTruthy()
    expect(await screen.findByText('Arbeitskleidung')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Umbenennen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Entfernen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Konto anlegen' })).toBeNull()
    expect(
      screen.getByRole('radio', { name: 'SKR04' }).hasAttribute('disabled') ||
        screen.getByRole('radio', { name: 'SKR04' }).closest('fieldset')?.disabled,
    ).toBe(true)
  })
})

describe('an own account', () => {
  it('is sent with its number and name, and a refusal stands on the screen', async () => {
    signedInAs('owner')
    serverSays(
      'POST',
      '/settings/chart/accounts',
      { message: 'Das Konto 4986 gibt es schon.' },
      409,
    )
    mount()

    await userEvent.type(await screen.findByLabelText('Kontonummer'), '4986')
    await userEvent.type(screen.getByLabelText('Bezeichnung'), 'Schutzkleidung')
    await userEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Das Konto 4986 gibt es schon.')
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      path: '/settings/chart/accounts',
      body: { number: '4986', name: 'Schutzkleidung' },
    })
  })

  it('takes a new name and shows it in the list', async () => {
    signedInAs('owner')
    serverSays('PATCH', '/settings/chart/accounts/a-1', kept)
    mount()

    await userEvent.click(await screen.findByRole('button', { name: 'Umbenennen' }))

    const field = screen.getByLabelText('Neue Bezeichnung für 4986')

    await userEvent.clear(field)
    await userEvent.type(field, 'Arbeitskleidung und Schutzausrüstung')
    serverSays('GET', '/settings/chart', {
      ...kept,
      own: [{ ...kept.own[0]!, name: 'Arbeitskleidung und Schutzausrüstung' }],
    })
    await userEvent.click(within(field.closest('form')!).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PATCH')).toMatchObject({
        path: '/settings/chart/accounts/a-1',
        body: { name: 'Arbeitskleidung und Schutzausrüstung' },
      })
    })

    const own = screen.getByRole('table', { name: 'Eigene Konten' })

    expect(await within(own).findByText('Arbeitskleidung und Schutzausrüstung')).toBeTruthy()
    expect(within(own).queryByLabelText('Neue Bezeichnung für 4986')).toBeNull()
  })

  it('is removed only after the question', async () => {
    signedInAs('owner')
    serverSays('DELETE', '/settings/chart/accounts/a-1', { ...kept, own: [] })
    mount()

    await userEvent.click(await screen.findByRole('button', { name: 'Entfernen' }))

    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)

    const question = screen.getByRole('alertdialog', { name: 'Konto 4986 entfernen?' })

    serverSays('GET', '/settings/chart', { ...kept, own: [] })
    await userEvent.click(within(question).getByRole('button', { name: 'Entfernen' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'DELETE')?.path).toBe(
        '/settings/chart/accounts/a-1',
      )
    })
  })

  it('stands in the list when it was kept but the chart cannot be read again', async () => {
    signedInAs('owner')
    serverSays('POST', '/settings/chart/accounts', {
      ...kept,
      own: [
        ...kept.own,
        {
          id: 'a-2',
          number: '4987',
          name: 'Werkzeug',
          kind: 'Aufwand',
          euer: 'Übrige Betriebsausgaben',
          vat: null,
          bwa: 'Sonstige Kosten',
        },
      ],
    })
    mount()

    await userEvent.type(await screen.findByLabelText('Kontonummer'), '4987')
    await userEvent.type(screen.getByLabelText('Bezeichnung'), 'Werkzeug')
    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)
    await userEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }))

    expect(
      await screen.findByText('Gespeichert, aber die Seite ließ sich nicht neu laden.'),
    ).toBeTruthy()

    const table = screen.getByRole('table', { name: 'Eigene Konten' })

    expect(within(table).getByRole('row', { name: /4987/ })).toBeTruthy()
  })

  it('keeps a later rename when an earlier answer lands after it, both without a new reading', async () => {
    signedInAs('owner')

    const werkzeug = {
      id: 'a-2',
      number: '4987',
      name: 'Werkzeug',
      kind: 'Aufwand',
      euer: 'Übrige Betriebsausgaben',
      vat: null,
      bwa: 'Sonstige Kosten',
    }
    const renamed = { ...kept.own[0]!, name: 'Schutzkleidung' }

    serverSays('PATCH', '/settings/chart/accounts/a-1', { ...kept, own: [renamed, werkzeug] })

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    // The new account is taken, but its answer is held back until after the rename.
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(JSON.stringify({ ...kept, own: [kept.own[0]!, werkzeug] }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            }
          })
        : answered(path, init),
    )
    mount()

    await userEvent.type(await screen.findByLabelText('Kontonummer'), '4987')
    await userEvent.type(screen.getByLabelText('Bezeichnung'), 'Werkzeug')
    await userEvent.click(screen.getByRole('button', { name: 'Konto anlegen' }))
    serverSays('GET', '/settings/chart', { message: 'Gerade nicht erreichbar.' }, 503)

    await userEvent.click(screen.getByRole('button', { name: 'Umbenennen' }))

    const field = screen.getByLabelText('Neue Bezeichnung für 4986')

    await userEvent.clear(field)
    await userEvent.type(field, 'Schutzkleidung')
    await userEvent.click(within(field.closest('form')!).getByRole('button', { name: 'Speichern' }))

    const table = await screen.findByRole('table', { name: 'Eigene Konten' })

    await waitFor(() => {
      expect(within(table).getByText('Schutzkleidung')).toBeTruthy()
    })

    land?.()

    await waitFor(() => {
      expect(
        screen.getAllByText('Gespeichert, aber die Seite ließ sich nicht neu laden.'),
      ).toHaveLength(2)
    })
    expect(within(table).getByText('Schutzkleidung')).toBeTruthy()
    expect(within(table).queryByText('Arbeitskleidung')).toBeNull()
  })
})
