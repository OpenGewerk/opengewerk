import 'fake-indexeddb/auto'

import type { RoleKey } from '@opengewerk/domain'
import { openLocalStore, SyncProvider } from '@opengewerk/platform-web/sync'
import { TestServer } from '@opengewerk/platform-web/testing'
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import type { DeadlineKindView, DeadlineView } from '../../session/deadlines.js'
import { SyncClient } from '../../sync/client.js'
import { DeadlineSettingsScreen } from './deadline-settings.js'
import { DeadlineListScreen } from './deadlines.js'
import { aTenantChoice } from '../../session/test-tenants.js'

/**
 * The two screens of the deadline engine (#283): the list "Fristen" in the
 * office and "Fristen" in the settings, as the boards `fristen()` and
 * `einst_fristen()` of the canvas draw them.
 */

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
}

let calls: Call[]
let answers: Map<string, { status: number; body: unknown }>
/** What the server does besides answering, by method and path. */
let effects: Map<string, () => void>
let records: TestServer
let client: SyncClient
let stores = 0

function serverSays(method: string, path: string, body: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body })
}

let queries: QueryClient

function inQueries(node: ReactNode) {
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return (
    <QueryClientProvider client={queries}>
      <SyncProvider client={client}>
        <InRouter>{node}</InRouter>
      </SyncProvider>
    </QueryClientProvider>
  )
}

function signedInAs(...roles: RoleKey[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'britta@nord.example.de', name: 'Britta Büro' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(roles)])
}

const followUp: DeadlineKindView = {
  key: 'quote.follow_up',
  title: 'Wiedervorlage eines Angebots',
  about:
    'Ein festgeschriebenes Angebot, auf das noch keine Auftragsbestätigung und keine Rechnung folgt, kommt nach einer Zahl von Tagen wieder vor.',
  trade: null,
  source: 'quote',
  actions: ['task'],
  responsible: 'source',
  intervalDays: 14,
  leadDays: 0,
  setting: { intervalDays: null, leadDays: null, responsibleUserId: null },
}

/** A page of the list as the server answers it, with all there are. */
function aPage(rows: readonly DeadlineView[]) {
  return { rows, total: rows.length, more: false }
}

function aDeadline(over: Partial<DeadlineView> = {}): DeadlineView {
  return {
    id: 'd-1',
    kind: 'quote.follow_up',
    kindTitle: 'Wiedervorlage eines Angebots',
    trade: null,
    status: 'open',
    anchorOn: '2026-09-15',
    dueOn: '2026-09-29',
    remindOn: '2026-09-29',
    leadDays: 0,
    ownLeadDays: null,
    responsible: { userId: 'u-1', name: 'Britta Büro' },
    ownResponsibleUserId: null,
    source: { label: 'A-2026-0091', documentId: 'doc-1', installationId: null, contractId: null },
    customer: { id: 'c-1', name: 'Hausverwaltung Süd GmbH' },
    siteId: null,
    jobId: null,
    remindedFor: null,
    remindedAt: null,
    taskId: null,
    closedAt: null,
    closedBy: null,
    ...over,
  }
}

beforeEach(async () => {
  calls = []
  answers = new Map()
  effects = new Map()
  records = new TestServer()
  client = await SyncClient.start({
    store: await openLocalStore(`deadlines${String((stores += 1))}`),
    transport: records,
    writer: records,
    deviceId: 'office-computer',
    entities: ['tasks'],
    onSignedOut: () => {},
  })
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-27T10:00:00Z') })

  serverSays('GET', '/deadlines?status=open&limit=50', aPage([]))
  serverSays('GET', '/deadlines/kinds', [followUp])
  serverSays('GET', '/settings/deadlines', [followUp])
  serverSays('GET', '/tasks/assignees', [
    { userId: 'u-1', name: 'Britta Büro', active: true },
    { userId: 'u-2', name: 'Max Monteur', active: true },
    { userId: 'u-3', name: 'Gerd Gesperrt', active: false },
  ])

  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    })

    const answer = answers.get(`${method} ${path}`) ?? { status: 200, body: {} }
    effects.get(`${method} ${path}`)?.()

    return Promise.resolve(
      new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
  })
})

afterEach(() => {
  client.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the list "Fristen"', () => {
  it('lists the open deadlines with source, customer, person and reminder, late ones marked', async () => {
    signedInAs('office')
    serverSays(
      'GET',
      '/deadlines?status=open&limit=50',
      aPage([
        aDeadline({
          id: 'd-0',
          dueOn: '2026-09-23',
          remindOn: '2026-09-23',
          remindedFor: '2026-09-23',
          remindedAt: '2026-09-23T04:00:00Z',
          source: {
            label: 'A-2026-0088',
            documentId: 'doc-0',
            installationId: null,
            contractId: null,
          },
        }),
        aDeadline(),
      ]),
    )
    render(inQueries(<DeadlineListScreen />))

    const table = await screen.findByRole('table', { name: 'Fristen' })

    expect(within(table).getByRole('link', { name: 'Angebot A-2026-0091' })).toBeTruthy()
    expect(within(table).getAllByText('Hausverwaltung Süd GmbH')).toHaveLength(2)
    expect(within(table).getByText('überfällig')).toBeTruthy()
    expect(within(table).getByText('erinnert am 23.09.2026')).toBeTruthy()
    expect(within(table).getByText('am 29.09.2026')).toBeTruthy()
    expect(screen.getByText('2 offen')).toBeTruthy()
  })

  it('asks the server for another state when a chip is pressed', async () => {
    signedInAs('office')
    serverSays(
      'GET',
      '/deadlines?status=done&limit=50',
      aPage([aDeadline({ status: 'done', closedAt: '2026-09-26T08:00:00Z' })]),
    )
    render(inQueries(<DeadlineListScreen />))

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Erledigt' }))

    expect(await screen.findByText('erledigt am 26.09.2026')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Wieder öffnen' })).toBeTruthy()
  })

  it('marks a deadline done from its row', async () => {
    signedInAs('office')
    serverSays('GET', '/deadlines?status=open&limit=50', aPage([aDeadline()]))
    render(inQueries(<DeadlineListScreen />))

    const table = await screen.findByRole('table', { name: 'Fristen' })
    const user = userEvent.setup()
    await user.click(within(table).getByRole('button', { name: 'Erledigt' }))

    await waitFor(() => {
      expect(
        calls.filter((call) => call.path === '/deadlines/d-1/done').map((call) => call.body),
      ).toEqual([{ dueOn: '2026-09-29' }])
    })
  })

  it('asks for the day of an inspection of a state instead of "Erledigt", and records it at the site (#1307)', async () => {
    signedInAs('office')
    const inspection = aDeadline({
      id: 'd-7',
      kind: 'state_inspection.recurring',
      kindTitle: 'Prüfung nach Landesrecht',
      dueOn: '2026-09-29',
      source: {
        label: 'Brandmeldeanlagen am Objekt Markt Lindenthal',
        documentId: null,
        installationId: 'i-1',
        contractId: null,
        stateDutyId: 'duty-1',
      },
      siteId: 's-1',
    })

    serverSays('GET', '/deadlines?status=open&limit=50', aPage([inspection, aDeadline()]))
    const duty = {
      id: 'duty-1',
      siteId: 's-1',
      installationId: 'i-1',
      installation: 'Brandmeldezentrale, Technikraum',
      state: 'DE-NW',
      ruleKey: 'technical_installations',
      systemKind: 'fire_alarm',
      intervalMonths: 36,
      inspector: 'certified_expert',
      recurringBySkilledPerson: false,
      systemNote: 'nur mit automatischen Meldern',
      lastInspectedOn: '2023-09-29',
      dueOn: '2026-09-29',
    }

    serverSays('GET', '/sites/s-1/state-duties', [duty])
    serverSays('POST', '/sites/s-1/state-duties/duty-1/inspections', {}, 201)
    render(inQueries(<DeadlineListScreen />))

    const table = await screen.findByRole('table', { name: 'Fristen' })
    const user = userEvent.setup()

    // Kept at its site, also where it hangs on an installation.
    expect(
      within(table)
        .getByRole('link', { name: 'Brandmeldeanlagen am Objekt Markt Lindenthal' })
        .getAttribute('href'),
    ).toBe('/objekte/s-1')
    expect(within(table).getAllByRole('button', { name: 'Erledigt' })).toHaveLength(1)
    await user.click(within(table).getByRole('button', { name: 'Geprüft' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Prüfung eintragen: Brandmeldeanlagen',
    })

    expect(within(dialog).getByText('Brandmeldezentrale, Technikraum')).toBeTruthy()
    expect(within(dialog).getByText('nur mit automatischen Meldern')).toBeTruthy()
    expect(within(dialog).getByText('29.09.2023')).toBeTruthy()
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Eintragen' }).disabled,
    ).toBe(true)
    await user.type(within(dialog).getByLabelText(/Geprüft am/), '2026-09-18')

    // Somebody else records it meanwhile. Back from another window, and where
    // another screen reads the same duties again, the dialog still sends the
    // day it showed, and the server says that it is over.
    serverSays('GET', '/sites/s-1/state-duties', [
      { ...duty, lastInspectedOn: '2026-09-17', dueOn: '2029-09-17' },
    ])
    await act(async () => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
      focusManager.setFocused(undefined)
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    await act(() => queries.refetchQueries({ type: 'active' }))
    expect(
      calls.filter((call) => call.method === 'GET' && call.path === '/sites/s-1/state-duties')
        .length,
    ).toBeGreaterThan(1)
    expect(within(dialog).getByText('29.09.2023')).toBeTruthy()
    expect(within(dialog).getByLabelText<HTMLInputElement>('Nächste Prüfung').value).toBe(
      '18.09.2029',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Eintragen' }))

    await waitFor(() => {
      expect(
        calls
          .filter((call) => call.path === '/sites/s-1/state-duties/duty-1/inspections')
          .map((call) => call.body),
      ).toEqual([{ inspectedOn: '2026-09-18', dueOn: '2026-09-29' }])
    })
    expect(calls.some((call) => call.path === '/deadlines/d-7/done')).toBe(false)
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  describe('the dialog for an inspection of a state (#1307)', () => {
    const of = (number: string) =>
      aDeadline({
        id: `d-${number}`,
        kind: 'state_inspection.recurring',
        kindTitle: 'Prüfung nach Landesrecht',
        dueOn: '2026-09-29',
        source: {
          label: `Prüfung ${number}`,
          documentId: null,
          installationId: `i-${number}`,
          contractId: null,
          stateDutyId: `duty-${number}`,
        },
        siteId: 's-1',
      })
    const duty = (number: string) => ({
      id: `duty-${number}`,
      siteId: 's-1',
      installationId: `i-${number}`,
      installation: `Zentrale ${number}`,
      state: 'DE-NW',
      ruleKey: 'technical_installations',
      systemKind: 'fire_alarm',
      intervalMonths: 36,
      inspector: 'certified_expert',
      recurringBySkilledPerson: false,
      lastInspectedOn: '2023-09-29',
      dueOn: '2026-09-29',
    })
    const opened = async (number: string) => {
      const row = (await screen.findByRole('link', { name: `Prüfung ${number}` })).closest('tr')

      if (row === null) {
        throw new Error('The deadline stands in no row')
      }

      await userEvent.setup().click(within(row).getByRole('button', { name: 'Geprüft' }))

      return screen.findByRole('dialog')
    }

    beforeEach(() => {
      signedInAs('office')
      serverSays('GET', '/deadlines?status=open&limit=50', aPage([of('7'), of('8')]))
      serverSays('GET', '/sites/s-1/state-duties', [duty('7'), duty('8')])
    })

    it('offers nothing it knew from before where the duties do not arrive', async () => {
      render(inQueries(<DeadlineListScreen />))

      const first = await opened('7')

      expect(await within(first).findByText('Zentrale 7')).toBeTruthy()
      await userEvent.setup().click(within(first).getByRole('button', { name: 'Abbrechen' }))
      serverSays('GET', '/sites/s-1/state-duties', { message: 'Gerade nicht.' }, 503)

      const again = await opened('7')

      expect(await within(again).findByText(/Gerade nicht/)).toBeTruthy()
      expect(within(again).queryByText('Zentrale 7')).toBeNull()
      await userEvent.setup().type(within(again).getByLabelText(/Geprüft am/), '2026-09-18')
      await userEvent.setup().click(within(again).getByRole('button', { name: 'Eintragen' }))
      expect(calls.filter((call) => call.method === 'POST')).toEqual([])
    })

    it.each([
      ['reads the list anew where the answer got lost', 503, 1],
      ['reads nothing anew after a refusal', 409, 0],
    ])('%s (#1522)', async (_, status, readings) => {
      serverSays(
        'POST',
        '/sites/s-1/state-duties/duty-7/inspections',
        { message: 'Gerade nicht.' },
        status,
      )
      render(inQueries(<DeadlineListScreen />))

      const user = userEvent.setup()
      const dialog = await opened('7')
      const asked = () => calls.filter((call) => call.path.startsWith('/deadlines?')).length

      await within(dialog).findByText('Zentrale 7')
      await user.type(within(dialog).getByLabelText(/Geprüft am/), '2026-09-18')

      const before = asked()

      await user.click(within(dialog).getByRole('button', { name: 'Eintragen' }))
      await within(dialog).findByText('Gerade nicht.')
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
      expect(asked() - before).toBe(readings)
    })

    it.each([
      ['says so once it is refused', 409],
      ['closes once it is recorded', 201],
    ])('cannot be left before its answer, and %s (#1522)', async (_, status) => {
      const answering = globalThis.fetch
      let release: () => void = () => {}

      vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
        if (init?.method === 'POST' && path.endsWith('/duty-7/inspections')) {
          await new Promise<void>((resolve) => {
            release = resolve
          })
        }

        return answering(path, init)
      })
      serverSays(
        'POST',
        '/sites/s-1/state-duties/duty-7/inspections',
        status === 409 ? { message: 'Die Frist ist jetzt später.' } : {},
        status,
      )
      render(inQueries(<DeadlineListScreen />))

      const user = userEvent.setup()
      const dialog = await opened('7')
      const leave = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Abbrechen' })

      await within(dialog).findByText('Zentrale 7')
      await user.type(within(dialog).getByLabelText(/Geprüft am/), '2026-09-18')
      expect(leave.disabled).toBe(false)
      await user.click(within(dialog).getByRole('button', { name: 'Eintragen' }))
      expect(leave.disabled).toBe(true)
      await user.keyboard('{Escape}')
      expect(screen.getByRole('dialog')).toBe(dialog)
      await act(async () => {
        release()
        await new Promise((resolve) => setTimeout(resolve, 50))
      })
      expect(calls.some((call) => call.path.endsWith('/duty-7/inspections'))).toBe(true)

      if (status === 409) {
        expect(within(dialog).getByText('Die Frist ist jetzt später.')).toBeTruthy()
        expect(leave.disabled).toBe(false)
        await user.keyboard('{Escape}')
      }

      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('brings the task a deadline closes onto the device as soon as the deadline is done', async () => {
    signedInAs('office')
    serverSays('GET', '/deadlines?status=open&limit=50', aPage([aDeadline({ taskId: 'task-1' })]))
    serverSays('POST', '/deadlines/d-1/done', aDeadline({ status: 'done', taskId: 'task-1' }))
    records.put('tasks', { id: 'task-1', text: 'Angebot A-2026-0091 nachfassen', status: 'open' })
    await client.synchronise()
    // The server closes the task of the day along with the deadline; the
    // task reaches a device only by sync.
    effects.set('POST /deadlines/d-1/done', () => {
      records.put('tasks', { ...records.row('tasks', 'task-1'), status: 'done', version: 2 })
    })
    render(inQueries(<DeadlineListScreen />))

    const table = await screen.findByRole('table', { name: 'Fristen' })
    expect(client.get('tasks', 'task-1')?.['status']).toBe('open')
    const user = userEvent.setup()
    await user.click(within(table).getByRole('button', { name: 'Erledigt' }))

    await waitFor(() => {
      expect(client.get('tasks', 'task-1')?.['status']).toBe('done')
    })
  })

  it('gives a deadline a lead and a person of its own on the card above the list', async () => {
    signedInAs('office')
    serverSays('GET', '/deadlines?status=open&limit=50', aPage([aDeadline()]))
    serverSays('PATCH', '/deadlines/d-1', { id: 'd-1' })
    render(inQueries(<DeadlineListScreen />))

    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: 'Frist zu Angebot A-2026-0091 ändern' }),
    )

    expect(await screen.findByText('Frist: Wiedervorlage eines Angebots, A-2026-0091')).toBeTruthy()
    expect(screen.getByText(/14 Tage nach dem Festschreiben am 15\.09\.2026/)).toBeTruthy()

    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '3')
    await user.selectOptions(screen.getByLabelText('Verantwortlich'), 'u-2')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        leadDays: 3,
        responsibleUserId: 'u-2',
      })
    })
  })

  it('refuses a lead that is no lead before anything is sent', async () => {
    signedInAs('office')
    serverSays('GET', '/deadlines?status=open&limit=50', aPage([aDeadline()]))
    render(inQueries(<DeadlineListScreen />))

    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: 'Frist zu Angebot A-2026-0091 ändern' }),
    )
    await user.type(await screen.findByLabelText('Vorlauf in Tagen'), '400')

    expect(screen.getByText('Der Vorlauf ist höchstens 365 Tage lang.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Speichern' }).hasAttribute('disabled')).toBe(true)
  })

  it('says that nothing is open, and how a deadline comes about', async () => {
    signedInAs('office')
    render(inQueries(<DeadlineListScreen />))

    expect(
      await screen.findByText(
        /Gerade ist keine Frist offen\. Sobald ein Angebot festgeschrieben ist/,
      ),
    ).toBeTruthy()
  })

  it('is not for a technician', async () => {
    signedInAs('technician')
    render(inQueries(<DeadlineListScreen />))

    expect(await screen.findByText('Fristen sehen darf dieser Zugang nicht.')).toBeTruthy()
    expect(calls.some((call) => call.path.startsWith('/deadlines'))).toBe(false)
  })
})

// A server updated while this page stayed open names a source, and an action,
// that the page does not know (#1309).
describe('a kind of deadline from a newer server', () => {
  const ofTomorrow = {
    ...followUp,
    key: 'tomorrow.kind',
    title: 'Frist von morgen',
    source: 'tomorrow',
    actions: ['task', 'tomorrow'],
  } as unknown as DeadlineKindView

  it('opens in the list, and is given a lead and a person like any other', async () => {
    signedInAs('office')
    serverSays('GET', '/deadlines/kinds', [followUp, ofTomorrow])
    serverSays(
      'GET',
      '/deadlines?status=open&limit=50',
      aPage([aDeadline({ kind: 'tomorrow.kind', kindTitle: 'Frist von morgen' })]),
    )
    serverSays('PATCH', '/deadlines/d-1', { id: 'd-1' })
    render(inQueries(<DeadlineListScreen />))

    const user = userEvent.setup()

    await user.click(
      await screen.findByRole('button', { name: 'Frist zu Angebot A-2026-0091 ändern' }),
    )
    expect(await screen.findByText('Frist: Frist von morgen, A-2026-0091')).toBeTruthy()
    expect(screen.getByText(/14 Tage nach dem Beginn am 15\.09\.2026/)).toBeTruthy()
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '3')
    await user.selectOptions(screen.getByLabelText('Verantwortlich'), 'u-2')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        leadDays: 3,
        responsibleUserId: 'u-2',
      })
    })
  })

  it('stands in the settings with its interval and what it does', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/deadlines', [ofTomorrow])
    render(inQueries(<DeadlineSettingsScreen />))

    expect(await screen.findByText('Frist von morgen')).toBeTruthy()
    expect((screen.getByLabelText('Fällig nach') as HTMLInputElement).value).toBe('14')
    expect(screen.getByText(/eine Aufgabe und eine weitere Handlung/)).toBeTruthy()
  })
})

describe('"Fristen" in the settings', () => {
  it('shows each kind with its interval, lead, person and what it does', async () => {
    signedInAs('owner')
    render(inQueries(<DeadlineSettingsScreen />))

    expect(await screen.findByText('Wiedervorlage eines Angebots')).toBeTruthy()
    expect((screen.getByLabelText('Wiedervorlage nach') as HTMLInputElement).value).toBe('14')
    expect((screen.getByLabelText('Vorlauf') as HTMLInputElement).value).toBe('0')
    expect(
      screen.getByText('Bei Fälligkeit: eine Aufgabe für die verantwortliche Person.'),
    ).toBeTruthy()
    expect(
      within(screen.getByLabelText('Verantwortlich')).getByRole('option', {
        name: 'Wer das Angebot festgeschrieben hat',
      }),
    ).toBeTruthy()
    // Nobody blocked is offered.
    expect(
      within(screen.getByLabelText('Verantwortlich')).queryByRole('option', {
        name: 'Gerd Gesperrt',
      }),
    ).toBeNull()
  })

  it('saves what the owner changes, and the kind’s own value as empty', async () => {
    signedInAs('owner')
    const changed = {
      ...followUp,
      setting: { intervalDays: 21, leadDays: null, responsibleUserId: 'u-2' },
    }

    serverSays('PUT', '/settings/deadlines/quote.follow_up', changed)
    render(inQueries(<DeadlineSettingsScreen />))

    const interval = await screen.findByLabelText('Wiedervorlage nach')
    const user = userEvent.setup()
    await user.clear(interval)
    await user.type(interval, '21')
    await user.selectOptions(screen.getByLabelText('Verantwortlich'), 'u-2')
    serverSays('GET', '/settings/deadlines', [changed])
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
        leadDays: null,
        intervalDays: 21,
        responsibleUserId: 'u-2',
        reminder: null,
      })
    })
    expect(await screen.findByText('Gespeichert.')).toBeTruthy()
  })

  it('is read by the office without anything to press', async () => {
    signedInAs('office')
    render(inQueries(<DeadlineSettingsScreen />))

    expect(await screen.findByText('Wiedervorlage eines Angebots')).toBeTruthy()
    await waitFor(() => {
      expect((screen.getByLabelText('Vorlauf') as HTMLInputElement).disabled).toBe(true)
    })
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
  })
})
