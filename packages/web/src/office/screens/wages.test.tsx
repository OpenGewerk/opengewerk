import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import type { WageMonth } from '../../session/wages.js'
import { WageSupplementsScreen } from './wage-supplements.js'
import { nightsBetween, WagesScreen } from './wages.js'

/** The wages of a month and what the business pays on top (#347), on the screen. */

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useSyncStatus: () => ({ online: true }),
}))

const november: WageMonth = {
  month: '2026-11',
  policySet: true,
  state: 'DE-BW',
  people: [
    {
      personId: 'p-1',
      name: 'Jonas Monteur',
      workMinutes: 9_600,
      travelMinutes: 300,
      supplements: [
        { kind: 'night', basisPoints: 3_000, taxFreeBasisPoints: 2_500, minutes: 150 },
        { kind: 'emergency', basisPoints: 2_000, taxFreeBasisPoints: 0, minutes: 60 },
      ],
      daysAway: [
        {
          on: '2026-11-03' as never,
          minutes: 570,
          stay: 'none',
          allowanceCents: 1_400,
          limited: false,
          abroad: false,
          paidCents: 2_000,
          taxFreeCents: 1_400,
        },
        {
          on: '2026-11-04' as never,
          minutes: 570,
          stay: 'none',
          allowanceCents: 0,
          limited: true,
          abroad: false,
          paidCents: 2_000,
          taxFreeCents: 0,
        },
      ],
      nights: ['2026-11-10' as never],
    },
    {
      personId: 'p-2',
      name: 'Lena Planung',
      workMinutes: 0,
      travelMinutes: 0,
      supplements: [],
      daysAway: [],
      nights: [],
    },
  ],
}

let calls: { readonly method: string; readonly path: string; readonly body: unknown }[]
let answers: Map<string, unknown>
/** The settings the server does not take just now. */
let refused: Set<string>
/** What is sent arrives, and its answer does not: without a connection, or from a proxy whose server is gone. */
let lost: boolean | 'server'

function signedInAs(rights: readonly string[]) {
  answers.set('/api/auth/get-session', {
    user: { id: 'u-1', email: 'buero@nord.example.de', name: 'Britta Büro' },
    session: { activeTenantId: 't-1' },
  })
  answers.set('/auth/tenants', [aTenantChoice(['office'], { rights: [...rights] })])
}

let client: QueryClient

function shown(screenOf: React.ReactNode) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={client}>
      <InRouter>{screenOf}</InRouter>
    </QueryClientProvider>,
  )
}
const sent = (method: string) => calls.filter((call) => call.method === method)
/** Of every field on the screen, whether it takes nothing. */
const lockedFields = () => {
  const fields = [
    ...screen.getAllByRole<HTMLInputElement>('textbox'),
    ...screen.getAllByRole<HTMLInputElement>('checkbox'),
  ]

  // The percentages, the hours and what is paid for a day and a night away.
  expect(fields.length).toBeGreaterThan(10)

  return fields.map((each) => each.disabled)
}

beforeEach(() => {
  calls = []
  refused = new Set()
  lost = false
  answers = new Map<string, unknown>([
    ['/wages/2026-11', november],
    ['/settings/parameters', []],
  ])
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T10:00:00Z') })
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      method,
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    })

    if (lost && method !== 'GET') {
      return lost === 'server'
        ? Promise.resolve(new Response('<h1>502 Bad Gateway</h1>', { status: 502 }))
        : Promise.reject(new TypeError('Failed to fetch'))
    }

    const body: { readonly key?: string } =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as { key?: string }) : {}

    if (refused.has(body.key ?? '')) {
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Gerade nicht.' }), { status: 422 }),
      )
    }

    const answer = method === 'GET' ? answers.get(path) : {}

    return Promise.resolve(
      method === 'PUT' || method === 'DELETE'
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify(answer ?? {}), { status: answer === undefined ? 404 : 200 }),
    )
  })
})

afterEach(() => {
  cleanup()
  onlineManager.setOnline(true)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the wages of a month', () => {
  it('begin with the month that is over, with what is paid and what of it is free of tax', async () => {
    signedInAs(['time.read', 'absence.write'])
    shown(<WagesScreen />)

    const person = within(await screen.findByRole('region', { name: 'Jonas Monteur' }))
    const table = within(person.getByRole('table', { name: /Zuschläge/ }))

    expect(table.getByRole('row', { name: /^Nacht 2:30 Std\. 30 % 25 %$/ })).toBeTruthy()
    expect(table.getByRole('row', { name: /^Notdienst 1:00 Std\. 20 % 0 %$/ })).toBeTruthy()
    expect(person.getByText(/Auslöse 40,00\s€, davon steuerfrei 14,00\s€/)).toBeTruthy()
    expect(person.getByText('Länger als drei Monate am selben Ort')).toBeTruthy()
    expect(screen.getByText('Ohne Einträge in diesem Monat: Lena Planung.')).toBeTruthy()
  })

  it('take the nights between arrival and departure, and one out again', async () => {
    signedInAs(['time.read', 'absence.write'])
    shown(<WagesScreen />)

    const person = within(await screen.findByRole('region', { name: 'Jonas Monteur' }))
    const user = userEvent.setup()
    const add = screen.getByRole('button', { name: 'Eintragen' })
    const payrollReads = () =>
      sent('GET').filter((call) => call.path.startsWith('/payroll/months/')).length

    await user.type(screen.getByLabelText('Anreise'), '2026-11-17')
    await user.type(screen.getByLabelText('Abreise'), '2026-11-17')
    await user.click(add)
    expect(screen.getByRole('alert').textContent).toContain('wer auswärts übernachtet hat')
    await user.selectOptions(screen.getByLabelText('Person'), 'Lena Planung')
    await user.click(add)
    expect(screen.getByRole('alert').textContent).toBe('Die Abreise muss nach der Anreise liegen.')
    await user.clear(screen.getByLabelText('Abreise'))
    await user.click(add)
    expect(screen.getByRole('alert').textContent).toBe(
      'Bitte den Tag der Anreise und den der Abreise eintragen.',
    )
    await user.type(screen.getByLabelText('Abreise'), '2026-11-19')
    const read = payrollReads()

    await user.click(add)
    await waitFor(() => {
      expect(sent('PUT').map((call) => call.path)).toEqual([
        '/wages/people/p-2/nights/2026-11-17',
        '/wages/people/p-2/nights/2026-11-18',
      ])
    })
    // A night changes the allowance, so what goes to the payroll is read anew.
    await waitFor(() => {
      expect(payrollReads()).toBeGreaterThan(read)
    })

    const again = payrollReads()

    await user.click(
      await person.findByRole('button', { name: 'Übernachtung vom 10.11.2026 entfernen' }),
    )
    await waitFor(() => {
      expect(sent('DELETE').map((call) => call.path)).toEqual([
        '/wages/people/p-1/nights/2026-11-10',
      ])
    })
    // One less changes it as well.
    await waitFor(() => {
      expect(payrollReads()).toBeGreaterThan(again)
    })
  })

  it('say nothing of a failure where only the answer got lost', async () => {
    signedInAs(['time.read', 'absence.write'])
    shown(<WagesScreen />)

    const user = userEvent.setup()
    const with1 = (nights: readonly string[]) => {
      answers.set('/wages/2026-11', {
        ...november,
        people: november.people.map((each, at) => (at === 1 ? { ...each, nights } : each)),
      })
    }
    const enter = async () => {
      await user.selectOptions(await screen.findByLabelText('Person'), 'Lena Planung')
      await user.clear(screen.getByLabelText('Anreise'))
      await user.type(screen.getByLabelText('Anreise'), '2026-11-17')
      await user.clear(screen.getByLabelText('Abreise'))
      await user.type(screen.getByLabelText('Abreise'), '2026-11-19')
      await user.click(screen.getByRole('button', { name: 'Eintragen' }))
    }

    lost = true
    // One of the two did not arrive.
    with1(['2026-11-17'])
    await enter()
    await screen.findByRole('button', { name: 'Übernachtung vom 17.11.2026 entfernen' })
    expect(screen.getByRole('alert').textContent).toContain('Verbindung')
    with1(['2026-11-17', '2026-11-18'])
    await enter()
    await screen.findByRole('button', { name: 'Übernachtung vom 18.11.2026 entfernen' })
    expect(screen.queryByRole('alert')).toBeNull()
    with1(['2026-11-17'])
    await user.click(screen.getByRole('button', { name: 'Übernachtung vom 18.11.2026 entfernen' }))
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Übernachtung vom 18.11.2026 entfernen' }),
      ).toBeNull()
    })
    expect(screen.queryByRole('alert')).toBeNull()
    // Nothing was read of this one that tells it had arrived.
    await user.click(screen.getByRole('button', { name: 'Übernachtung vom 17.11.2026 entfernen' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Verbindung')
  })

  it('stay with what is typed where the month does not load anew', async () => {
    signedInAs(['time.read', 'absence.write'])
    shown(<WagesScreen />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Anreise')
    const answered = globalThis.fetch

    await user.selectOptions(screen.getByLabelText('Person'), 'Lena Planung')
    await user.type(field, '2026-11-17')
    await user.type(screen.getByLabelText('Abreise'), '2026-11-19')
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await user.click(screen.getByRole('button', { name: 'Eintragen' }))

    // The night did not arrive, and nor did the month asked for after it.
    const [again] = await screen.findAllByRole('button', { name: 'Noch einmal laden' })

    expect(screen.getByLabelText('Anreise')).toBe(field)
    expect(field).toHaveProperty('value', '2026-11-17')
    expect(screen.getByRole('alert').textContent).toContain('Verbindung')
    vi.stubGlobal('fetch', answered)
    await user.click(again as HTMLElement)
    await waitFor(() => {
      expect(client.getQueryState(['wages', '2026-11'])?.status).toBe('success')
    })
    expect(screen.getByLabelText('Anreise')).toBe(field)

    // Whom the server refuses it now sees nothing of it any more.
    answers.delete('/wages/2026-11')
    await act(() => client.invalidateQueries())
    await waitFor(() => {
      expect(screen.queryByLabelText('Anreise')).toBeNull()
    })
  })

  const enter = async (from: string, until: string) => {
    fireEvent.change(screen.getByLabelText('Person'), { target: { value: 'p-2' } })
    fireEvent.change(screen.getByLabelText('Anreise'), { target: { value: from } })
    fireEvent.change(screen.getByLabelText('Abreise'), { target: { value: until } })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Eintragen' }))
  }

  it('are entered where the month shows them, and not without a word in another', async () => {
    signedInAs(['time.read', 'absence.write'])
    shown(<WagesScreen />)
    await screen.findByRole('region', { name: 'Jonas Monteur' })

    for (const [from, until] of [
      ['2026-10-05', '2026-10-07'],
      ['2026-10-29', '2026-10-31'],
      ['2026-12-01', '2026-12-03'],
    ] as const) {
      await enter(from, until)
      expect(screen.getByRole('alert').textContent).toBe(
        'Diese Nächte liegen nicht im November 2026. Bitte den Monat wechseln.',
      )
    }

    expect(sent('PUT')).toEqual([])
    // The night into the first and the one into the next month stand here.
    await enter('2026-10-31', '2026-11-01')
    await waitFor(() => {
      expect(sent('PUT').map((call) => call.path)).toEqual(['/wages/people/p-2/nights/2026-10-31'])
    })
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Anreise').value).toBe('')
    })
    await enter('2026-11-30', '2026-12-02')
    await waitFor(() => {
      expect(sent('PUT').map((call) => call.path)).toEqual([
        '/wages/people/p-2/nights/2026-10-31',
        '/wages/people/p-2/nights/2026-11-30',
        '/wages/people/p-2/nights/2026-12-01',
      ])
    })
  })

  it('stand in another month too where only the answer got lost, as that one says', async () => {
    signedInAs(['time.read', 'absence.write'])
    shown(<WagesScreen />)
    await screen.findByRole('region', { name: 'Jonas Monteur' })

    const having = (of: string, nights: readonly string[]) => {
      answers.set(`/wages/${of}`, {
        ...november,
        people: november.people.map((each, at) => (at === 1 ? { ...each, nights } : each)),
      })
    }

    lost = true
    having('2026-11', ['2026-11-30'])
    having('2026-12', [])
    await enter('2026-11-30', '2026-12-02')
    // The one in December did not arrive, and the page alone does not show that.
    await screen.findByRole('button', { name: 'Übernachtung vom 30.11.2026 entfernen' })
    expect(screen.getByRole('alert').textContent).toContain('Verbindung')
    having('2026-12', ['2026-12-01'])
    await enter('2026-11-30', '2026-12-02')
    await waitFor(() => {
      expect(sent('PUT')).toHaveLength(2)
      expect(screen.getByLabelText('Anreise')).toHaveProperty('disabled', false)
      expect(screen.queryByRole('alert')).toBeNull()
    })
  })

  it('are told where they stand in a month the page does not show, until something is typed', async () => {
    signedInAs(['time.read', 'absence.write'])
    shown(<WagesScreen />)
    await screen.findByRole('region', { name: 'Jonas Monteur' })
    await enter('2026-11-30', '2026-12-02')
    expect((await screen.findByRole('status')).textContent).toBe(
      'Eingetragen, auch eine Nacht im Dezember 2026.',
    )
    await enter('2026-10-28', '2026-12-02')
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe('Höchstens ein Monat auf einmal.')
    await enter('2026-10-28', '2026-11-02')
    expect((await screen.findByRole('status')).textContent).toBe(
      'Eingetragen, auch 3 Nächte im Oktober 2026.',
    )
    // And its calendar lets such a day be picked.
    expect(screen.getByLabelText<HTMLInputElement>('Anreise').min).toBe('')
    // Nothing to tell of those the page shows.
    await enter('2026-10-31', '2026-11-02')
    await waitFor(() => {
      expect(sent('PUT')).toHaveLength(9)
    })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('are none between days nobody can reckon with', () => {
    expect(nightsBetween('2026-12-31', '2027-01-02')).toEqual(['2026-12-31', '2027-01-01'])
    expect(nightsBetween('2026-11-18', '2026-11-18')).toEqual([])
    // A browser takes a year of six digits.
    expect(nightsBetween('202026-11-18', '202026-11-19')).toBeNull()
    expect(nightsBetween('2026-11-18', '202026-11-19')).toBeNull()
    expect(nightsBetween('', '2026-11-19')).toBeNull()
  })

  it('show the nights to whoever may only read them, and nothing to nobody else', async () => {
    signedInAs(['time.read'])
    shown(<WagesScreen />)

    const person = within(await screen.findByRole('region', { name: 'Jonas Monteur' }))

    expect(person.getByText('10.11. auf 11.11.')).toBeTruthy()
    expect(person.queryByRole('button')).toBeNull()
    expect(screen.queryByLabelText('Anreise')).toBeNull()
    cleanup()
    signedInAs(['job.read'])
    shown(<WagesScreen />)
    expect(await screen.findByText(/kommt aus den Arbeitszeiten aller/)).toBeTruthy()
    expect(sent('GET').filter((call) => call.path === '/wages/2026-11')).toHaveLength(1)
  })

  it('say what is missing: the settings of the business, and the state for its holidays', async () => {
    signedInAs(['time.read'])
    answers.set('/wages/2026-11', { ...november, policySet: false, state: null })
    shown(<WagesScreen />)
    expect(
      (await screen.findByRole('link', { name: 'Einstellungen, Lohnzuschläge' })).getAttribute(
        'href',
      ),
    ).toBe('/einstellungen/lohnzuschlaege')
    expect(
      screen.getByText(
        /^Ohne Bundesland des Betriebs zählt ein Feiertag nur an Objekten, deren Bundesland OpenGewerk kennt\./,
      ),
    ).toBeTruthy()
  })
})

describe('what the business pays on top', () => {
  it('is sent from the beginning of the month that is over the first time, only what was changed', async () => {
    signedInAs(['settings.read', 'settings.write'])
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()

    await user.type(await screen.findByLabelText('Nacht'), '25')
    await user.type(screen.getByLabelText(/^Auslöse ohne Übernachtung/), '14,00')
    await user.click(screen.getByRole('checkbox', { name: /nur der höchste/ }))
    await user.click(screen.getByRole('checkbox', { name: /24\. Dezember/ }))
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect((await screen.findByRole('status')).textContent).toContain('01.11.2026')
    expect(sent('POST').map((call) => call.body)).toEqual([
      { key: 'wage.night_basis_points', from: '2026-11-01', value: 2_500, note: null },
      { key: 'wage.away_day_cents', from: '2026-11-01', value: 1_400, note: null },
      { key: 'wage.only_highest', from: '2026-11-01', value: 1, note: null },
      { key: 'wage.eves', from: '2026-11-01', value: 1, note: null },
    ])
  })

  it('takes nothing typed while it is being saved, which would not be', async () => {
    signedInAs(['settings.read', 'settings.write'])
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const answered = globalThis.fetch
    const waiting: (() => void)[] = []

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        await new Promise<void>((resolve) => waiting.push(resolve))
      }

      return answered(path, init)
    })
    await user.type(await screen.findByLabelText('Nacht'), '25')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(waiting).toHaveLength(1)
    })
    expect(new Set(lockedFields())).toEqual(new Set([true]))
    waiting[0]?.()
    await screen.findByRole('status')
    await waitFor(() => {
      expect(new Set(lockedFields())).toEqual(new Set([false]))
    })
  })

  it('waits for the connection where it goes once the change is saved', async () => {
    signedInAs(['settings.read', 'settings.write'])
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const night = await screen.findByLabelText<HTMLInputElement>('Nacht')
    const kept = (value: number) => {
      answers.set('/settings/parameters', [
        {
          key: 'wage.night_basis_points',
          value,
          validFrom: '2026-11-01',
          validUntil: null,
          note: null,
        },
      ])
    }

    await user.type(night, '25')

    const button = screen.getByRole('button', { name: 'Speichern' })
    const answered = globalThis.fetch

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const answer = await answered(path, init)

      if (init?.method === 'POST') {
        onlineManager.setOnline(false)
      }

      return answer
    })
    // As it stands once it is read: somebody else put it right by then.
    kept(3_000)
    await user.click(button)
    await screen.findByRole('status')
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(night.disabled).toBe(true)
    act(() => {
      onlineManager.setOnline(true)
    })
    await waitFor(() => {
      expect(night.disabled).toBe(false)
    })
    expect(night.value).toBe('30')
  })

  it('goes on from the same day where it broke off halfway', async () => {
    signedInAs(['settings.read', 'settings.write'])
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()

    await user.type(await screen.findByLabelText('Nacht'), '25')
    await user.type(screen.getByLabelText(/^Auslöse ohne Übernachtung/), '14,00')
    refused.add('wage.away_day_cents')
    // The first one is kept by then, and would let the next begin with this month.
    answers.set('/settings/parameters', [
      {
        key: 'wage.night_basis_points',
        value: 2_500,
        validFrom: '2026-11-01',
        validUntil: null,
        note: null,
      },
    ])

    const loaded = () => client.getQueryData(['parameters'])

    expect(loaded()).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('alert')
    await waitFor(() => {
      expect(loaded()).toHaveLength(1)
    })
    refused.clear()
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect((await screen.findByRole('status')).textContent).toContain('01.11.2026')
    // The one that went through, the one that was refused, and that one again.
    expect(sent('POST').map((call) => call.body)).toMatchObject([
      { key: 'wage.night_basis_points', from: '2026-11-01' },
      { key: 'wage.away_day_cents', from: '2026-11-01' },
      { key: 'wage.away_day_cents', from: '2026-11-01' },
    ])
  })

  it('goes on from the same later day, where what broke off was kept from this month on already', async () => {
    signedInAs(['settings.read', 'settings.write'])

    const kept = (key: string, value: number, validFrom: string) => ({
      key,
      value,
      validFrom,
      validUntil: null,
      note: null,
    })
    const before = [
      kept('wage.night_basis_points', 2_500, '2026-12-04'),
      kept('wage.sunday_basis_points', 5_000, '2026-12-01'),
    ]

    answers.set('/settings/parameters', before)
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const night = await screen.findByLabelText('Nacht')
    const sunday = screen.getByLabelText('Sonntag')

    await user.clear(night)
    await user.type(night, '30')
    await user.clear(sunday)
    await user.type(sunday, '60')
    refused.add('wage.sunday_basis_points')
    answers.set('/settings/parameters', [
      ...before,
      kept('wage.night_basis_points', 3_000, '2026-12-05'),
    ])
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    const failed = async (times: number) => {
      await waitFor(() => {
        expect(sent('POST')).toHaveLength(times)
        expect(sunday).toHaveProperty('disabled', false)
      })
    }

    await failed(2)
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await failed(3)
    refused.clear()
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect((await screen.findByRole('status')).textContent).toContain('05.12.2026')
    // By itself it could begin on the second, and the night would not hold from then on.
    expect(sent('POST').map((call) => call.body)).toMatchObject([
      { key: 'wage.night_basis_points', from: '2026-12-05' },
      { key: 'wage.sunday_basis_points', from: '2026-12-05' },
      { key: 'wage.sunday_basis_points', from: '2026-12-05' },
      { key: 'wage.sunday_basis_points', from: '2026-12-05' },
    ])
  })

  it('puts the rest of what broke off off no further, whatever is typed once more', async () => {
    signedInAs(['settings.read', 'settings.write'])

    const kept = (key: string, value: number, validFrom: string) => ({
      key,
      value,
      validFrom,
      validUntil: null,
      note: null,
    })
    const nights = [kept('wage.night_basis_points', 2_500, '2026-12-01')]
    const sunday = kept('wage.sunday_basis_points', 5_000, '2026-12-01')
    const reads = () => {
      answers.set('/settings/parameters', [...nights, sunday])
    }

    reads()
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Nacht')
    const save = async (night: string, value: number, from: string, times: number) => {
      await user.clear(field)
      await user.type(field, night)
      nights.push(kept('wage.night_basis_points', value, from))
      reads()
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await waitFor(() => {
        expect(sent('POST')).toHaveLength(times)
        expect(field).toHaveProperty('disabled', false)
      })
    }

    await user.clear(screen.getByLabelText('Sonntag'))
    await user.type(screen.getByLabelText('Sonntag'), '60')
    refused.add('wage.sunday_basis_points')
    await save('30', 3_000, '2026-12-02', 2)
    await save('35', 3_500, '2026-12-03', 4)
    refused.clear()
    await save('40', 4_000, '2026-12-04', 6)
    expect(screen.getByRole('status').textContent).toBe(
      'Gespeichert, gilt ab dem 02.12.2026. Was ab dann schon gespeichert war, ändert sich ab dem 04.12.2026.',
    )
    expect(sent('POST').map((call) => call.body)).toMatchObject([
      { key: 'wage.night_basis_points', from: '2026-12-02' },
      { key: 'wage.sunday_basis_points', from: '2026-12-02' },
      { key: 'wage.night_basis_points', from: '2026-12-03' },
      { key: 'wage.sunday_basis_points', from: '2026-12-02' },
      { key: 'wage.night_basis_points', from: '2026-12-04' },
      { key: 'wage.sunday_basis_points', from: '2026-12-02' },
    ])
  })

  it('goes on from no later day where nothing was kept from it', async () => {
    signedInAs(['settings.read', 'settings.write'])
    answers.set(
      '/settings/parameters',
      [
        ['wage.night_basis_points', '2026-12-04'],
        ['wage.sunday_basis_points', '2026-12-01'],
        // From that day too, and nothing of it.
        ['wage.holiday_basis_points', '2026-12-05'],
      ].map(([key, validFrom]) => ({ key, value: 2_500, validFrom, validUntil: null, note: null })),
    )
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const night = await screen.findByLabelText('Nacht')
    const sunday = screen.getByLabelText('Sonntag')
    const type = async (field: HTMLElement, value: string) => {
      await user.clear(field)
      await user.type(field, value)
    }

    await type(night, '30')
    await type(sunday, '60')
    refused.add('wage.night_basis_points')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('alert')
    await waitFor(() => {
      expect(night).toHaveProperty('disabled', false)
    })
    await type(night, '25')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect((await screen.findByRole('status')).textContent).toContain('02.12.2026')
    expect(sent('POST').map((call) => call.body)).toMatchObject([
      { key: 'wage.night_basis_points', from: '2026-12-05' },
      { key: 'wage.sunday_basis_points', from: '2026-12-02' },
    ])
  })

  it.each([
    ['another', false],
    ['another, and once more what was kept,', true],
  ] as const)(
    'begins anew where all that had broken off was taken back for %s',
    async (_, again) => {
      signedInAs(['settings.read', 'settings.write'])
      shown(<WageSupplementsScreen />)

      const user = userEvent.setup()
      const away = () => screen.getByLabelText(/^Auslöse ohne Übernachtung/)

      await user.type(await screen.findByLabelText('Nacht'), '25')
      await user.type(away(), '14,00')
      refused.add('wage.away_day_cents')
      answers.set('/settings/parameters', [
        {
          key: 'wage.night_basis_points',
          value: 2_500,
          validFrom: '2026-11-01',
          validUntil: null,
          note: null,
        },
      ])
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await screen.findByRole('alert')
      await waitFor(() => {
        expect(away()).toHaveProperty('disabled', false)
      })
      refused.clear()
      await user.clear(away())

      if (again) {
        await user.clear(screen.getByLabelText('Nacht'))
        await user.type(screen.getByLabelText('Nacht'), '30')
      }

      await user.type(screen.getByLabelText('Sonntag'), '50')
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      expect((await screen.findByRole('status')).textContent).toContain('01.12.2026')
      expect(
        sent('POST')
          .slice(2)
          .map((call) => call.body),
      ).toMatchObject([
        ...(again ? [{ key: 'wage.night_basis_points', value: 3_000, from: '2026-12-01' }] : []),
        { key: 'wage.sunday_basis_points', from: '2026-12-01' },
      ])
    },
  )

  it.each([
    ['the connection is lost', true],
    ['the server cannot answer', 'server'],
  ] as const)('goes on from the same day also where %s twice', async (_, gone) => {
    signedInAs(['settings.read', 'settings.write'])
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const save = async (times: number) => {
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await waitFor(() => {
        expect(sent('POST')).toHaveLength(times)
        expect(screen.getByLabelText('Nacht')).toHaveProperty('disabled', false)
      })
    }

    await user.type(await screen.findByLabelText('Nacht'), '25')
    await user.type(screen.getByLabelText(/^Auslöse ohne Übernachtung/), '14,00')
    // The first one is kept, and its answer does not arrive.
    answers.set('/settings/parameters', [
      {
        key: 'wage.night_basis_points',
        value: 2_500,
        validFrom: '2026-11-01',
        validUntil: null,
        note: null,
      },
    ])
    lost = gone
    await save(1)
    await save(2)
    lost = false
    await save(3)
    expect(sent('POST').map((call) => call.body)).toMatchObject([
      { key: 'wage.night_basis_points', from: '2026-11-01' },
      { key: 'wage.away_day_cents', from: '2026-11-01' },
      { key: 'wage.away_day_cents', from: '2026-11-01' },
    ])
  })

  it('goes on from the same day also where a value is refused twice, and put right then', async () => {
    signedInAs(['settings.read', 'settings.write'])
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const save = async (times: number) => {
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await waitFor(() => {
        expect(sent('POST')).toHaveLength(times)
        expect(screen.getByLabelText('Nacht')).toHaveProperty('disabled', false)
      })
    }

    await user.type(await screen.findByLabelText('Nacht'), '25')
    await user.type(screen.getByLabelText(/^Auslöse ohne Übernachtung/), '14,00')
    answers.set('/settings/parameters', [
      {
        key: 'wage.night_basis_points',
        value: 2_500,
        validFrom: '2026-11-01',
        validUntil: null,
        note: null,
      },
    ])
    refused.add('wage.away_day_cents')
    await save(2)
    await save(3)
    refused.clear()
    await user.clear(screen.getByLabelText(/^Auslöse ohne Übernachtung/))
    await user.type(screen.getByLabelText(/^Auslöse ohne Übernachtung/), '12,00')
    await save(4)
    expect(sent('POST').map((call) => call.body)).toMatchObject([
      { key: 'wage.night_basis_points', from: '2026-11-01' },
      { key: 'wage.away_day_cents', from: '2026-11-01', value: 1_400 },
      { key: 'wage.away_day_cents', from: '2026-11-01', value: 1_400 },
      { key: 'wage.away_day_cents', from: '2026-11-01', value: 1_200 },
    ])
  })

  it.each([
    [
      'cannot answer',
      () => Promise.resolve(new Response('<h1>502 Bad Gateway</h1>', { status: 502 })),
    ],
    ['is not there', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)(
    'goes on from the same day also where the server %s for a while',
    async (_, answer) => {
      signedInAs(['settings.read', 'settings.write'])
      shown(<WageSupplementsScreen />)

      const user = userEvent.setup()
      const night = await screen.findByLabelText('Nacht')
      const away = () => screen.getByLabelText<HTMLInputElement>(/^Auslöse ohne Übernachtung/)
      const answered = globalThis.fetch
      let gone = false

      await user.type(night, '25')
      await user.type(away(), '14,00')
      // The first one is kept, and from then on nothing answers, reading neither.
      answers.set('/settings/parameters', [
        {
          key: 'wage.night_basis_points',
          value: 2_500,
          validFrom: '2026-11-01',
          validUntil: null,
          note: null,
        },
      ])
      vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
        if (gone) {
          return answer()
        }

        const said = await answered(path, init)

        gone = init?.method === 'POST'

        return said
      })
      await user.click(screen.getByRole('button', { name: 'Speichern' }))

      const again = await screen.findByRole('button', { name: 'Noch einmal laden' })

      expect(away().value).toBe('14,00')
      expect(away().disabled).toBe(true)
      vi.stubGlobal('fetch', answered)
      await user.click(again)
      await waitFor(() => {
        expect(away().disabled).toBe(false)
      })
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      expect((await screen.findByRole('status')).textContent).toContain('01.11.2026')
      expect(sent('POST').map((call) => call.body)).toMatchObject([
        { key: 'wage.night_basis_points', from: '2026-11-01' },
        { key: 'wage.away_day_cents', from: '2026-11-01', value: 1_400 },
      ])
    },
  )

  it('begins with this month only for a value kept already that is typed once more', async () => {
    signedInAs(['settings.read', 'settings.write'])
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const night = await screen.findByLabelText('Nacht')

    await user.type(night, '25')
    await user.type(screen.getByLabelText(/^Auslöse ohne Übernachtung/), '14,00')
    answers.set('/settings/parameters', [
      {
        key: 'wage.night_basis_points',
        value: 2_500,
        validFrom: '2026-11-01',
        validUntil: null,
        note: null,
      },
    ])
    refused.add('wage.away_day_cents')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(sent('POST')).toHaveLength(2)
      expect(night).toHaveProperty('disabled', false)
    })
    refused.clear()
    await user.clear(night)
    await user.type(night, '30')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect((await screen.findByRole('status')).textContent).toBe(
      'Gespeichert, gilt ab dem 01.11.2026. Was ab dann schon gespeichert war, ändert sich ab dem 01.12.2026.',
    )
    // The server refuses a second value for the night from the same day.
    expect(
      sent('POST')
        .slice(2)
        .map((call) => call.body),
    ).toMatchObject([
      { key: 'wage.night_basis_points', from: '2026-12-01', value: 3_000 },
      { key: 'wage.away_day_cents', from: '2026-11-01', value: 1_400 },
    ])
    // Typed anew, it is not saved.
    await user.type(night, '5')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('begins with the month for one never set, also where another is kept from its first already', async () => {
    signedInAs(['settings.read', 'settings.write'])
    answers.set(
      '/settings/parameters',
      [
        ['wage.night_basis_points', '2026-12-01'],
        // Changed again since, and not now.
        ['wage.holiday_basis_points', '2026-12-04'],
      ].map(([key, validFrom]) => ({ key, value: 2_500, validFrom, validUntil: null, note: null })),
    )
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const night = await screen.findByLabelText('Nacht')

    await user.type(screen.getByLabelText('Sonntag'), '50')
    await user.clear(night)
    await user.type(night, '30')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect((await screen.findByRole('status')).textContent).toBe(
      'Gespeichert, gilt ab dem 01.12.2026. Was ab dann schon gespeichert war, ändert sich ab dem 02.12.2026.',
    )
    expect(sent('POST').map((call) => call.body)).toEqual([
      { key: 'wage.night_basis_points', from: '2026-12-02', value: 3_000, note: null },
      { key: 'wage.sunday_basis_points', from: '2026-12-01', value: 5_000, note: null },
    ])
  })

  it('writes nothing back that somebody else changed since the page was opened', async () => {
    const stand = (validFrom: string, values: Readonly<Record<string, number>>) => {
      answers.set(
        '/settings/parameters',
        Object.entries(values).map(([key, value]) => ({
          key,
          value,
          validFrom,
          validUntil: null,
          note: null,
        })),
      )
    }

    signedInAs(['settings.read', 'settings.write'])
    stand('2026-01-01', { 'wage.night_basis_points': 2_500, 'wage.away_day_cents': 1_300 })
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const type = async (label: string | RegExp, text: string) => {
      const field = await screen.findByLabelText(label)

      await user.clear(field)
      await user.type(field, text)
    }
    const save = () => user.click(screen.getByRole('button', { name: 'Speichern' }))
    const standsThere = (label: string | RegExp) =>
      screen.getByLabelText<HTMLInputElement>(label).value

    await type(/^Auslöse ohne Übernachtung/, '14,00')
    // While this is saved, somebody else raises the night, has the highest alone
    // count, and sets the allowance back to what it was.
    stand('2026-10-01', {
      'wage.night_basis_points': 3_000,
      'wage.only_highest': 1,
      'wage.away_day_cents': 1_300,
    })
    await save()
    await screen.findByRole('status')
    // Read anew after it is said to be saved.
    await waitFor(() => {
      expect([standsThere('Nacht'), standsThere(/^Auslöse ohne Übernachtung/)]).toEqual([
        '30',
        '13,00',
      ])
    })
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: /nur der höchste/ }).checked,
    ).toBe(true)
    await type('Sonntag', '50')
    await save()
    await waitFor(() => {
      expect(sent('POST').map((call) => call.body)).toMatchObject([
        { key: 'wage.away_day_cents', value: 1_400 },
        { key: 'wage.sunday_basis_points', value: 5_000 },
      ])
    })
  })

  it('is emptied as nothing paid, and a time as the night of the law, from this month on', async () => {
    signedInAs(['settings.read', 'settings.write'])
    answers.set(
      '/settings/parameters',
      [
        ['wage.night_late_basis_points', 4_000],
        ['wage.sunday_basis_points', 0],
        ['wage.night_until_minute', 300],
      ].map(([key, value]) => ({
        key,
        value,
        validFrom: '2026-01-01',
        validUntil: null,
        note: null,
      })),
    )
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()

    expect((await screen.findByLabelText<HTMLInputElement>('Sonntag')).value).toBe('')
    await user.clear(screen.getByLabelText('Nacht, 0 bis 4 Uhr'))
    await user.clear(screen.getByLabelText('bis'))
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('status')
    expect(sent('POST').map((call) => call.body)).toEqual([
      { key: 'wage.night_late_basis_points', from: '2026-12-01', value: 0, note: null },
      { key: 'wage.night_until_minute', from: '2026-12-01', value: 360, note: null },
    ])
  })

  it('begins with the month it is saved in, where the page is open since the one before', async () => {
    signedInAs(['settings.read', 'settings.write'])
    answers.set('/settings/parameters', [
      {
        key: 'wage.sunday_basis_points',
        value: 2_500,
        validFrom: '2026-01-01',
        validUntil: null,
        note: null,
      },
    ])
    vi.setSystemTime(new Date('2026-12-31T10:00:00Z'))
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const sunday = await screen.findByLabelText('Sonntag')

    await user.clear(sunday)
    await user.type(sunday, '50')
    vi.setSystemTime(new Date('2027-01-01T10:00:00Z'))
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect((await screen.findByRole('status')).textContent).toBe(
      'Gespeichert, gilt ab dem 01.01.2027.',
    )
    expect(sent('POST').map((call) => call.body)).toEqual([
      { key: 'wage.sunday_basis_points', from: '2027-01-01', value: 5_000, note: null },
    ])
  })

  it('says that nothing changed, where nothing was', async () => {
    signedInAs(['settings.read', 'settings.write'])
    shown(<WageSupplementsScreen />)
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Speichern' }))
    expect((await screen.findByRole('status')).textContent).toBe(
      'Es gilt schon alles so, zu ändern gab es nichts.',
    )
    expect(sent('POST')).toEqual([])
  })

  it('says which field it cannot read, and sends nothing then', async () => {
    signedInAs(['settings.read', 'settings.write'])
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const from = await screen.findByLabelText('Nacht von')

    await user.clear(from)
    await user.type(from, 'abends')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect((await screen.findByRole('alert')).textContent).toContain('„Nacht von“')
    expect(sent('POST')).toEqual([])
  })

  it('changes nothing out of an old state, and keeps what is typed until it is read anew', async () => {
    signedInAs(['settings.read', 'settings.write'])
    shown(<WageSupplementsScreen />)

    const user = userEvent.setup()
    const night = await screen.findByLabelText<HTMLInputElement>('Nacht')
    const held = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Speichern' }).closest('fieldset')
        ?.disabled
    const answered = globalThis.fetch

    await user.type(night, '25')
    expect(held()).toBe(false)
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await act(() => client.invalidateQueries({ queryKey: ['parameters'] }))
    expect(
      await screen.findByText(/Ändern lässt es sich erst wieder, wenn er da ist\./),
    ).toBeTruthy()
    expect(held()).toBe(true)
    vi.stubGlobal('fetch', answered)
    await user.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(held()).toBe(false)
    })
    expect(night.value).toBe('25')
  })

  it('is read and not changed without the right', async () => {
    signedInAs(['settings.read'])
    shown(<WageSupplementsScreen />)
    await screen.findByLabelText('Sonntag')
    expect(new Set(lockedFields())).toEqual(new Set([true]))
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
  })
})
