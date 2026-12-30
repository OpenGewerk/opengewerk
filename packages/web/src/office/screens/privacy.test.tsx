import type { RoleKey } from '@opengewerk/domain'
import { holdAnswer, isLocked } from '@opengewerk/platform-web/testing'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { aDocumentsSummary } from '../../session/test-privacy.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { erasureQuestion, PrivacyScreen, whoGoes } from './privacy.js'

/**
 * The screen "Datenschutz" (#317): what is due with a question before it
 * goes, the kinds that go by themselves, what went without a name, and the
 * retention periods with their source. Deleting and switching are offered to
 * whoever leads the business, which the server says.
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

function inQueries(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return (
    <QueryClientProvider client={client}>
      <InRouter>{node}</InRouter>
    </QueryClientProvider>
  )
}

function signedInAs(...roles: RoleKey[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'lena@nord.example.de', name: 'Lena Leitung' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(roles)])
}

const due = [
  {
    deadlineId: 'd-1',
    kind: 'prospect',
    recordId: 'p-1',
    name: 'Sandra Brenner',
    detail: 'Website · Wallbox in der Garage · letzter Kontakt 30.09.2025',
    dueOn: '2026-09-30',
  },
  {
    deadlineId: 'd-2',
    kind: 'prospect',
    recordId: 'p-2',
    name: 'Markus Lehmann',
    detail: 'Anruf · PV auf dem Carport · letzter Kontakt 21.10.2025',
    dueOn: '2026-10-21',
  },
]

const erased = [
  {
    id: 'e-1',
    kind: 'prospect',
    label: 'Lead aus einer E-Mail, letzter Kontakt 14.10.2025',
    dueOn: '2026-10-14',
    erasedAt: '2026-10-28T15:42:00.000Z',
    erasedBy: 'lena',
    automatic: true,
    redactions: 14,
  },
]

function overview(
  leads: boolean,
  automations: unknown[] = [],
  erasures: unknown[] = [],
  requests: unknown[] = [],
  dueNow: unknown[] = due,
  unfinished: unknown[] = [],
) {
  serverSays('GET', '/privacy', {
    due: dueNow,
    held: [],
    erasures,
    automations,
    requests,
    leads,
    unfinished,
  })
}

function aRequest(
  id: string,
  customerName: string,
  values: {
    readonly status?: 'open' | 'restricted'
    readonly holds?: { kind: string; until: string | null }[]
    readonly answer?: 'erase' | 'restrict' | null
    readonly dueOn?: string | null
  },
) {
  return {
    request: {
      id,
      customerId: `c-${id}`,
      receivedOn: '2026-11-01',
      channel: 'email',
      status: values.status ?? 'open',
      answerDueOn: '2026-12-01',
      restrictedAt: values.status === 'restricted' ? '2026-10-14T08:00:00.000Z' : null,
      erasedAt: null,
      createdBy: 'bruno',
      createdAt: '2026-11-01T08:00:00.000Z',
    },
    customerName,
    holds: values.holds ?? [],
    answer: values.answer === undefined ? 'erase' : values.answer,
    dueOn: values.dueOn === undefined ? '2026-11-01' : values.dueOn,
  }
}

const requests = [
  aRequest('r-1', 'Familie Wolff', {
    status: 'restricted',
    holds: [{ kind: 'retention', until: '2034-12-31' }],
    answer: 'restrict',
    dueOn: '2035-01-01',
  }),
  aRequest('r-2', 'Jürgen Haas', {
    holds: [{ kind: 'retention', until: '2034-12-31' }],
    answer: 'restrict',
    dueOn: '2035-01-01',
  }),
  aRequest('r-3', 'Ute Petersen', {}),
  aRequest('r-4', 'Familie Arslan', {
    holds: [{ kind: 'open_job', until: null }],
    answer: null,
    dueOn: null,
  }),
]

beforeEach(() => {
  calls = []
  answers = new Map()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-04T10:00:00Z') })
  serverSays('GET', '/tasks/assignees', [{ userId: 'lena', name: 'Lena Leitung' }])
  serverSays('GET', '/privacy/documents', aDocumentsSummary)

  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    })

    // An answer for one kind of erasure, where a test gives one.
    const kind =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as { kind?: unknown }).kind
        : undefined
    const answer = (typeof kind === 'string'
      ? answers.get(`${method} ${path}#${kind}`)
      : undefined) ??
      answers.get(`${method} ${path}`) ?? { status: 200, body: {} }

    // A status of 0 is a request that never reached the server.
    if (answer.status === 0) {
      return Promise.reject(new TypeError('Failed to fetch'))
    }

    return Promise.resolve(
      new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Whether a button takes no click: held itself, or within a fieldset held. */
const locked = (button: HTMLElement) =>
  button.matches(':disabled') ||
  button.getAttribute('aria-disabled') === 'true' ||
  button.closest('fieldset[disabled]') !== null

describe('what is due', () => {
  it('shows each lead with who it is and since when, all chosen to go', async () => {
    signedInAs('owner')
    overview(true)
    render(inQueries(<PrivacyScreen />))

    const table = await screen.findByRole('table', { name: 'Zum Löschen fällig' })

    expect(within(table).getByText('Sandra Brenner')).toBeTruthy()
    expect(within(table).getByText(due[0]?.detail ?? '')).toBeTruthy()
    expect(within(table).getByText('30.09.2026')).toBeTruthy()
    expect(
      (within(table).getByLabelText('Sandra Brenner auswählen') as HTMLInputElement).checked,
    ).toBe(true)
    expect(screen.getByRole('button', { name: 'Ausgewählte löschen' })).toBeTruthy()
  })

  it('asks before deleting, names who goes, and sends only the chosen ones', async () => {
    signedInAs('owner')
    overview(true)
    serverSays('POST', '/privacy/erasures', [])
    render(inQueries(<PrivacyScreen />))

    const user = userEvent.setup()
    await user.click(await screen.findByLabelText('Markus Lehmann auswählen'))
    await user.click(screen.getByRole('button', { name: 'Ausgewählte löschen' }))

    const question = await screen.findByRole('alertdialog', { name: 'Einen Lead löschen?' })

    expect(within(question).getByText(/Sandra Brenner geht endgültig\./)).toBeTruthy()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)

    await user.click(within(question).getByRole('button', { name: 'Endgültig löschen' }))

    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'POST')).toEqual([
        { path: '/privacy/erasures', method: 'POST', body: { kind: 'prospect', ids: ['p-1'] } },
      ])
    })
  })

  it('says why the server refused, and nothing went', async () => {
    signedInAs('owner')
    overview(true)
    serverSays(
      'POST',
      '/privacy/erasures',
      { message: 'Ein ausgewählter Lead ist noch nicht zum Löschen fällig.' },
      409,
    )
    render(inQueries(<PrivacyScreen />))

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Ausgewählte löschen' }))
    await user.click(await screen.findByRole('button', { name: 'Endgültig löschen' }))

    expect((await screen.findByRole('alert')).textContent).toContain(
      'noch nicht zum Löschen fällig',
    )
    expect(screen.getByText('Sandra Brenner')).toBeTruthy()
  })

  it('offers neither deleting nor switching to whoever does not lead the business', async () => {
    signedInAs('office')
    overview(false)
    render(inQueries(<PrivacyScreen />))

    expect(await screen.findByText('Sandra Brenner')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ausgewählte löschen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Einschalten' })).toBeNull()
  })
})

describe('deletions from before that are not finished (#1171)', () => {
  const unfinished = [
    {
      id: 'e-1',
      kind: 'customer',
      label: 'Privatkunde',
      erasedAt: '2026-10-01',
      mails: 2,
      records: 0,
    },
    { id: 'e-2', kind: 'site', label: 'Objekt', erasedAt: '2026-10-02', mails: 1, records: 0 },
  ]

  it('says so and lets whoever leads black out what is left, after asking', async () => {
    signedInAs('owner')
    overview(true, [], [], [], due, unfinished)
    serverSays('POST', '/privacy/unfinished-erasures/confirmed', { emptied: 3, records: 0 })
    render(inQueries(<PrivacyScreen />))

    const user = userEvent.setup()

    expect(
      await screen.findByText(
        /^2 Löschungen von früher sind nicht vollständig: 3 Mails im Postausgang nennen noch, wen sie gelöscht haben\./,
      ),
    ).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Reste schwärzen' }))

    const question = await screen.findByRole('alertdialog', {
      name: 'Reste von 2 Löschungen schwärzen?',
    })

    expect(calls.some((call) => call.method === 'POST')).toBe(false)

    await user.click(within(question).getByRole('button', { name: 'Jetzt schwärzen' }))

    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
        '/privacy/unfinished-erasures/confirmed',
      ])
    })
    // Only what the question named goes.
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      mails: true,
      records: false,
    })
    // Done is no warning.
    expect((await screen.findByText('3 Mails geschwärzt.')).getAttribute('role')).toBeNull()
  })

  it('is held while what is left by now is on its way (#1365)', async () => {
    signedInAs('owner')
    overview(true, [], [], [], due, unfinished)
    serverSays('POST', '/privacy/unfinished-erasures/confirmed', { emptied: 1, records: 0 })
    render(inQueries(<PrivacyScreen />))

    const user = userEvent.setup()
    const blackOut = () => screen.getByRole('button', { name: 'Reste schwärzen' })

    await user.click(await screen.findByRole('button', { name: 'Reste schwärzen' }))

    const question = await screen.findByRole('alertdialog')
    // Something else is left by the time it is read.
    const read = holdAnswer('GET', '/privacy')

    await user.click(within(question).getByRole('button', { name: 'Jetzt schwärzen' }))
    expect(await screen.findByText('1 Mail geschwärzt.')).toBeTruthy()
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull()
    })
    expect(isLocked(blackOut())).toBe(true)
    await user.click(blackOut())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    act(read)
    await waitFor(() => {
      expect(isLocked(blackOut())).toBe(false)
    })
  })

  it('is held where nobody knows what is left by now, until that is read (#1365)', async () => {
    signedInAs('owner')
    overview(true, [], [], [], due, unfinished)
    serverSays('POST', '/privacy/unfinished-erasures/confirmed', { emptied: 3, records: 0 })
    render(inQueries(<PrivacyScreen />))

    const user = userEvent.setup()
    const blackOut = () => screen.queryByRole('button', { name: 'Reste schwärzen' })

    await user.click(await screen.findByRole('button', { name: 'Reste schwärzen' }))
    serverSays('GET', '/privacy', { message: 'Gerade nicht.' }, 503)
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Jetzt schwärzen',
      }),
    )
    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()
    expect(blackOut()?.closest('fieldset[disabled]')).toBeTruthy()

    if (blackOut()) {
      await user.click(blackOut() as HTMLElement)
    }

    expect(screen.queryByRole('alertdialog')).toBeNull()
    overview(true, [], [], [], due, [])
    await user.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(blackOut()).toBeNull()
    })
    expect(screen.getByText('3 Mails geschwärzt.')).toBeTruthy()
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('says what a deletion left in the change log, alone or beside its mails', async () => {
    signedInAs('owner')
    overview(true, [], [], [], due, [{ ...unfinished[0], mails: 0, records: 1 }])
    serverSays('POST', '/privacy/unfinished-erasures/confirmed', { emptied: 1, records: 2 })
    render(inQueries(<PrivacyScreen />))

    const user = userEvent.setup()

    expect(
      await screen.findByText(
        /^1 Löschung von früher ist nicht vollständig: 1 Rest im Änderungsprotokoll nennt noch, wen sie gelöscht hat\./,
      ),
    ).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Reste schwärzen' }))

    const question = await screen.findByRole('alertdialog')

    // No mail is emptied where there is none.
    expect(question.textContent).toContain(
      'Die Reste im Änderungsprotokoll werden in deinem Namen geschwärzt.',
    )
    expect(question.textContent).not.toContain('Mail')
    await user.click(within(question).getByRole('button', { name: 'Jetzt schwärzen' }))
    expect(
      await screen.findByText('1 Mail und 2 Reste im Änderungsprotokoll geschwärzt.'),
    ).toBeTruthy()
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      mails: false,
      records: true,
    })
  })

  it('counts each lead deleted by hand, which stand together in one', async () => {
    signedInAs('owner')
    overview(true, [], [], [], due, [
      unfinished[1],
      { id: null, kind: 'prospect', label: 'Lead', erasedAt: null, mails: 0, records: 3 },
    ])
    render(inQueries(<PrivacyScreen />))

    expect(
      await screen.findByText(
        /^4 Löschungen von früher sind nicht vollständig: 1 Mail im Postausgang und 3 Reste im Änderungsprotokoll nennen/,
      ),
    ).toBeTruthy()
  })

  it('calls nothing done that a server set back to an earlier version does not do', async () => {
    signedInAs('owner')
    overview(true, [], [], [], due, [{ ...unfinished[0], records: 1 }])
    render(inQueries(<PrivacyScreen />))

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Reste schwärzen' }))
    // It knows neither the address, nor the log or files that are held.
    serverSays('POST', '/privacy/unfinished-erasures/confirmed', { message: 'Cannot POST' }, 404)
    serverSays('GET', '/privacy', {
      due: [],
      erasures: [],
      automations: [],
      requests: [],
      leads: true,
      unfinished: [{ id: 'e-2', kind: 'site', label: 'Objekt', erasedAt: '2026-10-02', mails: 1 }],
    })
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Jetzt schwärzen',
      }),
    )
    expect((await screen.findByRole('alert')).textContent).toContain('ließ sich nicht bestätigen')
    // Nor is it asked at the address where it would empty the mails unasked.
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    expect(
      await screen.findByText(
        /^1 Löschung von früher ist nicht vollständig: 1 Mail im Postausgang nennt/,
      ),
    ).toBeTruthy()
    expect(screen.getByText('Zum Löschen fällig')).toBeTruthy()
  })

  it('offers nothing to press to whoever does not lead', async () => {
    signedInAs('office')
    overview(false, [], [], [], due, unfinished)
    render(inQueries(<PrivacyScreen />))

    expect(await screen.findByText(/Schwärzen kann, wer den Betrieb führt\.$/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reste schwärzen' })).toBeNull()
  })
})

describe('a file that is due and stays', () => {
  it('stands under what is due, with why it stays (#1381)', async () => {
    const why =
      'Nach dem eingetragenen letzten Tag stehen noch Arbeitszeiten oder Lohnzeilen. Bitte den letzten Tag in der Akte prüfen.'

    signedInAs('owner')
    serverSays('GET', '/privacy', {
      due: [],
      held: [
        {
          personId: 'p-1',
          name: 'Dennis Kraft',
          detail: 'Akte, Austritt 30.06.2022',
          reasons: [why],
        },
      ],
      erasures: [],
      automations: [],
      requests: [],
      leads: true,
      unfinished: [],
    })
    render(inQueries(<PrivacyScreen />))

    const entry = (await screen.findByText('Dennis Kraft')).closest('li')

    expect(entry?.textContent).toContain('Akte, Austritt 30.06.2022')
    expect(entry?.textContent).toContain(why)
    expect(
      screen
        .getAllByRole('heading')
        .map(({ textContent }) => textContent)
        .filter((title) => /fällig/i.test(title)),
    ).toEqual(['Zum Löschen fällig', 'Fällige Akten, die noch bleiben'])
  })
})

describe('what is due, for whoever may not see leads', () => {
  it('says who sees it instead of naming anybody', async () => {
    signedInAs('owner')
    serverSays('GET', '/privacy', {
      due: null,
      held: [],
      erasures: [],
      automations: [],
      requests: null,
      leads: true,
      unfinished: [],
    })
    render(inQueries(<PrivacyScreen />))

    expect(
      await screen.findByText(
        'Was zum Löschen fällig ist, sieht, wer Leads sehen, Kunden ändern, Objekte sehen, Abwesenheiten pflegen oder Akten lesen darf.',
      ),
    ).toBeTruthy()
    expect(await screen.findByText('Löschanfragen sieht, wer Kunden ändern darf.')).toBeTruthy()
    expect(screen.queryByRole('table', { name: 'Zum Löschen fällig' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ausgewählte löschen' })).toBeNull()
  })
})

describe('deleting by itself', () => {
  it('is switched on for the kind, and then says who did it and is switched off', async () => {
    signedInAs('owner')
    overview(true)
    serverSays('PUT', '/privacy/automations/prospect', [])
    render(inQueries(<PrivacyScreen />))

    const user = userEvent.setup()
    // The leads come first, the customers after them.
    await user.click(
      (await screen.findAllByRole('button', { name: 'Einschalten' }))[0] as HTMLElement,
    )

    await waitFor(() => {
      expect(calls.some((call) => call.method === 'PUT')).toBe(true)
    })
    expect(calls.find((call) => call.method === 'PUT')?.path).toBe('/privacy/automations/prospect')
  })

  it('is open again once the overview is read, whatever else the page asked for', async () => {
    signedInAs('owner')
    overview(true)
    serverSays('PUT', '/privacy/automations/prospect', [])
    render(inQueries(<PrivacyScreen />))

    const user = userEvent.setup()
    const [button] = await screen.findAllByRole<HTMLButtonElement>('button', {
      name: 'Einschalten',
    })
    const reads = (path: string) => calls.filter((call) => call.path === path).length

    await waitFor(() => {
      expect(reads('/privacy/documents')).toBe(1)
    })
    serverSays('GET', '/privacy/documents', { message: 'Gerade nicht.' }, 503)
    await user.click(button as HTMLElement)
    await waitFor(() => {
      expect([reads('/privacy'), reads('/privacy/documents')]).toEqual([2, 2])
      expect(screen.getAllByRole('button', { name: 'Einschalten' }).some(locked)).toBe(false)
    })
    await user.click(screen.getAllByRole('button', { name: 'Einschalten' })[0] as HTMLElement)
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(2)
    })
  })

  it('stays where the overview could not be read anew, held until it is', async () => {
    signedInAs('owner')
    overview(true)
    serverSays('PUT', '/privacy/automations/prospect', [])
    render(inQueries(<PrivacyScreen />))

    const user = userEvent.setup()
    const switches = () => screen.getAllByRole('button', { name: 'Einschalten' })
    const [button] = await screen.findAllByRole('button', { name: 'Einschalten' })

    serverSays('GET', '/privacy', { message: 'Gerade nicht.' }, 503)
    await user.click(button as HTMLElement)
    expect((await screen.findByText(/ließ sich nicht laden/)).textContent).toContain(
      'Ändern lässt es sich erst wieder',
    )
    expect(switches().every(locked)).toBe(true)
    await user.click(switches()[0] as HTMLElement)
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
    overview(true)
    await user.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(switches().some(locked)).toBe(false)
    })
    await user.click(switches()[0] as HTMLElement)
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(2)
    })
  })

  it('offers to switch on only the kinds the person may see', async () => {
    // Leads the business, sees leads and reads customers, but may not change them.
    serverSays('GET', '/api/auth/get-session', {
      user: { id: 'u-1', email: 'lena@nord.example.de', name: 'Lena Leitung' },
      session: { activeTenantId: 't-1' },
    })
    serverSays('GET', '/auth/tenants', [
      aTenantChoice(['owner'], { rights: ['settings.read', 'prospect.read', 'customer.read'] }),
    ])
    overview(true)
    render(inQueries(<PrivacyScreen />))

    await screen.findByText('Kunden, mit denen nichts mehr läuft')

    expect(screen.getAllByRole('button', { name: 'Einschalten' })).toHaveLength(1)
  })

  it('lets whoever leads switch a kind off without the right to see it', async () => {
    serverSays('GET', '/api/auth/get-session', {
      user: { id: 'u-1', email: 'lena@nord.example.de', name: 'Lena Leitung' },
      session: { activeTenantId: 't-1' },
    })
    serverSays('GET', '/auth/tenants', [
      aTenantChoice(['owner'], { rights: ['settings.read', 'prospect.read', 'customer.read'] }),
    ])
    overview(true, [{ kind: 'customer', enabledBy: 'lena', enabledAt: '2026-11-04T09:00:00.000Z' }])
    render(inQueries(<PrivacyScreen />))

    expect(await screen.findByRole('button', { name: 'Ausschalten' })).toBeTruthy()
  })

  it('names who switched it on and switches it off', async () => {
    signedInAs('owner')
    overview(true, [{ kind: 'prospect', enabledBy: 'lena', enabledAt: '2026-11-04T09:00:00.000Z' }])
    serverSays('DELETE', '/privacy/automations/prospect', [])
    render(inQueries(<PrivacyScreen />))

    expect(await screen.findByText(/Eingeschaltet von Lena Leitung am 04\.11\.2026\./)).toBeTruthy()

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Ausschalten' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'DELETE')?.path).toBe(
        '/privacy/automations/prospect',
      )
    })
  })
})

describe('what went and how long papers stay', () => {
  it('lists what went without a name, by whom or by itself', async () => {
    signedInAs('owner')
    overview(true, [], erased)
    render(inQueries(<PrivacyScreen />))

    const table = await screen.findByRole('table', { name: 'Gelöscht' })

    expect(within(table).getByText(erased[0]?.label ?? '')).toBeTruthy()
    expect(await within(table).findByText('Von selbst, für Lena Leitung')).toBeTruthy()
  })

  it('shows each retention period with its start and its source, and the change of 2025', async () => {
    signedInAs('owner')
    overview(true)
    render(inQueries(<PrivacyScreen />))

    const table = await screen.findByRole('table', { name: 'Aufbewahrungsfristen' })
    const vouchers = within(table).getByText('Buchungsbelege und Rechnungen').closest('tr')

    expect(vouchers?.textContent).toContain('8 Jahre, bis 2024 zehn')
    expect(vouchers?.textContent).toContain('Ende des Jahres')
    expect(vouchers?.textContent).toContain('§ 14b Abs. 1 Satz 1 UStG')
    expect(
      within(table).getByText('Aufzeichnungen nach dem Mindestlohngesetz').closest('tr')
        ?.textContent,
    ).toContain('Tag der Aufzeichnung')
  })
})

describe('the requests for deletion (#845)', () => {
  it('show each with what holds its customer and when it is due', async () => {
    signedInAs('office')
    overview(false, [], [], requests)
    render(inQueries(<PrivacyScreen />))

    const table = await screen.findByRole('table', { name: 'Löschanfragen' })
    const haas = within(table).getByText('Jürgen Haas').closest('tr')
    const wolff = within(table).getByText('Familie Wolff').closest('tr')

    expect(haas?.textContent).toContain(
      'Eingegangen am 01.11.2026 per E-Mail · Belege sind bis 31.12.2034 aufzubewahren.',
    )
    expect(haas?.textContent).toContain('Antwort bis 01.12.2026')
    expect(wolff?.textContent).toContain('Gesperrt')
    expect(wolff?.textContent).toContain('Löschen ab 01.01.2035')
    expect(within(table).queryByRole('button')).toBeNull()
  })

  it('offer whoever leads the answer each can get today', async () => {
    signedInAs('owner')
    overview(true, [], [], requests)
    render(inQueries(<PrivacyScreen />))

    const table = await screen.findByRole('table', { name: 'Löschanfragen' })
    const row = (name: string) => within(table).getByText(name).closest('tr') as HTMLElement

    expect(within(row('Jürgen Haas')).getByRole('button', { name: 'Sperren' })).toBeTruthy()
    expect(within(row('Ute Petersen')).getByRole('button', { name: 'Löschen' })).toBeTruthy()
    expect(within(row('Familie Arslan')).queryByRole('button')).toBeNull()
    expect(row('Familie Arslan').textContent).toContain('Erst nach dem Auftrag')
    expect(within(row('Familie Wolff')).queryByRole('button')).toBeNull()
  })

  it.each([
    ['open_credit', 'Erst nach dem Guthaben'],
    ['cash_with_technician', 'Erst nach dem Bargeld'],
    ['open_claim', 'Erst nach der Forderung'],
  ])('say what the answer waits for when %s alone holds the customer', async (kind, sentence) => {
    const waiting = requests.find((view) => view.holds.some((hold) => hold.kind === 'open_job'))

    if (waiting === undefined) {
      throw new Error('No request waits for a job.')
    }

    signedInAs('owner')
    overview(
      true,
      [],
      [],
      [{ ...waiting, holds: [{ kind, until: null }] } as (typeof requests)[number]],
    )
    render(inQueries(<PrivacyScreen />))

    expect((await screen.findAllByText(sentence)).length).toBeGreaterThan(0)
  })

  it('restrict a customer after a question', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) })

    signedInAs('owner')
    overview(true, [], [], requests)
    render(inQueries(<PrivacyScreen />))

    const table = await screen.findByRole('table', { name: 'Löschanfragen' })

    await user.click(
      within(within(table).getByText('Jürgen Haas').closest('tr') as HTMLElement).getByRole(
        'button',
        { name: 'Sperren' },
      ),
    )

    const dialog = await screen.findByRole('alertdialog', { name: 'Jürgen Haas sperren?' })

    expect(dialog.textContent).toContain('Belege sind bis 31.12.2034 aufzubewahren.')
    await user.click(within(dialog).getByRole('button', { name: 'Sperren' }))
    await waitFor(() => {
      expect(
        calls.some(
          (call) => call.method === 'POST' && call.path === '/privacy/requests/r-2/restriction',
        ),
      ).toBe(true)
    })
  })

  it('delete a customer whom nothing holds, with what goes along', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) })

    signedInAs('owner')
    overview(true, [], [], requests)
    render(inQueries(<PrivacyScreen />))

    const table = await screen.findByRole('table', { name: 'Löschanfragen' })

    await user.click(
      within(within(table).getByText('Ute Petersen').closest('tr') as HTMLElement).getByRole(
        'button',
        { name: 'Löschen' },
      ),
    )

    const dialog = await screen.findByRole('alertdialog', { name: 'Ute Petersen löschen?' })

    expect(dialog.textContent).toContain('Objekte und Anlagen bleiben ohne seine Daten.')
    await user.click(within(dialog).getByRole('button', { name: 'Endgültig löschen' }))
    await waitFor(() => {
      expect(calls.find((call) => call.path === '/privacy/erasures')?.body).toEqual({
        kind: 'customer',
        ids: ['c-r-3'],
      })
    })
  })
})

describe('more due than go at once (#1331)', () => {
  const statements = Array.from({ length: 250 }, (_, n) => ({
    deadlineId: `d-${String(n)}`,
    kind: 'bank_statement',
    recordId: `s-${String(n)}`,
    name: `auszug-${String(n)}.xml`,
    detail: 'Kontoauszug vom 30.12.2018',
    dueOn: '2027-01-01',
  }))
  const sent = () =>
    calls
      .filter((call) => call.method === 'POST')
      .map((call) => (call.body as { ids: readonly string[] }).ids)

  const confirmed = async () => {
    signedInAs('owner')
    overview(true, [], [], [], statements)
    render(inQueries(<PrivacyScreen />))
    fireEvent.click(await screen.findByRole('button', { name: 'Ausgewählte löschen' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Endgültig löschen' }))
  }

  it('go in as many requests as it takes, each of them once', async () => {
    serverSays('POST', '/privacy/erasures', [])
    await confirmed()
    await waitFor(() => {
      expect(sent().map((ids) => ids.length)).toEqual([200, 50])
    })
    expect(sent().flat()).toEqual(statements.map(({ recordId }) => recordId))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says how many of them went where a later request is refused', async () => {
    const asked = globalThis.fetch

    serverSays('POST', '/privacy/erasures', [])
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const answer = await asked(path, init)

      if (init?.method === 'POST') {
        serverSays('POST', '/privacy/erasures', { message: 'Gerade wird darin gebucht.' }, 409)
      }

      return answer
    })
    await confirmed()

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Gerade wird darin gebucht. Davor gelöscht: Kontoauszüge nach acht Jahren (200 von 250).',
    )
  })
})

describe('a customer that is due (#845)', () => {
  it('loads the list again and names what went before when a later kind is refused', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) })

    signedInAs('owner')
    overview(
      true,
      [],
      [],
      [],
      [
        ...due,
        {
          deadlineId: 'd-3',
          kind: 'customer',
          recordId: 'c-9',
          name: 'Gerhard Moll',
          detail: 'Privatkunde, letzter Kontakt 12.06.2023',
          dueOn: '2026-06-12',
        },
      ],
    )
    serverSays('POST', '/privacy/erasures', [])
    serverSays(
      'POST',
      '/privacy/erasures#customer',
      { message: 'Ein ausgewählter Kunde ist noch nicht zum Löschen fällig.' },
      409,
    )
    render(inQueries(<PrivacyScreen />))

    await user.click(await screen.findByRole('button', { name: 'Ausgewählte löschen' }))
    await user.click(await screen.findByRole('button', { name: 'Endgültig löschen' }))

    const alert = await screen.findByRole('alert')

    expect(alert.textContent).toContain('noch nicht zum Löschen fällig')
    expect(alert.textContent).toContain('Davor gelöscht: Leads, die nie Kunde wurden.')
    // The leads are gone: the list is read again, so they are no longer chosen.
    await waitFor(() => {
      expect(
        calls.filter((call) => call.method === 'GET' && call.path === '/privacy'),
      ).toHaveLength(2)
    })
  })

  it('says nothing about nothing having gone when a later kind never reaches the server', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) })

    signedInAs('owner')
    overview(
      true,
      [],
      [],
      [],
      [
        ...due,
        {
          deadlineId: 'd-3',
          kind: 'customer',
          recordId: 'c-9',
          name: 'Gerhard Moll',
          detail: 'Privatkunde, letzter Kontakt 12.06.2023',
          dueOn: '2026-06-12',
        },
      ],
    )
    serverSays('POST', '/privacy/erasures', [])
    serverSays('POST', '/privacy/erasures#customer', {}, 0)
    render(inQueries(<PrivacyScreen />))

    await user.click(await screen.findByRole('button', { name: 'Ausgewählte löschen' }))
    await user.click(await screen.findByRole('button', { name: 'Endgültig löschen' }))

    const alert = await screen.findByRole('alert')

    expect(alert.textContent).toContain('Davor gelöscht: Leads, die nie Kunde wurden.')
    expect(alert.textContent).not.toContain('Nichts wurde gelöscht')
  })

  /**
   * The first kind sent and no answer back: the server may have written it
   * and lost the line, so the screen claims neither way.
   */
  it('says neither that something went nor that nothing did when no answer comes', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) })

    signedInAs('owner')
    overview(true, [], [], [], due)
    serverSays('POST', '/privacy/erasures', {}, 0)
    render(inQueries(<PrivacyScreen />))

    await user.click(await screen.findByRole('button', { name: 'Ausgewählte löschen' }))
    await user.click(await screen.findByRole('button', { name: 'Endgültig löschen' }))

    const alert = await screen.findByRole('alert')

    expect(alert.textContent).toContain('ließ sich nicht bestätigen')
    expect(alert.textContent).not.toContain('Nichts wurde gelöscht')
    expect(alert.textContent).not.toContain('Davor gelöscht')
  })

  it('keeps the refusal in view when the list read again is empty', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) })

    signedInAs('owner')
    overview(true)
    serverSays(
      'POST',
      '/privacy/erasures',
      { message: 'Ein ausgewählter Lead ist nicht mehr da.' },
      409,
    )
    render(inQueries(<PrivacyScreen />))

    await user.click(await screen.findByRole('button', { name: 'Ausgewählte löschen' }))
    // Somebody else took them meanwhile: the list read again is empty.
    overview(true, [], [], [], [])
    await user.click(await screen.findByRole('button', { name: 'Endgültig löschen' }))

    expect(await screen.findByText('Nichts ist zum Löschen fällig.')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('nicht mehr da')
  })

  it('goes with the leads chosen, each kind on its own', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) })

    signedInAs('owner')
    overview(
      true,
      [],
      [],
      [],
      [
        ...due,
        {
          deadlineId: 'd-3',
          kind: 'customer',
          recordId: 'c-9',
          name: 'Gerhard Moll',
          detail: 'Privatkunde, letzter Kontakt 12.06.2023',
          dueOn: '2026-06-12',
        },
      ],
    )
    render(inQueries(<PrivacyScreen />))

    const table = await screen.findByRole('table', { name: 'Zum Löschen fällig' })

    expect(within(table).getByText('Gerhard Moll').closest('tr')?.textContent).toContain('Kunde')
    await user.click(screen.getByRole('button', { name: 'Ausgewählte löschen' }))

    const dialog = await screen.findByRole('alertdialog', {
      name: 'Zwei Leads und einen Kunden löschen?',
    })

    expect(dialog.textContent).toContain('Mit einem Kunden gehen')
    await user.click(within(dialog).getByRole('button', { name: 'Endgültig löschen' }))
    await waitFor(() => {
      expect(
        calls.filter((call) => call.path === '/privacy/erasures').map((call) => call.body),
      ).toEqual([
        { kind: 'prospect', ids: ['p-1', 'p-2'] },
        { kind: 'customer', ids: ['c-9'] },
      ])
    })
  })
})

describe('the staff that are due (#846)', () => {
  it('go each kind on its own, with what goes along with a year and a file', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) })

    signedInAs('owner')
    overview(
      true,
      [],
      [],
      [],
      [
        {
          deadlineId: 'd-4',
          kind: 'sickness',
          recordId: 'a-1',
          name: 'Jonas Albrecht',
          detail: 'Krankheit, letzter Tag 14.10.2025',
          dueOn: '2026-10-14',
        },
        {
          deadlineId: 'd-5',
          kind: 'staff_year',
          recordId: 'y-1',
          name: 'Klaus Berger',
          detail: 'Arbeitszeiten und Urlaub 2019',
          dueOn: '2026-01-01',
        },
        {
          deadlineId: 'd-6',
          kind: 'person',
          recordId: 'p-9',
          name: 'Dennis Kraft',
          detail: 'Akte, Austritt 30.06.2022',
          dueOn: '2026-01-01',
        },
      ],
    )
    render(inQueries(<PrivacyScreen />))

    const table = await screen.findByRole('table', { name: 'Zum Löschen fällig' })

    expect(within(table).getByText('Klaus Berger').closest('tr')?.textContent).toContain('Jahr')
    expect(within(table).getByText('Dennis Kraft').closest('tr')?.textContent).toContain('Akte')
    await user.click(screen.getByRole('button', { name: 'Ausgewählte löschen' }))

    const dialog = await screen.findByRole('alertdialog', {
      name: 'Eine Krankheit, ein Jahr und eine Akte löschen?',
    })

    expect(dialog.textContent).toContain('Mit einem Jahr gehen die Arbeitszeiten')
    expect(dialog.textContent).toContain('bleibt ihr Name, bis das letzte Jahr geht')
    await user.click(within(dialog).getByRole('button', { name: 'Endgültig löschen' }))
    await waitFor(() => {
      expect(
        calls.filter((call) => call.path === '/privacy/erasures').map((call) => call.body),
      ).toEqual([
        { kind: 'sickness', ids: ['a-1'] },
        { kind: 'staff_year', ids: ['y-1'] },
        { kind: 'person', ids: ['p-9'] },
      ])
    })
  })
})

describe('the site of a deleted customer that is due (#848)', () => {
  it('goes on its own, with what goes along with it', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) })

    signedInAs('owner')
    overview(
      true,
      [],
      [],
      [],
      [
        {
          deadlineId: 'd-7',
          kind: 'site',
          recordId: 's-3',
          name: 'Ferienhaus Winkler',
          detail: 'Strandweg 12, 25999 Kampen · Objekt, letztes Protokoll 20.04.2015',
          dueOn: '2025-04-20',
        },
      ],
    )
    render(inQueries(<PrivacyScreen />))

    const table = await screen.findByRole('table', { name: 'Zum Löschen fällig' })

    expect(within(table).getByText('Ferienhaus Winkler').closest('tr')?.textContent).toContain(
      'Objekt, letztes Protokoll 20.04.2015',
    )
    await user.click(screen.getByRole('button', { name: 'Ausgewählte löschen' }))

    const dialog = await screen.findByRole('alertdialog', { name: 'Ein Objekt löschen?' })

    expect(dialog.textContent).toContain('Mit einem Objekt gehen seine Anlagen samt Struktur')
    await user.click(within(dialog).getByRole('button', { name: 'Endgültig löschen' }))
    await waitFor(() => {
      expect(
        calls.filter((call) => call.path === '/privacy/erasures').map((call) => call.body),
      ).toEqual([{ kind: 'site', ids: ['s-3'] }])
    })
  })
})

describe('the words of the question', () => {
  it('count and name who goes', () => {
    expect(erasureQuestion({ prospect: 1 })).toBe('Einen Lead löschen?')
    expect(erasureQuestion({ prospect: 2 })).toBe('Zwei Leads löschen?')
    expect(erasureQuestion({ prospect: 13 })).toBe('13 Leads löschen?')
    expect(erasureQuestion({ customer: 1 })).toBe('Einen Kunden löschen?')
    expect(erasureQuestion({ prospect: 2, customer: 1 })).toBe(
      'Zwei Leads und einen Kunden löschen?',
    )
    expect(erasureQuestion({ sickness: 1, staff_year: 1, person: 1 })).toBe(
      'Eine Krankheit, ein Jahr und eine Akte löschen?',
    )
    expect(erasureQuestion({ staff_year: 2, person: 3 })).toBe('Zwei Jahre und drei Akten löschen?')
    expect(whoGoes(['A', 'B'])).toBe('A und B gehen endgültig.')
    expect(whoGoes(['A', 'B', 'C', 'D'])).toBe('Die 4 Ausgewählten gehen endgültig.')
  })
})
