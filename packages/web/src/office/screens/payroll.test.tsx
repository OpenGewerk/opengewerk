import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import type { PayrollMonth, PayrollSetup } from '../../session/payroll.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { WagesScreen } from './wages.js'
import { PayrollPanel, payrollTexts, typedMinutes } from './payroll-panel.js'
import { PayrollSettingsScreen } from './payroll-settings.js'

/** The month as it goes to the payroll, and the numbers it needs (#348), on the screen. */

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useSyncStatus: () => ({ online: true }),
}))

const line = (kind: string, change: object = {}) =>
  ({
    kind,
    on: null,
    basisPoints: null,
    taxFreeBasisPoints: null,
    minutes: 0,
    halfDays: 0,
    cents: 0,
    count: 1,
    ...change,
  }) as never

const open: PayrollMonth = {
  month: '2026-11',
  version: 'v-1',
  program: 'lodas',
  gaps: [],
  blocked: null,
  changesTold: true,
  unfiled: [],
  notes: [],
  exported: null,
  people: [
    {
      personId: 'p-1',
      name: 'Jonas Monteur',
      personnelNumber: 1_001,
      salaried: false,
      businessIsFirstWorkplace: true,
      balanceMinutes: 270,
      balanceNowMinutes: 270,
      payoutMinutes: 0,
      payoutVersion: 0,
      lines: [
        line('work', { minutes: 9_600 }),
        line('vacation', { on: '2026-11-05', minutes: 480, halfDays: 2 }),
        line('vacation', { on: '2026-11-06', minutes: 180, halfDays: 1 }),
        line('allowance_free', { cents: 5_600 }),
      ],
      corrections: [
        {
          month: '2026-10',
          lines: [
            line('work', { minutes: -480 }),
            line('sickness', { on: '2026-10-09', minutes: 480, halfDays: 2 }),
          ],
        },
      ],
    },
  ],
}
const setup: PayrollSetup = {
  settings: {
    program: 'lodas',
    adviserNumber: 28_547,
    clientNumber: null,
    wageTypes: { work: 440 },
  },
  settingsVersion: 4,
  people: [
    {
      personId: 'p-1',
      name: 'Jonas Monteur',
      personnelNumber: null,
      salaried: false,
      businessIsFirstWorkplace: true,
      version: 2,
    },
  ],
}

let calls: { readonly method: string; readonly path: string; readonly body: unknown }[]
let answers: Map<string, unknown>
// What is sent arrives, and its answer does not.
let lost: boolean
// What is sent is turned away, for somebody else was faster.
let outrun: boolean
// What is sent is not answered before this is.
let held: Promise<void>

function signedInAs(rights: readonly string[]) {
  answers.set('/api/auth/get-session', {
    user: { id: 'u-1', email: 'buero@nord.example.de', name: 'Britta Büro' },
    session: { activeTenantId: 't-1' },
  })
  answers.set('/auth/tenants', [aTenantChoice(['office'], { rights: [...rights] })])
}

let client: QueryClient

const shown = (what: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={(client = new QueryClient({ defaultOptions: { queries: { retry: false } } }))}
    >
      <InRouter>{what}</InRouter>
    </QueryClientProvider>,
  )
const sent = () => calls.filter((call) => call.method !== 'GET')

beforeEach(() => {
  calls = []
  lost = false
  outrun = false
  held = Promise.resolve()
  answers = new Map<string, unknown>([
    ['/payroll/months/2026-11', open],
    ['/payroll/settings', setup],
  ])
  signedInAs(['absence.write', 'settings.read', 'settings.write'])
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      method,
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    })

    if (lost && method !== 'GET') {
      return Promise.reject(new TypeError('Failed to fetch'))
    }

    if (outrun && method !== 'GET') {
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Jemand anderes war schneller.' }), { status: 409 }),
      )
    }

    const answer = method === 'GET' ? answers.get(path) : {}

    return Promise.resolve(
      method === 'GET'
        ? new Response(JSON.stringify(answer ?? {}), { status: answer === undefined ? 404 : 200 })
        : held.then(() => new Response(null, { status: 204 })),
    )
  })
})

afterEach(() => {
  cleanup()
  onlineManager.setOnline(true)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('what a month tells the payroll', () => {
  it('is said in words, each kind once, and a difference with its sign', () => {
    const person = open.people[0]

    expect(payrollTexts(person?.lines ?? [])).toEqual([
      'Arbeitszeit 160:00 Std.',
      'Urlaub 1,5 Tage, 11:00 Std.',
      'Auslöse, steuerfrei 56,00\u00a0€',
    ])
    expect(payrollTexts(person?.corrections[0]?.lines ?? [], true)).toEqual([
      'Arbeitszeit −8:00 Std.',
      'Krankheit +1 Tag, +8:00 Std.',
    ])
  })

  it('names a holiday nobody agreed hours for, beside one with hours', () => {
    const holiday = {
      kind: 'public_holiday',
      on: '2026-10-03',
      basisPoints: null,
      taxFreeBasisPoints: null,
      minutes: 0,
      halfDays: 2,
      cents: 0,
      count: 1,
    } as const
    const paid = { ...holiday, on: '2026-10-31', minutes: 480 }

    expect(payrollTexts([paid])).toEqual(['Feiertag, frei 8:00 Std.'])
    expect(payrollTexts([holiday])).toEqual(['Feiertag, frei 1 Tag ohne Stunden'])
    expect(payrollTexts([holiday, paid])).toEqual(['Feiertag, frei 8:00 Std., 1 Tag ohne Stunden'])
    expect(payrollTexts([{ ...holiday, halfDays: -2, count: -1 }], true)).toEqual([
      'Feiertag, frei −1 Tag ohne Stunden',
    ])
  })

  it('names a difference also where it comes to nothing in sum', () => {
    const line = {
      kind: 'night',
      on: null,
      basisPoints: 2_500,
      taxFreeBasisPoints: 2_500,
      minutes: -60,
      halfDays: 0,
      cents: 0,
      count: -1,
    } as const

    expect(
      payrollTexts([line, { ...line, basisPoints: 5_000, minutes: 60, count: 1 }], true),
    ).toEqual([expect.stringMatching(/^Zuschlag .* zu einem anderen Satz$/)])
    // More than a thousand hours are hours too, the server holds them to the account.
    expect(typedMinutes('1000:00')).toBe(60_000)
    expect(typedMinutes('1000,5')).toBe(60_030)
    expect(typedMinutes('100000:00')).toBe(6_000_000)
    expect(typedMinutes('9'.repeat(400))).toBeNull()
    expect(typedMinutes(`${'9'.repeat(400)}:00`)).toBeNull()
    // Finite, but no longer exact: just above the largest safe number of minutes.
    expect(typedMinutes('150119987579016:59')).toBeNull()
    expect(typedMinutes('150119987579017')).toBeNull()
    // The same rate with another share free of tax is another line as well.
    expect(
      payrollTexts([line, { ...line, taxFreeBasisPoints: 0, minutes: 60, count: 1 }], true),
    ).toEqual([expect.stringMatching(/^Zuschlag .* zu einem anderen Satz$/)])
    expect(
      payrollTexts(
        [
          { ...line, kind: 'vacation', basisPoints: null, on: '2026-10-05', halfDays: -2 },
          {
            ...line,
            kind: 'vacation',
            basisPoints: null,
            on: '2026-10-06',
            halfDays: 2,
            minutes: 60,
          },
        ] as never,
        true,
      ),
    ).toEqual(['Urlaub an einem anderen Tag'])
  })

  it('goes out after a question, and then only', async () => {
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()

    expect(await screen.findByText(/^Nachtrag für Oktober 2026: Arbeitszeit/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Monat übergeben' }))
    await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
    expect(sent()).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Monat übergeben' }))
    // Read anew while the dialog is open: what goes out is what was confirmed.
    answers.set('/payroll/months/2026-11', { ...open, version: 'v-2' })
    await client.refetchQueries()
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Übergeben' }))
    await waitFor(() => {
      // With what the page showed, so that a month changed meanwhile is not handed over.
      expect(sent().map((call) => [call.method, call.path, call.body])).toEqual([
        ['POST', '/payroll/months/2026-11/export', { version: 'v-1' }],
      ])
    })
  })

  it('names who recorded time without a file, and goes out all the same', async () => {
    answers.set('/payroll/months/2026-11', {
      ...open,
      unfiled: [{ name: 'Moritz Kohm', minutes: 720 }],
    })
    shown(<PayrollPanel month="2026-11" />)
    expect((await screen.findByText(/keine Mitarbeiterakte/)).textContent).toContain(
      'Moritz Kohm (12:00 Std.). Wer Lohn bekommt, braucht eine unter Mitarbeiter, und die Tage liegen zwischen Eintritt und Austritt darin.',
    )

    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: 'Monat übergeben' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Übergeben' }))
    await waitFor(() => {
      expect(sent().map((call) => [call.method, call.path, call.body])).toEqual([
        ['POST', '/payroll/months/2026-11/export', { version: 'v-1' }],
      ])
    })
  })

  it('goes out also where no file has an access any more', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T10:00:00Z') })
    signedInAs(['time.read', 'absence.write'])
    answers.set('/wages/2026-11', { month: '2026-11', policySet: true, state: 'DE-BW', people: [] })
    shown(<WagesScreen />)
    await screen.findByText(/Noch keine Mitarbeiterakte/)

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Monat übergeben' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Übergeben' }))
    await waitFor(() => {
      expect(sent().map((call) => [call.method, call.path, call.body])).toEqual([
        ['POST', '/payroll/months/2026-11/export', { version: 'v-1' }],
      ])
    })
  })

  it('waits for what is missing, and says where it is entered', async () => {
    answers.set('/payroll/months/2026-11', { ...open, gaps: ['Ohne Lohnart: Urlaub.'] })
    shown(<PayrollPanel month="2026-11" />)
    expect(await screen.findByText(/Ohne Lohnart: Urlaub\./)).toBeTruthy()
    expect(
      screen.getByRole('link', { name: 'Einstellungen, Lohnabrechnung' }).getAttribute('href'),
    ).toBe('/einstellungen/lohnabrechnung')
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Monat übergeben' }).disabled,
    ).toBe(true)
  })

  it('promises a change with the next month only while it is still told', async () => {
    const promised = /als Nachtrag in den nächsten Monat/
    const over = /ändert, geht nicht mehr als Nachtrag hinaus.* der Kanzlei selbst sagen/
    const exported = { at: '2026-12-02T09:00:00Z', last: false, payable: false, files: [] }

    for (const [changesTold, there, not] of [
      [true, promised, over],
      [false, over, promised],
    ] as const) {
      answers.set('/payroll/months/2026-11', { ...open, changesTold, exported })
      shown(<PayrollPanel month="2026-11" />)
      expect(await screen.findByText(there)).toBeTruthy()
      expect(screen.queryByText(not)).toBeNull()
      cleanup()
      client.clear()

      answers.set('/payroll/months/2026-11', { ...open, changesTold })
      shown(<PayrollPanel month="2026-11" />)
      await userEvent.click(await screen.findByRole('button', { name: 'Monat übergeben' }))
      expect(within(screen.getByRole('dialog')).getByText(there)).toBeTruthy()
      expect(within(screen.getByRole('dialog')).queryByText(not)).toBeNull()
      cleanup()
      client.clear()
    }
  })

  it('once out has its files, pays nothing out where that is too late, and only the last is taken back', async () => {
    const exported = {
      at: '2026-12-02T09:00:00Z',
      last: false,
      completeUntil: '2027-12-31',
      payable: false,
      files: ['LODAS_17_2026-11.txt'],
    }

    answers.set('/payroll/months/2026-11', { ...open, exported })
    shown(<PayrollPanel month="2026-11" />)
    expect(
      (await screen.findByRole('link', { name: 'LODAS_17_2026-11.txt' })).getAttribute('href'),
    ).toBe('/payroll/months/2026-11/files/LODAS_17_2026-11.txt?at=2026-12-02T09%3A00%3A00Z')
    expect(screen.queryByLabelText(/Überstunden von/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Übergabe zurücknehmen' })).toBeNull()
    cleanup()
    answers.set('/payroll/months/2026-11', {
      ...open,
      exported: { ...exported, last: true, completeUntil: '2027-09-30' },
    })
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Übergabe zurücknehmen' }))
    expect(
      within(screen.getByRole('dialog')).getByText(/vollständig nur bis zum 30\.09\.2027\.$/),
    ).toBeTruthy()
    // Somebody took it back and handed it over anew, while the dialog stands open.
    answers.set('/payroll/months/2026-11', {
      ...open,
      exported: { ...exported, at: '2026-12-03T10:00:00Z', last: true },
    })
    await client.invalidateQueries()
    await waitFor(() => {
      expect(
        screen
          .getByRole('link', { name: 'LODAS_17_2026-11.txt', hidden: true })
          .getAttribute('href'),
      ).toContain('at=2026-12-03')
    })
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Zurücknehmen' }),
    )
    await waitFor(() => {
      // With the handover the page showed, so that one made anew meanwhile stays.
      expect(sent().map((call) => [call.method, call.path, call.body])).toEqual([
        ['DELETE', '/payroll/months/2026-11/export', { at: '2026-12-02T09:00:00Z' }],
      ])
    })
  })
})

describe('overtime', () => {
  it('is typed as hours and minutes or with a comma', () => {
    expect(['12:30', '12,5', ' 3 ', '0:45'].map(typedMinutes)).toEqual([750, 750, 180, 45])
    expect(['', '12:75', 'drei', '-2', '1,255'].map(typedMinutes)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ])
  })

  it('is paid out in minutes, and an emptied field leaves it on the account', async () => {
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')

    await user.type(field, 'viele')
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    expect((await screen.findByRole('alert')).textContent).toContain('12:30')
    expect(sent()).toEqual([])
    // Read anew after it is kept, the month shows what was paid out.
    answers.set('/payroll/months/2026-11', {
      ...open,
      people: open.people.map((each) => ({ ...each, payoutMinutes: 270, payoutVersion: 1 })),
    })
    await user.clear(field)
    await user.type(field, '4:30')
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    await waitFor(() => {
      expect(sent()).toHaveLength(1)
    })

    // It waits for the month read anew.
    await waitFor(() => {
      expect(field).toHaveProperty('disabled', false)
    })
    expect(field).toHaveProperty('value', '4:30')
    // Emptied and read anew, the month shows nothing paid out.
    answers.set('/payroll/months/2026-11', open)
    await user.clear(field)
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    await waitFor(() => {
      expect(sent().map((call) => [call.path, call.body])).toEqual([
        ['/payroll/months/2026-11/people/p-1/payout', { minutes: 270, seen: 0, exportedAt: null }],
        ['/payroll/months/2026-11/people/p-1/payout', { minutes: 0, seen: 1, exportedAt: null }],
      ])
    })
    await waitFor(() => {
      expect(field).toHaveProperty('disabled', false)
    })
    expect(field).toHaveProperty('value', '')
  })

  it('keeps the hours typed where the month does not load anew', async () => {
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')
    const answered = globalThis.fetch

    await user.type(field, '4:30')
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await act(() => client.invalidateQueries())

    const again = await screen.findByRole('button', { name: 'Noch einmal laden' })

    expect(field).toHaveProperty('value', '4:30')
    vi.stubGlobal('fetch', answered)
    await user.click(again)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Noch einmal laden' })).toBeNull()
    })
    expect(screen.getByLabelText('Überstunden von Jonas Monteur auszahlen')).toBe(field)
    expect(field).toHaveProperty('value', '4:30')
  })

  it('waits for the connection where it goes once the hours are kept', async () => {
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')
    const answered = globalThis.fetch

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const answer = await answered(path, init)

      if (init?.method === 'PUT') {
        onlineManager.setOnline(false)
      }

      return answer
    })
    await user.type(field, '4:30')
    answers.set('/payroll/months/2026-11', {
      ...open,
      people: open.people.map((each) => ({ ...each, payoutMinutes: 270 })),
    })
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    await waitFor(() => {
      expect(onlineManager.isOnline()).toBe(false)
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(field).toHaveProperty('disabled', true)
    act(() => {
      onlineManager.setOnline(true)
    })
    await waitFor(() => {
      expect(field).toHaveProperty('disabled', false)
    })
    expect(field).toHaveProperty('value', '4:30')
  })

  it.each([
    ['its own, where only the answer got lost', 270, '4:30', false],
    ['what somebody else set, and says so', 90, '1:30', true],
  ])('is read anew after a failure and shows %s', async (_, minutes, value, says) => {
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')
    const enter = async (text: string) => {
      await user.clear(field)
      await user.type(field, text)
      await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
      await waitFor(() => {
        expect(field).toHaveProperty('disabled', false)
      })
    }

    answers.set('/payroll/months/2026-11', {
      ...open,
      people: open.people.map((each) => ({ ...each, payoutMinutes: minutes, payoutVersion: 1 })),
    })
    lost = true
    await enter('4:30')
    expect(field).toHaveProperty('value', value)
    expect(screen.queryByRole('alert') !== null).toBe(says)
    lost = false
    await enter('5:00')
    expect(sent().map((call) => call.body)).toEqual([
      { minutes: 270, seen: 0, exportedAt: null },
      { minutes: 300, seen: 1, exportedAt: null },
    ])
  })

  it('says nothing of a failure where the month was read with it before', async () => {
    let lose = () => {}

    held = new Promise((_, reject) => {
      lose = () => {
        reject(new TypeError('Failed to fetch'))
      }
    })
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')

    await user.type(field, '4:30')
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    answers.set('/payroll/months/2026-11', {
      ...open,
      people: open.people.map((each) => ({ ...each, payoutMinutes: 270, balanceMinutes: 30 })),
    })
    await act(() => client.invalidateQueries())
    await screen.findByText(/^Auf dem Zeitkonto bleiben .*0:30/)
    lose()
    await waitFor(() => {
      expect(field).toHaveProperty('disabled', false)
    })
    expect(field).toHaveProperty('value', '4:30')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  describe('where it failed', () => {
    const november = (change: object | null, month: object = {}) => {
      answers.set('/payroll/months/2026-11', {
        ...open,
        ...month,
        people: change === null ? [] : open.people.map((each) => ({ ...each, ...change })),
      })
    }
    const enter = async (text: string) => {
      const user = userEvent.setup()
      const field = await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')

      await user.clear(field)
      await user.type(field, text)
      await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    }

    it('says it no more once it stood, also where somebody else takes it back later', async () => {
      shown(<PayrollPanel month="2026-11" />)
      await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')
      november({ payoutMinutes: 270 })
      lost = true
      await enter('4:30')
      await waitFor(() => {
        expect(screen.getByLabelText('Überstunden von Jonas Monteur auszahlen')).toHaveProperty(
          'disabled',
          false,
        )
      })
      expect(screen.queryByRole('alert')).toBeNull()
      november({ payoutMinutes: 0 })
      await act(() => client.invalidateQueries())
      await waitFor(() => {
        expect(screen.getByLabelText('Überstunden von Jonas Monteur auszahlen')).toHaveProperty(
          'value',
          '',
        )
      })
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it.each([
      ['nothing is left to pay out', { balanceMinutes: 0 }, {}],
      ['the month takes nothing more', {}, { blocked: 'Erst geht der Oktober hinaus.' }],
      ['the month does not name the person any more', null, {}],
    ])('says so also where %s', async (_, person, month) => {
      shown(<PayrollPanel month="2026-11" />)
      await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')
      november(person, month)
      lost = true
      await enter('4:30')
      await waitFor(() => {
        expect(screen.queryByLabelText('Überstunden von Jonas Monteur auszahlen')).toBeNull()
      })
      expect(screen.getByRole('alert').textContent).toContain('Verbindung')
    })

    it.each([
      ['stands as taken back', { payoutMinutes: 0 }, false],
      // The month names everybody something is paid out to.
      ['left nothing the month would name the person for', null, false],
      ['stands as it was', {}, true],
    ])('says nothing of one taken back once it %s', async (_, person, says) => {
      november({ payoutMinutes: 90 })
      shown(<PayrollPanel month="2026-11" />)
      await screen.findByDisplayValue('1:30')
      november(person === null ? null : { payoutMinutes: 90, ...person })
      lost = true
      await enter('0')
      await waitFor(() => {
        const field = screen.queryByLabelText('Überstunden von Jonas Monteur auszahlen')

        expect(field === null || !(field as HTMLInputElement).disabled).toBe(true)
      })
      expect(screen.queryByRole('alert') !== null).toBe(says)
    })

    it.each([
      ['nothing is left on the account', { balanceMinutes: 0 }, {}],
      ['the month takes nothing more', {}, { blocked: 'Erst geht der Oktober hinaus.' }],
      ['the month does not name the person any more', null, {}],
    ])('asks for hours no more where %s', async (_, person, month) => {
      shown(<PayrollPanel month="2026-11" />)
      await enter('viel')
      expect((await screen.findByRole('alert')).textContent).toContain('Bitte Stunden eintragen')
      november(person, month)
      await act(() => client.invalidateQueries())
      await waitFor(() => {
        expect(screen.queryByLabelText('Überstunden von Jonas Monteur auszahlen')).toBeNull()
      })
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('asks for hours only as long as what nobody could read stands there', async () => {
      shown(<PayrollPanel month="2026-11" />)
      await enter('viel')
      expect((await screen.findByRole('alert')).textContent).toContain('Bitte Stunden eintragen')
      november({ payoutMinutes: 90 })
      await act(() => client.invalidateQueries())
      expect(await screen.findByDisplayValue('1:30')).toBeTruthy()
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('says so also where nothing was changed', async () => {
      november({ payoutMinutes: 90 })
      shown(<PayrollPanel month="2026-11" />)
      await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')
      lost = true
      await enter('1:30')
      expect((await screen.findByRole('alert')).textContent).toContain('Verbindung')
    })
  })

  it('is still paid out, or put right, of a month that went out, as a change with the next', async () => {
    answers.set('/payroll/months/2026-11', {
      ...open,
      exported: { at: '2026-12-02T09:00:00Z', last: false, payable: true, files: [] },
      people: open.people.map((each) => ({ ...each, payoutMinutes: 90, payoutVersion: 3 })),
    })
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')

    await user.clear(field)
    await user.type(field, '1')
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    await waitFor(() => {
      expect(sent().map((call) => [call.path, call.body])).toEqual([
        [
          '/payroll/months/2026-11/people/p-1/payout',
          { minutes: 60, seen: 3, exportedAt: '2026-12-02T09:00:00Z' },
        ],
      ])
    })
  })

  it('can still be taken back of somebody who has no account of time any more', async () => {
    answers.set('/payroll/months/2026-11', {
      ...open,
      people: open.people.map((each) => ({
        ...each,
        balanceMinutes: null,
        payoutMinutes: 90,
        payoutVersion: 3,
      })),
    })
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()

    await user.clear(await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen'))
    expect(screen.getByText(/Für diesen Monat gibt es kein Zeitkonto mehr/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    await waitFor(() => {
      expect(sent().map((call) => call.body)).toEqual([{ minutes: 0, seen: 3, exportedAt: null }])
    })
  })

  it('names days off without agreed hours, which have none to add up', async () => {
    answers.set('/payroll/months/2026-11', {
      ...open,
      people: open.people.map((each) => ({
        ...each,
        lines: [
          line('vacation', { on: '2026-11-05', halfDays: 2 }),
          line('vacation', { on: '2026-11-06', halfDays: 2 }),
        ],
        corrections: [
          { month: '2026-10', lines: [line('vacation', { on: '2026-10-09', halfDays: 2 })] },
        ],
      })),
    })
    shown(<PayrollPanel month="2026-11" />)

    expect(await screen.findByText('Urlaub 2 Tage ohne Stunden')).toBeTruthy()
    expect(screen.getByText(/Nachtrag für Oktober 2026: Urlaub \+1 Tag ohne Stunden/)).toBeTruthy()
  })

  it('says how far the account is counted in a month that is not over', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-12T10:00:00Z') })

    try {
      answers.set('/payroll/months/2026-11', { ...open, blocked: 'Dieser Monat läuft noch.' })
      shown(<PayrollPanel month="2026-11" />)
      expect(await screen.findByText(/^Zeitkonto bis gestern \+4:30 Std\./)).toBeTruthy()
      expect(screen.queryByText(/zum Monatsende/)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('names no balance of an account there is none of, once the month went out', async () => {
    answers.set('/payroll/months/2026-11', {
      ...open,
      exported: { at: '2026-12-02T09:00:00Z', last: true, payable: false, files: [] },
      people: [
        ...open.people.map((each) => ({ ...each, balanceMinutes: null, payoutMinutes: 90 })),
        ...open.people.map((each) => ({ ...each, personId: 'p-2', name: 'Anna Weber' })),
      ],
    })
    shown(<PayrollPanel month="2026-11" />)

    const entry = (name: RegExp) => within(screen.getByText(name).closest('li') as HTMLElement)

    await screen.findByText(/Anna Weber/)
    expect(entry(/Anna Weber/).getByText(/^Zeitkonto zum Monatsende \+4:30 Std\./)).toBeTruthy()
    expect(entry(/Jonas Monteur/).queryByText(/Zeitkonto/)).toBeNull()
  })

  it('says where the account stands by now, where hours were taken off since', async () => {
    const at = (balanceNowMinutes: number) => ({
      ...open,
      people: open.people.map((each) => ({ ...each, balanceNowMinutes })),
    })

    answers.set('/payroll/months/2026-11', at(-90))
    const { unmount } = shown(<PayrollPanel month="2026-11" />)

    expect(
      await screen.findByText(
        /zum Monatsende \+4:30 Std\., bis gestern sind es nur noch −1:30 Std\./,
      ),
    ).toBeTruthy()
    unmount()

    // More than then takes nothing from what may be paid out.
    answers.set('/payroll/months/2026-11', at(600))
    shown(<PayrollPanel month="2026-11" />)
    expect(await screen.findByText(/^Auf dem Zeitkonto bleiben \+4:30 Std\./)).toBeTruthy()
    expect(screen.queryByText(/bis gestern/)).toBeNull()
  })

  it('names the payout it showed, so that one set meanwhile is not set over', async () => {
    answers.set('/payroll/months/2026-11', {
      ...open,
      people: open.people.map((each) => ({ ...each, payoutMinutes: 90, payoutVersion: 3 })),
    })
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')

    await user.clear(field)
    await user.type(field, '2')
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    await waitFor(() => {
      expect(sent().map((call) => call.body)).toEqual([{ minutes: 120, seen: 3, exportedAt: null }])
    })
  })

  it('shows one set meanwhile instead of what is typed, and goes by it from then on', async () => {
    const set = (payoutMinutes: number, payoutVersion: number) => {
      answers.set('/payroll/months/2026-11', {
        ...open,
        people: open.people.map((each) => ({ ...each, payoutMinutes, payoutVersion })),
      })
    }

    set(90, 1)
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')

    await user.clear(field)
    await user.type(field, '2')
    // Read anew, as on the way back to the window.
    set(45, 2)
    await act(() => client.invalidateQueries())
    await waitFor(() => {
      expect(field).toHaveProperty('value', '0:45')
    })
    await user.clear(field)
    await user.type(field, '3')
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    await waitFor(() => {
      expect(sent().map((call) => call.body)).toEqual([{ minutes: 180, seen: 2, exportedAt: null }])
    })
  })

  it('shows what stands also where it was set and set back meanwhile', async () => {
    const stands = (payoutVersion: number) => {
      answers.set('/payroll/months/2026-11', {
        ...open,
        people: open.people.map((each) => ({ ...each, payoutMinutes: 90, payoutVersion })),
      })
    }

    stands(3)
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')
    const enter = async (text: string) => {
      await user.clear(field)
      await user.type(field, text)
      await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    }

    // What nobody could read is gone with the field, and with it what was said of it.
    await enter('viel')
    expect((await screen.findByRole('alert')).textContent).toContain('Bitte Stunden eintragen')
    stands(5)
    await act(() => client.invalidateQueries())
    await waitFor(() => {
      expect(field).toHaveProperty('value', '1:30')
    })
    expect(screen.queryByRole('alert')).toBeNull()
    // Kept, and set back by somebody else before the month is read anew.
    stands(7)
    await enter('4')
    await waitFor(() => {
      expect(field).toHaveProperty('disabled', false)
    })
    expect(field).toHaveProperty('value', '1:30')
    expect(sent().map((call) => call.body)).toEqual([{ minutes: 240, seen: 5, exportedAt: null }])
  })

  it('drops what was typed into a month handed over meanwhile, which it was not meant for', async () => {
    const people = open.people.map((each) => ({ ...each, payoutMinutes: 90, payoutVersion: 3 }))

    answers.set('/payroll/months/2026-11', { ...open, people })
    shown(<PayrollPanel month="2026-11" />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText('Überstunden von Jonas Monteur auszahlen')

    await user.clear(field)
    await user.type(field, 'zwei')
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Bitte Stunden eintragen')
    // Handed over by somebody else, and read anew here: nothing else about the payout changed.
    answers.set('/payroll/months/2026-11', {
      ...open,
      exported: { at: '2026-12-02T09:00:00Z', last: false, payable: true, files: [] },
      people,
    })
    await act(() => client.invalidateQueries())
    await waitFor(() => {
      expect(field).toHaveProperty('value', '1:30')
    })
    // What was wrong with it is gone with it.
    expect(screen.queryByRole('alert')).toBeNull()
    // Taken back and handed over anew, it is another one again.
    await user.clear(field)
    await user.type(field, 'drei')
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    await screen.findByRole('alert')
    answers.set('/payroll/months/2026-11', {
      ...open,
      exported: { at: '2026-12-03T09:00:00Z', last: false, payable: true, files: [] },
      people,
    })
    await act(() => client.invalidateQueries())
    await waitFor(() => {
      expect(field).toHaveProperty('value', '1:30')
    })
    expect(screen.queryByRole('alert')).toBeNull()
    await user.clear(field)
    await user.type(field, '3')
    await user.click(screen.getByRole('button', { name: 'Übernehmen' }))
    await waitFor(() => {
      expect(sent().map((call) => call.body)).toEqual([
        { minutes: 180, seen: 3, exportedAt: '2026-12-03T09:00:00Z' },
      ])
    })
  })
})

describe('the numbers of the payroll program', () => {
  it('are sent as numbers, what is empty not at all, and a wrong one is said', async () => {
    shown(<PayrollSettingsScreen />)

    const user = userEvent.setup()
    const client = await screen.findByLabelText('Mandantennummer')
    const form = within(client.closest('form') as HTMLElement)

    await user.type(client, '17a')
    await user.click(form.getByRole('button', { name: 'Speichern' }))
    expect(form.getByRole('alert').textContent).toContain('Mandantennummer')
    expect(sent()).toEqual([])
    await user.clear(client)
    await user.type(client, '17')
    await user.type(form.getByLabelText('Urlaub'), '450')
    await user.clear(form.getByLabelText('Arbeitszeit'))

    const kept = {
      program: 'lodas',
      adviserNumber: 28_547,
      clientNumber: 17,
      wageTypes: { vacation: 450 },
    }

    // Written once more, which the next change goes by.
    answers.set('/payroll/settings', { ...setup, settings: kept, settingsVersion: 5 })
    await user.click(form.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(sent().map((call) => [call.path, call.body])).toEqual([
        ['/payroll/settings', { ...kept, seen: 4 }],
      ])
    })
    await form.findByRole('status')
    await user.type(form.getByLabelText('Urlaub'), '1')
    await user.click(form.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(sent()[1]?.body).toEqual({ ...kept, wageTypes: { vacation: 4_501 }, seen: 5 })
    })
  })

  it('of a person are sent with how they are paid', async () => {
    shown(<PayrollSettingsScreen />)

    const user = userEvent.setup()
    const row = within(await screen.findByRole('form', { name: 'Jonas Monteur' }))

    await user.type(row.getByLabelText('Personalnummer'), '1001')
    await user.click(row.getByRole('checkbox', { name: 'Gehalt statt Stundenlohn' }))
    // Set by itself, and taken off here: the person has no first place of work at the business.
    expect(
      row.getByRole<HTMLInputElement>('checkbox', {
        name: 'Erste Tätigkeitsstätte ist der Betrieb',
      }).checked,
    ).toBe(true)
    await user.click(row.getByRole('checkbox', { name: 'Erste Tätigkeitsstätte ist der Betrieb' }))

    const kept = { personnelNumber: 1_001, salaried: true, businessIsFirstWorkplace: false }

    // Written once more, which the next change goes by.
    answers.set('/payroll/settings', {
      ...setup,
      people: setup.people.map((each) =>
        each.personId === 'p-1' ? { ...each, ...kept, version: 3 } : each,
      ),
    })
    await user.click(row.getByRole('button', { name: 'Speichern' }))
    expect((await row.findByRole('status')).textContent).toBe('Gespeichert.')
    // Only what was changed, now and after: what somebody else set meanwhile stays.
    await user.click(row.getByRole('button', { name: 'Speichern' }))
    await user.click(row.getByRole('checkbox', { name: 'Gehalt statt Stundenlohn' }))
    await user.click(row.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(sent().map((call) => [call.path, call.body])).toEqual([
        ['/payroll/people/p-1', { ...kept, seen: 2 }],
        ['/payroll/people/p-1', { salaried: false, seen: 3 }],
      ])
    })
  })

  it('of a person are sent again where nobody knows whether they arrived', async () => {
    shown(<PayrollSettingsScreen />)

    const user = userEvent.setup()
    const row = within(await screen.findByRole('form', { name: 'Jonas Monteur' }))
    const salaried = row.getByRole('checkbox', { name: 'Gehalt statt Stundenlohn' })

    lost = true
    await user.click(salaried)
    await user.click(row.getByRole('button', { name: 'Speichern' }))
    expect((await row.findByRole('alert')).textContent).not.toBe('')
    lost = false
    // Back to what the page began with, which the server may not have any more.
    await user.click(salaried)
    // It was about what stood there before.
    expect(row.queryByRole('alert')).toBeNull()
    await user.click(row.getByRole('button', { name: 'Speichern' }))
    expect((await row.findByRole('status')).textContent).toBe('Gespeichert.')
    expect(sent().map((call) => call.body)).toEqual([
      { salaried: true, seen: 2 },
      { salaried: false, seen: 2 },
    ])
  })

  it('of a person stay emptied where the answer to it got lost', async () => {
    const person = { ...setup.people[0], personnelNumber: 7 }

    answers.set('/payroll/settings', { ...setup, people: [person] })
    shown(<PayrollSettingsScreen />)

    const user = userEvent.setup()
    const row = within(await screen.findByRole('form', { name: 'Jonas Monteur' }))
    const number = row.getByLabelText<HTMLInputElement>('Personalnummer')

    lost = true
    await user.clear(number)
    await user.click(row.getByRole('button', { name: 'Speichern' }))
    await row.findByRole('alert')
    lost = false
    // It never arrived, and somebody else changed the pay meanwhile.
    answers.set('/payroll/settings', {
      ...setup,
      people: [{ ...person, salaried: true, version: 3 }],
    })
    await act(() => client.invalidateQueries())
    await waitFor(() => {
      expect(
        row.getByRole<HTMLInputElement>('checkbox', { name: 'Gehalt statt Stundenlohn' }).checked,
      ).toBe(true)
    })
    expect(number.value).toBe('')
    answers.set('/payroll/settings', {
      ...setup,
      people: [{ ...person, personnelNumber: null, salaried: true, version: 4 }],
    })
    await user.click(row.getByRole('button', { name: 'Speichern' }))
    await row.findByRole('status')
    expect(sent().map((call) => call.body)).toEqual([
      { personnelNumber: null, seen: 2 },
      { personnelNumber: null, seen: 3 },
    ])
  })

  it('show what somebody else saved meanwhile, and keep what is typed here', async () => {
    shown(<PayrollSettingsScreen />)

    const user = userEvent.setup()
    const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label)
    const row = within(await screen.findByRole('form', { name: 'Jonas Monteur' }))
    const box = (name: string) => row.getByRole<HTMLInputElement>('checkbox', { name })
    const now = {
      program: 'lohn_und_gehalt',
      adviserNumber: 30_000,
      clientNumber: 17,
      wageTypes: { work: 1_440 },
    }

    await user.clear(field('Beraternummer'))
    await user.type(field('Beraternummer'), '4711')
    await user.type(field('Urlaub'), '450')
    await user.type(row.getByLabelText('Personalnummer'), '1001')
    answers.set('/payroll/settings', {
      settings: now,
      settingsVersion: 6,
      people: [
        {
          ...setup.people[0],
          version: 9,
          personnelNumber: 7,
          salaried: true,
          businessIsFirstWorkplace: false,
        },
      ],
    })
    await act(() => client.invalidateQueries())
    await waitFor(() => {
      expect(box('Gehalt statt Stundenlohn').checked).toBe(true)
    })
    expect(box('Erste Tätigkeitsstätte ist der Betrieb').checked).toBe(false)
    expect(
      ['Programm', 'Beraternummer', 'Mandantennummer', 'Arbeitszeit', 'Urlaub'].map(
        (label) => field(label).value,
      ),
    ).toEqual(['lohn_und_gehalt', '4711', '17', '1440', '450'])
    expect(row.getByLabelText<HTMLInputElement>('Personalnummer').value).toBe('1001')

    // Saved over what is there now, with the changes made here alone.
    await user.click(row.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(sent().map((call) => call.body)).toEqual([{ personnelNumber: 1_001, seen: 9 }])
    })
    await user.click(screen.getAllByRole('button', { name: 'Speichern' })[0] as HTMLElement)
    await waitFor(() => {
      expect(sent()[1]?.body).toEqual({
        ...now,
        adviserNumber: 4_711,
        wageTypes: { work: 1_440, vacation: 450 },
        seen: 6,
      })
    })
  })

  it('keep what is typed where they do not load anew', async () => {
    shown(<PayrollSettingsScreen />)

    const user = userEvent.setup()
    const adviser = await screen.findByLabelText<HTMLInputElement>('Beraternummer')
    const answered = globalThis.fetch

    await user.clear(adviser)
    await user.type(adviser, '4711')
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await act(() => client.invalidateQueries())
    expect(await screen.findByRole('button', { name: 'Noch einmal laden' })).toBeTruthy()
    expect(screen.getByLabelText('Beraternummer')).toBe(adviser)
    expect(adviser.value).toBe('4711')
    expect(screen.getByText(/Ändern lässt es sich erst wieder, wenn er da ist\./)).toBeTruthy()

    // Neither the numbers nor a person go out of what may be old by now.
    const held = () =>
      screen
        .getAllByRole('button', { name: 'Speichern' })
        .map((each) => each.closest('fieldset')?.disabled)

    expect(held()).toEqual([true, true])
    vi.stubGlobal('fetch', answered)
    await user.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(held()).toEqual([false, false])
    })
    expect(adviser.value).toBe('4711')
  })

  it.each([
    ['numbers of the business', 0, 'Beraternummer', '28547'],
    ['ones of a person', 1, 'Personalnummer', ''],
  ] as const)('stay locked with the %s until what stands is read', async (_, form, label, was) => {
    shown(<PayrollSettingsScreen />)

    const user = userEvent.setup()
    const field = await screen.findByLabelText<HTMLInputElement>(label)
    const answered = globalThis.fetch
    let read = () => undefined as void

    expect(field.value).toBe(was)
    await user.clear(field)
    await user.type(field, '4711')
    // It arrives, and the answer with it gets lost.
    lost = true
    answers.set('/payroll/settings', {
      settings: { ...setup.settings, ...(form === 0 && { adviserNumber: 4_711 }) },
      settingsVersion: form === 0 ? 5 : 4,
      people: setup.people.map((each) => ({
        ...each,
        ...(form === 1 && { personnelNumber: 4_711 }),
      })),
    })
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') {
        await new Promise<void>((resolve) => {
          read = resolve
        })
      }

      return answered(path, init)
    })
    await user.click(screen.getAllByRole('button', { name: 'Speichern' })[form] as HTMLElement)
    expect((await screen.findByRole('alert')).textContent).toContain('Verbindung')
    expect(field.disabled).toBe(true)
    read()
    await waitFor(() => {
      expect(field.disabled).toBe(false)
    })
    expect(field.value).toBe('4711')
  })

  it('take a number for the one it was saved as, also written with a zero in front', async () => {
    shown(<PayrollSettingsScreen />)

    const user = userEvent.setup()
    const row = within(await screen.findByRole('form', { name: 'Jonas Monteur' }))
    const number = row.getByLabelText<HTMLInputElement>('Personalnummer')
    const adviser = screen.getByLabelText<HTMLInputElement>('Beraternummer')
    const says = async (
      personnelNumber: number,
      adviserNumber: number,
      settingsVersion: number,
    ) => {
      answers.set('/payroll/settings', {
        settings: { program: 'lodas', adviserNumber, clientNumber: null, wageTypes: {} },
        settingsVersion,
        people: [{ ...setup.people[0], personnelNumber }],
      })
      await act(() => client.invalidateQueries())
    }

    await says(1_001, 4_711, 5)
    await waitFor(() => {
      expect(number.value).toBe('1001')
    })
    await user.clear(number)
    await user.type(number, '01001')
    await user.clear(adviser)
    await user.type(adviser, ' 04711')
    // Somebody else gives others, and these are no changes made here.
    await says(2_002, 30_000, 6)
    await waitFor(() => {
      expect(number.value).toBe('2002')
    })
    expect(adviser.value).toBe('30000')
  })

  it('go by what somebody else saved while the answer to ours was on its way', async () => {
    let answer = () => {}

    held = new Promise((resolve) => {
      answer = resolve
    })
    shown(<PayrollSettingsScreen />)

    const user = userEvent.setup()
    const row = within(await screen.findByRole('form', { name: 'Jonas Monteur' }))
    const save = async () => {
      await user.click(screen.getAllByRole('button', { name: 'Speichern' })[0] as HTMLElement)
    }
    const theirs = { ...(setup.settings as object), clientNumber: 17 }

    await user.type(screen.getByLabelText('Urlaub'), '450')
    await save()
    await user.click(row.getByRole('checkbox', { name: 'Gehalt statt Stundenlohn' }))
    await user.click(row.getByRole('button', { name: 'Speichern' }))
    answers.set('/payroll/settings', {
      ...setup,
      settings: theirs,
      settingsVersion: 5,
      people: setup.people.map((each) => ({ ...each, personnelNumber: 99 })),
    })
    await act(() => client.invalidateQueries())
    answer()
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Mandantennummer').value).toBe('17')
      expect(row.getByLabelText<HTMLInputElement>('Personalnummer').value).toBe('99')
      expect(row.getByLabelText<HTMLInputElement>('Personalnummer').disabled).toBe(false)
    })
    // Beside what somebody else has set, nothing is called saved.
    expect(screen.queryByRole('status')).toBeNull()
    await save()
    await waitFor(() => {
      expect(sent()[2]?.body).toMatchObject({ clientNumber: 17, seen: 5 })
    })
    // The number is theirs, and not one entered here.
    await user.click(row.getByRole('checkbox', { name: /^Erste Tätigkeitsstätte/ }))
    await user.click(row.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(Object.keys((sent()[3]?.body ?? {}) as object)).not.toContain('personnelNumber')
      expect(sent()).toHaveLength(4)
    })
  })

  it.each([
    ['after the answer', false],
    ['before the answer', true],
  ])(
    'show what stands where somebody else took back what is saved here, read %s',
    async (_, early) => {
      let answer = () => {}

      held = new Promise((resolve) => {
        answer = resolve
      })
      shown(<PayrollSettingsScreen />)

      const user = userEvent.setup()
      const adviser = await screen.findByLabelText<HTMLInputElement>('Beraternummer')
      const row = within(screen.getByRole('form', { name: 'Jonas Monteur' }))
      const number = row.getByLabelText<HTMLInputElement>('Personalnummer')

      await user.clear(adviser)
      await user.type(adviser, '4711')
      await user.click(screen.getAllByRole('button', { name: 'Speichern' })[0] as HTMLElement)
      await user.type(number, '1001')
      await user.click(row.getByRole('button', { name: 'Speichern' }))
      // Both read as before, and were written twice since. Somebody new shows that it was read.
      answers.set('/payroll/settings', {
        ...setup,
        settingsVersion: 6,
        people: setup.people.flatMap((each) => [
          { ...each, version: 3 },
          { ...each, personId: 'p-9', name: 'Mira Neu' },
        ]),
      })

      if (early) {
        await act(() => client.invalidateQueries())
        await screen.findByRole('form', { name: 'Mira Neu' })
      }

      answer()
      await waitFor(() => {
        expect(adviser.value).toBe('28547')
        expect(number.value).toBe('')
      })
      await user.type(screen.getByLabelText('Urlaub'), '450')
      await user.click(screen.getAllByRole('button', { name: 'Speichern' })[0] as HTMLElement)
      await waitFor(() => {
        expect(sent()[2]?.body).toMatchObject({ adviserNumber: 28_547, seen: 6 })
      })
    },
  )

  it.each([
    ['a refusal', 'outrun'],
    ['an answer that got lost', 'lost'],
  ])('are read anew after %s, so that the next try goes by what stands now', async (_, how) => {
    shown(<PayrollSettingsScreen />)

    const user = userEvent.setup()
    const now = { ...(setup.settings as object), clientNumber: 17 }
    const save = async () => {
      await user.click(screen.getAllByRole('button', { name: 'Speichern' })[0] as HTMLElement)
    }

    await user.type(await screen.findByLabelText('Urlaub'), '450')
    // Somebody else entered the number of the client before.
    answers.set('/payroll/settings', { ...setup, settings: now, settingsVersion: 5 })
    lost = how === 'lost'
    outrun = how === 'outrun'
    await save()
    await screen.findByRole('alert')
    lost = false
    outrun = false
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Mandantennummer').value).toBe('17')
    })
    await save()
    await waitFor(() => {
      expect(sent()[1]?.body).toEqual({
        ...now,
        wageTypes: { work: 440, vacation: 450 },
        seen: 5,
      })
    })
  })

  it('that a table does not show keep no table from being saved', async () => {
    const stands = (settingsVersion: number, now: object) => {
      answers.set('/payroll/settings', {
        ...setup,
        settingsVersion,
        settings: { ...(setup.settings as object), ...now },
      })
    }

    shown(<PayrollSettingsScreen />)

    const user = userEvent.setup()

    await user.clear(await screen.findByLabelText('Beraternummer'))
    await user.type(screen.getByLabelText('Beraternummer'), '12')
    await user.selectOptions(screen.getByLabelText('Programm'), 'csv')
    stands(5, { program: 'csv' })
    await user.click(screen.getAllByRole('button', { name: 'Speichern' })[0] as HTMLElement)
    expect((await screen.findByRole('status')).textContent).toBe('Gespeichert.')
    expect(sent().at(-1)?.body).toMatchObject({ program: 'csv', adviserNumber: 28_547 })
    // A number kept a moment ago is the one that stays, whatever was loaded before.
    await user.selectOptions(screen.getByLabelText('Programm'), 'lodas')
    await user.clear(screen.getByLabelText('Beraternummer'))
    await user.type(screen.getByLabelText('Beraternummer'), '4711')
    stands(6, { program: 'lodas', adviserNumber: 4_711 })
    await user.click(screen.getAllByRole('button', { name: 'Speichern' })[0] as HTMLElement)
    await waitFor(() => {
      expect(sent().at(-1)?.body).toMatchObject({ program: 'lodas', adviserNumber: 4_711 })
    })
    await screen.findByRole('status')
    await user.selectOptions(screen.getByLabelText('Programm'), 'csv')
    await user.click(screen.getAllByRole('button', { name: 'Speichern' })[0] as HTMLElement)
    await waitFor(() => {
      expect(sent().at(-1)?.body).toMatchObject({ program: 'csv', adviserNumber: 4_711 })
    })
  })

  it('are read and not changed without the right to the settings', async () => {
    signedInAs(['absence.write', 'settings.read'])
    shown(<PayrollSettingsScreen />)
    await screen.findByLabelText('Mandantennummer')

    for (const label of ['Programm', 'Beraternummer', 'Mandantennummer', 'Arbeitszeit', 'Urlaub']) {
      expect([label, screen.getByLabelText<HTMLInputElement>(label).disabled]).toEqual([
        label,
        true,
      ])
    }

    // The numbers of the people are the office's all the same.
    expect(screen.getAllByRole('button', { name: 'Speichern' })).toHaveLength(1)
  })
})
