import { type IsoDate, type RoleKey, shippedRules } from '@opengewerk/domain'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  cashAccountingStatementFrom,
  claimableTransitions,
  earliestFrom,
  limitOn,
  nextStart,
  proposedFrom,
  TaxScreen,
} from './taxes.js'
import { InRouter } from '../../app/in-router.js'
import { aTenantChoice } from '../../session/test-tenants.js'

/**
 * What a business states about its own taxation: the small business rule,
 * cash accounting and the transition of 2027. The owner makes each statement,
 * the office reads it, and the engine judges documents by it on their own
 * dates, so the day a statement begins is as much the point as the statement.
 */

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
}

let calls: Call[]
let answers: Map<string, { status: number; body: unknown }>
/** The settings the server holds, also while it does not answer for them. */
let held: readonly { key: string; validFrom: string; validUntil: string | null; value: number }[]
/** What an answer waits for, by its request, where a test lets it come late. */
let late: Map<string, Promise<void>>
/** Whether a setting that was sent is there for the next reading. */
let keeps: boolean

function serverSays(method: string, path: string, body: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body })

  if (path === '/settings/parameters' && method === 'GET' && status === 200) {
    held = body as typeof held
  }
}

/** The queries of the screen mounted last, to know when all of them are answered. */
let queries: QueryClient

function inQueries(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  queries = client

  // In a router, for the links at the side of every settings screen (#219).
  return (
    <QueryClientProvider client={client}>
      <InRouter>{node}</InRouter>
    </QueryClientProvider>
  )
}

function signedInAs(...roles: RoleKey[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'chefin@nord.example.de', name: 'Christa Chefin' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(roles)])
}

/** One section of the screen, by the heading it carries. */
function region(name: string): HTMLElement {
  return screen.getByRole('region', { name })
}

/**
 * The returns of a year as the server lists them by the settings of the test,
 * with none handed in: a quarter as a whole where it is returned at its end,
 * and the last one with the extension as the one that sets the prepayment off.
 * A quarter handed in stays one, also where months were chosen for it later.
 */
function returnsListed(year: number, handedIn: readonly number[] = []) {
  const on = (key: string, day: string) =>
    held.find(
      (each) =>
        each.key === key && each.validFrom <= day && (each.validUntil ?? '9999-12-31') >= day,
    )?.value
  const dayOf = (month: number, day: number) =>
    new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10)
  const listed: { months: number; from: string; until: string; filed?: boolean }[] = []

  for (const first of [1, 4, 7, 10]) {
    if (handedIn.includes(first) || on('vat_return.months', dayOf(first + 3, 0)) === 3) {
      listed.push({
        months: 3,
        from: dayOf(first, 1),
        until: dayOf(first + 3, 0),
        filed: handedIn.includes(first),
      })
      continue
    }

    for (const month of [first, first + 1, first + 2]) {
      if ((on('vat_return.months', dayOf(month + 1, 0)) ?? 0) !== 0) {
        listed.push({ months: 1, from: dayOf(month, 1), until: dayOf(month + 1, 0) })
      }
    }
  }

  const extended = listed.filter(({ until }) => on('vat_return.extension', until) === 1)

  return {
    year,
    chart: 'skr03',
    prepays: extended.some(
      ({ months, until }) => months === 1 && on('vat_return.months', until) === 1,
    ),
    periods: listed.map(({ from, until, filed = false }) => ({
      key: from,
      label: from,
      from,
      until,
      dueOn: until,
      state: filed ? 'filed' : 'open',
      filedOn: filed ? until : null,
      payableCents: null,
      setOff: false,
      setsOff: until === extended.at(-1)?.until,
    })),
  }
}

/** Once the returns of a year are on the screen: what is not there then does not come any more. */
async function returnsRead(year: number) {
  await waitFor(() => {
    expect(calls.some(({ path }) => path === `/vat-returns?year=${String(year)}`)).toBe(true)
    expect(queries.isFetching()).toBe(0)
  })
}

/** A day to stand on, so that the screen does not change with the calendar. */
function itIs(day: string) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T10:00:00Z`) })
}

const claimed = {
  id: 'p-1',
  key: 'e_invoice.transition_claimed',
  validFrom: '2027-01-01',
  validUntil: null,
  value: 1,
  note: 'Umsatz laut Steuerberater',
}

interface Sent {
  readonly key: string
  readonly from: string
  readonly value: number
  readonly note: string | null
}

/** The settings as they stand after a save, for the server of the test to go on from. */
function withSettings(stands: unknown, body: unknown): readonly unknown[] {
  const sent = body as { readonly settings?: readonly Sent[] } | Sent
  const settings = 'settings' in sent && sent.settings ? sent.settings : [sent as Sent]

  return [
    ...(Array.isArray(stands) ? (stands as readonly unknown[]) : []),
    ...settings.map(({ key, from, value, note }) => ({
      id: `${key}-${from}`,
      key,
      validFrom: from,
      validUntil: null,
      value,
      note,
    })),
  ]
}

beforeEach(() => {
  calls = []
  answers = new Map()
  itIs('2026-09-22')

  late = new Map()
  keeps = false
  serverSays('GET', '/settings/parameters', [])

  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    })

    const year = /^\/vat-returns\?year=(\d+)$/.exec(path)?.[1]
    const answer = answers.get(`${method} ${path}`) ?? {
      status: 200,
      body: year === undefined ? {} : returnsListed(Number(year)),
    }

    await late.get(`${method} ${path}`)

    // Kept, a setting is there for the next reading.
    if (keeps && method === 'POST' && path === '/settings/parameters') {
      serverSays(
        'GET',
        '/settings/parameters',
        withSettings(answers.get('GET /settings/parameters')?.body, JSON.parse(String(init?.body))),
      )
    }

    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'Content-Type': 'application/json' },
    })
  })
})

afterEach(() => {
  onlineManager.setOnline(true)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the transitions a business states for itself', () => {
  it('come out of the rule package, and there is one: 2027, up to 800.000 euros', () => {
    expect(claimableTransitions(shippedRules)).toEqual([
      {
        from: '2027-01-01',
        until: '2027-12-31',
        limitCents: 80_000_000,
        source: expect.stringContaining('§ 27 Abs. 38 Satz 1 Nr. 2 UStG') as string,
      },
    ])
  })
})

describe('the day a new period of the statement begins', () => {
  const transition = { from: '2027-01-01' as IsoDate }

  it('is the first day of the transition for the first statement, made before it', () => {
    expect(nextStart([], transition, '2026-09-22' as IsoDate)).toBe('2027-01-01')
  })

  it('is still the first day for the first statement made during the transition', () => {
    // The turnover of the year before is a fact for the whole year. January
    // work that is still a draft in March is judged by it as well.
    expect(nextStart([], transition, '2027-03-10' as IsoDate)).toBe('2027-01-01')
  })

  it('is today for a later statement', () => {
    const periods = [{ validFrom: '2027-01-01' as IsoDate }]

    expect(nextStart(periods, transition, '2027-03-10' as IsoDate)).toBe('2027-03-10')
  })

  it('is never on or before the start of the last period', () => {
    expect(
      nextStart([{ validFrom: '2027-01-01' as IsoDate }], transition, '2026-11-30' as IsoDate),
    ).toBe('2027-01-02')
    expect(
      nextStart([{ validFrom: '2027-03-10' as IsoDate }], transition, '2027-03-10' as IsoDate),
    ).toBe('2027-03-11')
  })
})

describe('the tax screen for the owner', () => {
  it('states the transition from its first day, with what the statement rests on', async () => {
    keeps = true
    signedInAs('owner')
    serverSays('POST', '/settings/parameters', { ...claimed, note: 'Umsatz 2026: 412.000 Euro' })
    render(inQueries(<TaxScreen />))

    expect(await screen.findByText(/Nicht erklärt: für Leistungen aus 2027/)).toBeTruthy()
    expect(
      await screen.findByText('Die Erklärung gilt für Leistungen ab dem 01.01.2027.'),
    ).toBeTruthy()

    const person = userEvent.setup()
    await person.type(
      await screen.findByLabelText('Grundlage der Erklärung'),
      'Umsatz 2026: 412.000 Euro',
    )
    await person.click(await screen.findByRole('button', { name: 'Übergang erklären' }))

    expect(await screen.findByText('Gespeichert.')).toBeTruthy()
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      key: 'e_invoice.transition_claimed',
      from: '2027-01-01',
      value: 1,
      note: 'Umsatz 2026: 412.000 Euro',
      over: null,
    })
  })

  it('takes a statement back no earlier than the day after its period began', async () => {
    keeps = true
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [claimed])
    serverSays('POST', '/settings/parameters', { ...claimed, id: 'p-2', validFrom: '2027-01-02' })
    render(inQueries(<TaxScreen />))

    expect(
      await screen.findByText(
        'Erklärt ab dem 01.01.2027: der Gesamtumsatz 2026 lag nicht über 800.000 Euro.',
      ),
    ).toBeTruthy()
    expect(
      screen.getByText('Ab 01.01.2027: erklärt. Grundlage: Umsatz laut Steuerberater'),
    ).toBeTruthy()
    expect(
      await screen.findByText('Für Leistungen ab dem 02.01.2027 gilt dann wieder die Pflicht.'),
    ).toBeTruthy()

    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Erklärung zurücknehmen' }))

    expect(await screen.findByText('Gespeichert.')).toBeTruthy()
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      key: 'e_invoice.transition_claimed',
      from: '2027-01-02',
      value: 0,
      note: null,
      over: 'p-1',
    })
  })

  it('says a statement taken back before the year began is taken back', async () => {
    // Taken back in November 2026, the new period can only begin on the second
    // of January, so the first day stays stated. What the business states from
    // now on is the latest period, and the screen has to say that one.
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      { ...claimed, validUntil: '2027-01-01' },
      {
        id: 'p-2',
        key: 'e_invoice.transition_claimed',
        validFrom: '2027-01-02',
        validUntil: null,
        value: 0,
        note: null,
      },
    ])
    render(inQueries(<TaxScreen />))

    expect(
      await screen.findByText(
        'Zurückgenommen ab dem 02.01.2027: für Leistungen ab diesem Tag gilt die Pflicht zur ' +
          'E-Rechnung.',
      ),
    ).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Übergang erklären' })).toBeTruthy()
    expect(screen.getByText('Die Erklärung gilt für Leistungen ab dem 03.01.2027.')).toBeTruthy()
  })

  it('names the transition and its paragraph out of the rule package', async () => {
    signedInAs('owner')
    render(inQueries(<TaxScreen />))

    expect(
      await screen.findByRole('heading', { name: 'E-Rechnung für Leistungen aus 2027' }),
    ).toBeTruthy()
    expect(screen.getByText(/bis zum 31\.12\.2027 übermittelt werden/)).toBeTruthy()
    expect(screen.getByText(/2026 nicht über 800\.000 Euro gelegen haben/)).toBeTruthy()
    expect(screen.getByText(/§ 27 Abs\. 38 Satz 1 Nr\. 2 UStG/)).toBeTruthy()
  })

  it('keeps the history of each setting in its own section', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      {
        id: 'p-9',
        key: 'small_business.claimed',
        validFrom: '2025-01-01',
        validUntil: null,
        value: 1,
        note: null,
      },
    ])
    render(inQueries(<TaxScreen />))

    expect(await screen.findByText(/Nicht erklärt: für Leistungen aus 2027/)).toBeTruthy()
    expect(within(region('E-Rechnung für Leistungen aus 2027')).queryByText('Verlauf')).toBeNull()
    expect(
      within(region('Kleinunternehmerregelung')).getByText(
        'Ab 01.01.2025: Kleinunternehmerregelung',
      ),
    ).toBeTruthy()
  })

  it('shows the reason the server gives when it refuses', async () => {
    signedInAs('owner')
    serverSays(
      'POST',
      '/settings/parameters',
      {
        message:
          'Für e_invoice.transition_claimed gilt bereits ein Wert ab 2027-01-01. Ein neuer Wert ' +
          'kann nur später beginnen.',
      },
      400,
    )
    render(inQueries(<TaxScreen />))

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Übergang erklären' }))

    expect((await screen.findByRole('alert')).textContent).toContain('nur später beginnen')
  })
})

describe('the tax screen for the office', () => {
  it('shows the statement and nothing that would change it', async () => {
    signedInAs('office')
    serverSays('GET', '/settings/parameters', [claimed])
    render(inQueries(<TaxScreen />))

    expect(
      await screen.findByText(
        'Erklärt ab dem 01.01.2027: der Gesamtumsatz 2026 lag nicht über 800.000 Euro.',
      ),
    ).toBeTruthy()
    expect(await screen.findByText('Erklären kann das nur der Inhaber.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('the tax screen after the transition', () => {
  it('says how it ended and offers nothing more', async () => {
    itIs('2028-02-01')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [claimed])
    render(inQueries(<TaxScreen />))

    expect(
      await screen.findByText('Der Übergang endete am 31.12.2027. Zuletzt war er erklärt.'),
    ).toBeTruthy()
    // Only once the roles are known is the missing button worth anything.
    await waitFor(() => {
      expect(screen.queryByText('Erklären kann das nur der Inhaber.')).toBeNull()
    })
    expect(within(region('E-Rechnung für Leistungen aus 2027')).queryByRole('button')).toBeNull()
  })
})

describe('the day a statement the business dates itself begins', () => {
  it('is the day wanted, when nothing was stated before', () => {
    expect(proposedFrom([], '2026-01-01' as IsoDate)).toBe('2026-01-01')
    expect(earliestFrom([])).toBeNull()
  })

  it('is never on or before the start of the newest period', () => {
    const periods = [{ validFrom: '2026-09-22' as IsoDate }]

    expect(earliestFrom(periods)).toBe('2026-09-23')
    expect(proposedFrom(periods, '2026-01-01' as IsoDate)).toBe('2026-09-23')
    expect(proposedFrom(periods, '2027-01-01' as IsoDate)).toBe('2027-01-01')
  })
})

describe('the figures the screen names', () => {
  it('come out of the rule packages: the limits, and 2028 for the statement on the invoice', () => {
    const on = '2026-09-22' as IsoDate

    expect(limitOn(shippedRules, 'small_business.previous_year_limit', on)).toMatchObject({
      cents: 2_500_000,
    })
    expect(limitOn(shippedRules, 'small_business.current_year_limit', on)).toMatchObject({
      cents: 10_000_000,
    })
    expect(limitOn(shippedRules, 'cash_accounting.previous_year_limit', on)).toEqual({
      cents: 80_000_000,
      source: expect.stringContaining('§ 20 Satz 1 Nr. 1 UStG') as string,
    })
    expect(cashAccountingStatementFrom(shippedRules)).toBe('2028-01-01')
  })
})

describe('the small business rule', () => {
  it('is stated from the first day of the year, with what it rests on', async () => {
    keeps = true
    signedInAs('owner')
    serverSays('POST', '/settings/parameters', {
      id: 'p-3',
      key: 'small_business.claimed',
      validFrom: '2026-01-01',
      validUntil: null,
      value: 1,
      note: 'Umsatz 2025: 19.400 Euro',
    })
    render(inQueries(<TaxScreen />))

    const section = await screen.findByRole('region', { name: 'Kleinunternehmerregelung' })

    expect(
      within(section).getByText(
        'Nicht erklärt: neue Belege werden mit Umsatzsteuer vorgeschlagen.',
      ),
    ).toBeTruthy()
    expect(within(section).getByText(/nicht über 25\.000 Euro lag/)).toBeTruthy()
    expect(within(section).getByText(/100\.000 Euro nicht überschreitet/)).toBeTruthy()

    const start = await within(section).findByLabelText('Kleinunternehmerregelung ab')

    expect((start as HTMLInputElement).value).toBe('2026-01-01')

    const person = userEvent.setup()
    await person.type(
      within(section).getByLabelText('Grundlage zur Kleinunternehmerregelung'),
      'Umsatz 2025: 19.400 Euro',
    )
    await person.click(
      within(section).getByRole('button', { name: 'Kleinunternehmerregelung erklären' }),
    )

    expect(await within(section).findByText('Gespeichert.')).toBeTruthy()
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      key: 'small_business.claimed',
      from: '2026-01-01',
      value: 1,
      note: 'Umsatz 2025: 19.400 Euro',
      over: null,
    })
  })

  it('ends today unless another day is picked, and says what binds a waiver', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      {
        id: 'p-3',
        key: 'small_business.claimed',
        validFrom: '2026-01-01',
        validUntil: null,
        value: 1,
        note: null,
      },
    ])
    serverSays('POST', '/settings/parameters', {})
    render(inQueries(<TaxScreen />))

    const section = await screen.findByRole('region', { name: 'Kleinunternehmerregelung' })

    expect(
      await within(section).findByText(
        'Erklärt ab dem 01.01.2026: neue Belege werden ohne Umsatzsteuer vorgeschlagen.',
      ),
    ).toBeTruthy()

    const end = await within(section).findByLabelText('Regelbesteuerung ab')

    expect((end as HTMLInputElement).value).toBe('2026-09-22')
    expect(
      within(section).getByText(/bindet mindestens fünf Jahre \(§ 19 Abs\. 3 UStG\)/),
    ).toBeTruthy()
    expect(within(section).queryByLabelText('Grundlage zur Kleinunternehmerregelung')).toBeNull()

    fireEvent.change(end, { target: { value: '2027-01-01' } })
    await userEvent
      .setup()
      .click(within(section).getByRole('button', { name: 'Kleinunternehmerregelung beenden' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
        key: 'small_business.claimed',
        from: '2027-01-01',
        value: 0,
        note: null,
        over: 'p-3',
      })
    })
  })

  it('holds back a day the server would refuse, and says from when it may begin', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      {
        id: 'p-3',
        key: 'small_business.claimed',
        validFrom: '2026-01-01',
        validUntil: null,
        value: 1,
        note: null,
      },
    ])
    render(inQueries(<TaxScreen />))

    const section = await screen.findByRole('region', { name: 'Kleinunternehmerregelung' })

    fireEvent.change(await within(section).findByLabelText('Regelbesteuerung ab'), {
      target: { value: '2026-01-01' },
    })

    expect(
      within(section).getByText(
        'Frühestens ab dem 02.01.2026, davor gilt, was zuletzt erklärt wurde.',
      ),
    ).toBeTruthy()

    const button = within(section).getByRole('button', {
      name: 'Kleinunternehmerregelung beenden',
    })

    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })
})

describe('cash accounting', () => {
  it('names the limit, the paragraph and the statement invoices carry from 2028', async () => {
    signedInAs('owner')
    render(inQueries(<TaxScreen />))

    const section = await screen.findByRole('region', { name: 'Ist-Versteuerung' })

    expect(
      within(section).getByText(
        'Nicht erklärt: der Betrieb versteuert nach vereinbarten Entgelten (Soll-Versteuerung).',
      ),
    ).toBeTruthy()
    expect(within(section).getByText(/nicht über 800\.000 Euro lag/)).toBeTruthy()
    expect(within(section).getByText(/§ 20 Satz 1 Nr\. 1 UStG/)).toBeTruthy()
    expect(
      within(section).getByText(
        /ab dem 01\.01\.2028 die Angabe „Versteuerung nach vereinnahmten Entgelten“/,
      ),
    ).toBeTruthy()
    // An invoice under section 13b too, which states no tax (#1018).
    expect(within(section).getByText(/jede Rechnung außer einer nach § 19 UStG/)).toBeTruthy()
  })

  it('is stated from the day the tax office names', async () => {
    signedInAs('owner')
    serverSays('POST', '/settings/parameters', {})
    render(inQueries(<TaxScreen />))

    const section = await screen.findByRole('region', { name: 'Ist-Versteuerung' })

    fireEvent.change(await within(section).findByLabelText('Ist-Versteuerung ab'), {
      target: { value: '2026-07-01' },
    })
    await userEvent
      .setup()
      .click(within(section).getByRole('button', { name: 'Ist-Versteuerung erklären' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
        key: 'cash_accounting.permitted',
        from: '2026-07-01',
        value: 1,
        note: null,
        over: null,
      })
    })
  })

  it('shows a statement to the office, and nothing to change it with', async () => {
    signedInAs('office')
    serverSays('GET', '/settings/parameters', [
      {
        id: 'p-4',
        key: 'cash_accounting.permitted',
        validFrom: '2026-01-01',
        validUntil: null,
        value: 1,
        note: 'Bescheid vom 12.01.2026',
      },
    ])
    render(inQueries(<TaxScreen />))

    const section = await screen.findByRole('region', { name: 'Ist-Versteuerung' })

    expect(
      await within(section).findByText(
        'Erklärt ab dem 01.01.2026: das Finanzamt hat die Ist-Versteuerung gestattet.',
      ),
    ).toBeTruthy()
    expect(
      within(section).getByText(
        'Ab 01.01.2026: Ist-Versteuerung. Grundlage: Bescheid vom 12.01.2026',
      ),
    ).toBeTruthy()
    expect(await screen.findByText('Erklären kann das nur der Inhaber.')).toBeTruthy()
    expect(within(section).queryByRole('button')).toBeNull()
  })
})

/** Typed while a statement is on its way, it would be gone with what was sent (#1365). */
describe('a statement on its way to the server', () => {
  it.each([
    [
      'the small business rule',
      'Kleinunternehmerregelung erklären',
      ['Kleinunternehmerregelung ab', 'Grundlage zur Kleinunternehmerregelung'],
    ],
    ['tax on what is paid', 'Ist-Versteuerung erklären', ['Ist-Versteuerung ab']],
    ['the transition', 'Übergang erklären', ['Grundlage der Erklärung']],
  ] as const)('takes nothing more: %s', async (_, button, labels) => {
    let answer = () => {}

    signedInAs('owner')
    serverSays('POST', '/settings/parameters', {})
    late.set(
      'POST /settings/parameters',
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    render(inQueries(<TaxScreen />))

    const person = userEvent.setup()
    const held = () =>
      labels.map((label) => {
        const field = screen.getByLabelText<HTMLInputElement>(label)

        return field.disabled || field.readOnly
      })

    await person.click(await screen.findByRole('button', { name: button }))
    await waitFor(() => {
      expect(calls.some(({ method }) => method === 'POST')).toBe(true)
    })
    expect(held()).toEqual(labels.map(() => true))
    answer()
    await waitFor(() => {
      expect(held()).toEqual(labels.map(() => false))
    })
  })

  it('counts from the day it is stated on, not from the one the page was opened on', async () => {
    itIs('2027-03-10')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [claimed])
    serverSays('POST', '/settings/parameters', {})
    render(inQueries(<TaxScreen />))

    const button = await screen.findByRole('button', { name: 'Erklärung zurücknehmen' })

    // Right after midnight, before the page has noticed by itself.
    itIs('2027-03-11')
    await userEvent.setup().click(button)
    await waitFor(() => {
      expect(calls.find(({ method }) => method === 'POST')?.body).toMatchObject({
        from: '2027-03-11',
        value: 0,
      })
    })
  })

  it('names the day it would count from, also once that is the next one', async () => {
    const clocks: (() => void)[] = []
    const { setInterval: started } = globalThis

    vi.spyOn(globalThis, 'setInterval').mockImplementation(((tick: () => void, every?: number) => {
      if (every === 30_000) {
        clocks.push(tick)
      }

      return started(tick, every)
    }) as typeof setInterval)
    itIs('2027-03-10')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [claimed])
    render(inQueries(<TaxScreen />))

    await screen.findByRole('button', { name: 'Erklärung zurücknehmen' })
    expect(screen.getByText(/ab dem 10\.03\.2027 gilt dann wieder die Pflicht/)).toBeTruthy()
    itIs('2027-03-11')
    act(() => {
      clocks.forEach((tick) => {
        tick()
      })
    })
    expect(screen.getByText(/ab dem 11\.03\.2027 gilt dann wieder die Pflicht/)).toBeTruthy()
  })
})

/** Stated by somebody else after the page was read (#1370). */
describe('a statement over one the page has not shown', () => {
  const refusal = 'Es ist inzwischen ein Wert gespeichert.'

  it.each([
    ['the transition', 'e_invoice.transition_claimed', 'Übergang erklären'],
    ['the small business rule', 'small_business.claimed', 'Kleinunternehmerregelung erklären'],
  ] as const)('is refused, and the page shows that one: %s', async (_, key, button) => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [])
    serverSays('POST', '/settings/parameters', { message: refusal }, 409)
    render(inQueries(<TaxScreen />))

    const person = userEvent.setup()
    const save = await screen.findByRole('button', { name: button })

    serverSays('GET', '/settings/parameters', [
      { ...claimed, id: 'theirs', key, note: 'Bescheid der Kollegin' },
    ])
    await person.click(save)
    expect(await screen.findByText(refusal)).toBeTruthy()
    expect(await screen.findByText(/Bescheid der Kollegin/)).toBeTruthy()
    // What the button does now is taking it back, and nobody has clicked that.
    expect(screen.queryByRole('button', { name: button })).toBeNull()
    expect(calls.filter(({ method }) => method !== 'GET')).toMatchObject([
      { body: { key, value: 1, over: null } },
    ])
  })
})

describe('the VAT return in advance', () => {
  const name = 'Umsatzsteuer-Voranmeldung'
  /** What was sent to be set, whether alone or together with something else. */
  const set = () =>
    calls
      .filter((call) => call.method === 'POST')
      .flatMap(({ path, body }) =>
        path === '/settings/parameters/together'
          ? (body as { readonly settings: readonly unknown[] }).settings
          : [body],
      )
  const period = (key: string, value: number, validFrom = '2026-01-01') => ({
    id: `${key}-${validFrom}`,
    key,
    validFrom,
    validUntil: null,
    value,
    note: null,
  })

  it('is set to a month or a quarter from the beginning of the year', async () => {
    signedInAs('owner')
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    expect(section.getByText(/Noch nicht eingetragen/)).toBeTruthy()
    // The extension hangs on a rhythm, and there is none yet.
    expect(section.queryByLabelText('Dauerfristverlängerung')).toBeNull()
    await person.selectOptions(section.getByLabelText('Voranmeldung'), '3')
    await person.click(section.getByRole('button', { name: 'Zeitraum speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        { key: 'vat_return.months', from: '2026-01-01', value: 3, note: null, over: null },
      ])
    })
  })

  it.each([
    ['nothing of it where it was kept', 3, true],
    ['so where it was not', null, false],
    ['so where somebody else has entered another', 1, false],
  ])('says after a lost answer %s (#1365)', async (_, stands, kept) => {
    signedInAs('owner')
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()
    const chosen = () => section.getByLabelText<HTMLSelectElement>('Voranmeldung')
    const from = section.getByLabelText<HTMLInputElement>('Gilt ab').value

    await person.selectOptions(chosen(), '3')
    // Chosen here, and not only proposed.
    for (const day of ['2027-01-01', from]) {
      fireEvent.change(section.getByLabelText('Gilt ab'), { target: { value: day } })
    }
    serverSays('POST', '/settings/parameters', { message: 'Gerade nicht.' }, 503)
    serverSays(
      'GET',
      '/settings/parameters',
      stands === null ? [] : [period('vat_return.months', stands, from)],
    )
    await person.click(section.getByRole('button', { name: 'Zeitraum speichern' }))
    await waitFor(() => {
      expect(set()).toHaveLength(1)
      expect(chosen().disabled).toBe(false)
    })
    expect(chosen().value).toBe('3')
    expect(section.queryByRole('alert') === null).toBe(kept)
    // Kept, the form begins with what stands: that day is taken.
    expect(section.getByLabelText<HTMLInputElement>('Gilt ab').value > from).toBe(kept)
  })

  it('enters the rhythm once, held until the settings are read anew (#1365)', async () => {
    signedInAs('owner')
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()
    const save = () =>
      section.getByRole<HTMLButtonElement>('button', { name: 'Zeitraum speichern' })
    // Held, a button goes on being reachable and says so.
    const isHeld = () => save().getAttribute('aria-disabled') === 'true'
    let answer = () => {}

    await person.selectOptions(section.getByLabelText('Voranmeldung'), '3')
    late.set(
      'GET /settings/parameters',
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    await person.click(save())
    await waitFor(() => {
      expect(set()).toHaveLength(1)
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(isHeld()).toBe(true)
    expect(section.getByLabelText<HTMLSelectElement>('Voranmeldung').disabled).toBe(true)
    await person.click(save())
    expect(set()).toHaveLength(1)
    answer()
    await waitFor(() => {
      expect(isHeld()).toBe(false)
    })
  })

  it('shows none of the returns any more once the server refuses them (#1365)', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      period('vat_return.extension', 1),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const amount = () => section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/)

    await returnsRead(2026)
    await userEvent.type(amount(), '950')
    expect(section.queryByText(/ließen sich nicht laden/)).toBeNull()
    serverSays('GET', '/vat-returns?year=2026', { message: 'Das darfst du nicht.' }, 403)
    await act(() => queries.invalidateQueries())
    // Known no more, the amount waits as where they never came.
    expect(
      await section.findByText(/Die Voranmeldungen für 2026 ließen sich nicht laden/),
    ).toBeTruthy()
    expect(
      section.getByRole<HTMLButtonElement>('button', { name: 'Dauerfristverlängerung speichern' })
        .disabled,
    ).toBe(true)
  })

  it('takes the extension with the special prepayment, where every month is returned', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [period('vat_return.months', 1)])
    serverSays('GET', '/vat-returns/special-prepayment?year=2026', {
      year: 2026,
      proposed: { fromCents: 1_255_000, cents: 114_000 },
    })
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await person.selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'yes')
    expect(await section.findByText(/Nach den Voranmeldungen für 2025: 1\.140,00\s€/)).toBeTruthy()
    await person.type(section.getByLabelText(/^Sondervorauszahlung 2026/), '1.140,00')
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        { key: 'vat_return.extension', from: '2026-01-01', value: 1, note: null, over: null },
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2026-01-01',
          value: 114_000,
          note: null,
          over: null,
        },
      ])
    })
    // Both at once, so that no return is noted between them.
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('proposes the next year for another rhythm, and asks from when the extension is given up', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      period('vat_return.extension', 1),
      period('vat_return.special_prepayment_cents', 114_000),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    expect(section.getByText(/Sondervorauszahlung 2026: 1\.140,00\s€\./)).toBeTruthy()
    expect(section.getByLabelText<HTMLInputElement>('Gilt ab').value).toBe('2027-01-01')
    expect(section.queryByLabelText('Dauerfristverlängerung gilt ab')).toBeNull()
    await person.selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'no')
    // From this month on, so that the one before sets the prepayment off.
    expect(section.getByLabelText<HTMLInputElement>('Dauerfristverlängerung gilt ab').value).toBe(
      '2026-09-01',
    )
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        {
          key: 'vat_return.extension',
          from: '2026-09-01',
          value: 0,
          note: null,
          over: 'vat_return.extension-2026-01-01',
        },
      ])
    })
  })

  it('says what holds this year where the extension ends with it, and still asks for its prepayment', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      { ...period('vat_return.extension', 1), validUntil: '2026-12-31' },
      period('vat_return.extension', 0, '2027-01-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    expect(
      await section.findByText(
        /Mit Dauerfristverlängerung, Sondervorauszahlung 2026: noch nicht eingetragen\. Ab dem 01\.01\.2027 ohne Dauerfristverlängerung\./,
      ),
    ).toBeTruthy()
    await person.type(section.getByLabelText(/^Sondervorauszahlung 2026/), '1.140,00')
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2026-01-01',
          value: 114_000,
          note: null,
          over: null,
        },
      ])
    })
  })

  it('takes the prepayment of last year too, whose December is returned in this one', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1, '2025-01-01'),
      period('vat_return.extension', 1, '2025-01-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    // Missing, the year before comes first: saved, the next one would close it.
    expect((section.getByLabelText('Vorauszahlung für das Jahr') as HTMLSelectElement).value).toBe(
      '2025',
    )
    await person.selectOptions(section.getByLabelText('Vorauszahlung für das Jahr'), '2026')
    expect(section.getByText(/Danach lässt sich die für 2025 nicht mehr eintragen/)).toBeTruthy()
    await person.selectOptions(section.getByLabelText('Vorauszahlung für das Jahr'), '2025')
    expect(section.queryByLabelText(/^Sondervorauszahlung 2026/)).toBeNull()
    await person.type(section.getByLabelText(/^Sondervorauszahlung 2025/), '900')
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2025-01-01',
          value: 90_000,
          note: null,
          over: null,
        },
      ])
    })
  })

  it('takes it also where nothing is returned any more since the new year', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 1, '2025-01-01'), validUntil: '2025-12-31' },
      period('vat_return.months', 0),
      period('vat_return.extension', 1, '2025-01-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await person.selectOptions(section.getByLabelText('Vorauszahlung für das Jahr'), '2025')
    await person.type(section.getByLabelText(/^Sondervorauszahlung 2025/), '900')
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2025-01-01',
          value: 90_000,
          note: null,
          over: null,
        },
      ])
    })
  })

  it('takes no other amount once the return that sets it off was handed in', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1, '2025-01-01'),
      period('vat_return.extension', 1, '2025-01-01'),
      period('vat_return.special_prepayment_cents', 90_000, '2025-01-01'),
    ])
    serverSays('GET', '/vat-returns?year=2025', {
      year: 2025,
      chart: 'skr03',
      prepays: true,
      periods: [
        {
          key: '2025-12',
          label: 'Dezember 2025',
          from: '2025-12-01',
          until: '2025-12-31',
          dueOn: '2026-02-10',
          state: 'filed',
          filedOn: '2026-02-03',
          payableCents: -90_000,
          setOff: true,
          setsOff: true,
        },
      ],
    })
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await person.selectOptions(section.getByLabelText('Vorauszahlung für das Jahr'), '2025')

    const field = section.getByLabelText(/^Sondervorauszahlung 2025/)

    await person.clear(field)
    await person.type(field, '950')
    expect(
      await section.findByText(
        /Für 2025 nicht mehr möglich: Eine vermerkte Voranmeldung hat sie schon angerechnet/,
      ),
    ).toBeTruthy()
    expect(
      section.getByRole<HTMLButtonElement>('button', { name: 'Dauerfristverlängerung speichern' })
        .disabled,
    ).toBe(true)
  })

  it('takes no other amount once a return of the year set one off already', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      period('vat_return.extension', 1),
      period('vat_return.special_prepayment_cents', 90_000),
    ])
    serverSays('GET', '/vat-returns?year=2026', {
      year: 2026,
      chart: 'skr03',
      prepays: true,
      periods: [
        {
          key: '2026-06',
          label: 'Juni 2026',
          from: '2026-06-01',
          until: '2026-06-30',
          dueOn: '2026-08-10',
          state: 'filed',
          filedOn: '2026-08-03',
          payableCents: -90_000,
          setOff: true,
          setsOff: false,
        },
        {
          key: '2026-12',
          label: 'Dezember 2026',
          from: '2026-12-01',
          until: '2026-12-31',
          dueOn: '2027-02-10',
          state: 'before',
          filedOn: null,
          payableCents: null,
          setOff: false,
          setsOff: true,
        },
      ],
    })
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const field = section.getByLabelText(/^Sondervorauszahlung 2026/)
    const person = userEvent.setup()

    await person.clear(field)
    await person.type(field, '950')
    expect(
      await section.findByText(
        /Für 2026 nicht mehr möglich: Eine vermerkte Voranmeldung hat sie schon angerechnet/,
      ),
    ).toBeTruthy()

    const save = section.getByRole<HTMLButtonElement>('button', {
      name: 'Dauerfristverlängerung speichern',
    })

    expect(save.disabled).toBe(true)
    await person.click(save)
    expect(calls.filter(({ method }) => method !== 'GET')).toEqual([])
  })

  it('goes along with an extension somebody else changed, unless it was chosen here', async () => {
    const saidNow = async (extension: object) => {
      serverSays('GET', '/settings/parameters', [
        period('vat_return.months', 1),
        { ...period('vat_return.extension', 1), validUntil: '2026-06-30' },
        extension,
        period('vat_return.special_prepayment_cents', 90_000),
      ])
      await act(() => queries.invalidateQueries())
    }

    signedInAs('owner')
    serverSays('POST', '/settings/parameters/together', [])
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      period('vat_return.extension', 1),
      period('vat_return.special_prepayment_cents', 90_000),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()
    const choice = () => section.getByLabelText<HTMLSelectElement>('Dauerfristverlängerung')
    const amount = section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/)

    await person.clear(amount)
    await person.type(amount, '950')
    await saidNow(period('vat_return.extension', 0, '2026-07-01'))
    await waitFor(() => {
      expect(choice().value).toBe('no')
    })
    expect(section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/).value).toBe('950')
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toMatchObject([{ key: 'vat_return.special_prepayment_cents', value: 95_000 }])
    })

    // Chosen here, it stays what it is, also where another period is read.
    await person.selectOptions(choice(), 'Ja')
    await saidNow(period('vat_return.extension', 0, '2026-08-01'))
    await returnsRead(2026)
    expect(choice().value).toBe('yes')
    // Until the settings say the same: from then on it goes along with them again.
    await saidNow(period('vat_return.extension', 1, '2026-09-01'))
    await waitFor(() => {
      expect(section.queryByLabelText('Dauerfristverlängerung gilt ab')).toBeNull()
    })
    await saidNow(period('vat_return.extension', 0, '2026-10-01'))
    await waitFor(() => {
      expect(choice().value).toBe('no')
    })
  })

  it('saves no 0 where somebody only empties the field', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      period('vat_return.extension', 1),
      period('vat_return.special_prepayment_cents', 90_000),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    const save = section.getByRole<HTMLButtonElement>('button', {
      name: 'Dauerfristverlängerung speichern',
    })

    await person.clear(section.getByLabelText(/^Sondervorauszahlung 2026/))
    // Open, so that no other lock hides what the click sends.
    await waitFor(() => {
      expect(save.disabled).toBe(false)
    })
    await person.click(save)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(calls.filter(({ method }) => method !== 'GET')).toEqual([])
    // And shows again what still stands.
    expect(section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/).value).toBe(
      '900,00',
    )
  })

  it('reads anew what somebody else has set, and goes over that at the second click', async () => {
    const refusal = 'Es ist inzwischen ein Wert ab 01.01.2026 gespeichert.'

    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [period('vat_return.months', 1)])
    serverSays('POST', '/settings/parameters', { message: refusal }, 409)
    serverSays('POST', '/settings/parameters/together', { message: refusal }, 409)
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    await returnsRead(2026)

    const section = within(region(name))
    const person = userEvent.setup()
    const extended = () => section.getByLabelText<HTMLSelectElement>('Dauerfristverlängerung')

    await person.selectOptions(extended(), 'Ja')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      period('vat_return.extension', 1),
    ])
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    expect(await section.findByText(refusal)).toBeTruthy()
    expect(set()).toMatchObject([{ key: 'vat_return.extension', over: null }])
    expect(await section.findByText(/Mit Dauerfristverlängerung/)).toBeTruthy()

    const refusedToo = 'Es ist inzwischen ein Wert ab 01.02.2026 gespeichert.'

    serverSays('POST', '/settings/parameters', { message: refusedToo }, 409)
    await person.selectOptions(section.getByLabelText('Voranmeldung'), '3')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 0, '2026-02-01'),
      { ...period('vat_return.months', 1), validUntil: '2026-01-31' },
      period('vat_return.extension', 1),
    ])
    await person.click(section.getByRole('button', { name: 'Zeitraum speichern' }))
    await waitFor(() => {
      expect(set()).toHaveLength(2)
      expect(queries.isFetching()).toBe(0)
    })
    expect(set().at(-1)).toMatchObject({
      key: 'vat_return.months',
      value: 3,
      over: 'vat_return.months-2026-01-01',
    })
    // What was refused stays chosen, with what the server said, beside what applies now.
    const rhythm = () => section.getByLabelText<HTMLSelectElement>('Voranmeldung')

    expect(section.getByText(refusedToo)).toBeTruthy()
    expect(rhythm().value).toBe('3')
    expect(section.getByText(/^Keine, das Finanzamt.*ab dem 01\.02\.2026/)).toBeTruthy()

    const kept = period('vat_return.months', 0, '2026-03-01')

    serverSays('POST', '/settings/parameters', {})
    serverSays('GET', '/settings/parameters', [kept, period('vat_return.extension', 1)])
    await person.click(section.getByRole('button', { name: 'Zeitraum speichern' }))
    await waitFor(() => {
      expect(set()).toHaveLength(3)
    })
    expect(set().at(-1)).toMatchObject({ value: 3, over: 'vat_return.months-2026-02-01' })
    // Kept, the form follows what is stored again, whoever sets it from here on.
    await waitFor(() => {
      expect([rhythm().value, rhythm().disabled]).toEqual(['0', false])
    })
    expect(section.queryByText(refusedToo)).toBeNull()
  })

  describe('while a change is on its way to the server', () => {
    const amount = 'vat_return.special_prepayment_cents'
    const now = [
      period('vat_return.months', 1),
      period('vat_return.extension', 1),
      period(amount, 90_000),
    ]
    const ended = [
      { ...period('vat_return.extension', 1), validUntil: '2026-10-31' },
      period('vat_return.extension', 0, '2026-11-01'),
    ]
    let answer = () => {}

    /** The settings say this from now on, and the form has read it. */
    async function readAnew(settings: readonly object[]) {
      serverSays('GET', '/settings/parameters', settings)
      await act(async () => {
        await queries.invalidateQueries()
        // What was read is told a moment after it came in.
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
    }

    /** The form as it stands, with a save that waits for `answer`. */
    async function open(settings: readonly object[] = now) {
      late.set(
        'POST /settings/parameters/together',
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      signedInAs('owner')
      serverSays('POST', '/settings/parameters/together', [])
      serverSays('GET', '/settings/parameters', settings)
      render(inQueries(<TaxScreen />))
      await screen.findByRole('region', { name })
      await returnsRead(2026)

      const section = within(region(name))
      const person = userEvent.setup()
      const locked = () =>
        [
          ...section
            .getByRole('button', { name: 'Dauerfristverlängerung speichern' })
            .closest('form')!.elements,
        ]
          .filter((each) => !(each instanceof HTMLButtonElement))
          .map((each) => (each as HTMLInputElement).disabled)
      const unlocked = () =>
        waitFor(() => {
          expect(locked()).not.toContain(true)
        })
      const field = (year = 2026) =>
        section.getByLabelText<HTMLInputElement>(new RegExp(`^Sondervorauszahlung ${String(year)}`))

      return {
        section,
        person,
        locked,
        unlocked,
        field,
        choice: () => section.getByLabelText<HTMLSelectElement>('Dauerfristverlängerung'),
        enter: async (text: string, year = 2026) => {
          await person.clear(field(year))
          await person.type(field(year), text)
        },
        save: async (sent: number) => {
          await person.click(
            section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }),
          )
          await waitFor(() => {
            expect(set()).toHaveLength(sent)
          })
        },
        /** The save is answered, and the settings read anew say this. */
        saying: async (after: readonly object[]) => {
          serverSays('GET', '/settings/parameters', after)
          answer()
          await unlocked()
        },
      }
    }

    it('takes nothing more until the settings are read anew, and shows what stands then', async () => {
      const { person, choice, enter, save, locked, unlocked, field } = await open()
      let read = () => {}

      await person.selectOptions(choice(), 'Nein')
      await enter('950')
      await save(2)
      // The choice, its day and the amount.
      expect(locked()).toEqual([true, true, true])
      late.set(
        'GET /settings/parameters',
        new Promise((resolve) => {
          read = resolve
        }),
      )
      serverSays('GET', '/settings/parameters', [
        period('vat_return.months', 1),
        ...ended,
        { ...period(amount, 95_000), id: 'saved' },
      ])
      answer()
      await waitFor(() => {
        expect(queries.isMutating()).toBe(0)
      })
      expect(locked()).toEqual([true, true, true])
      expect(field().value).toBe('950')
      read()
      await unlocked()
      expect(choice().value).toBe('no')
      expect(field().value).toBe('950,00')
    })

    it.each([
      ['is saved', [], 201, '950,00'],
      ['is refused', { message: 'Geht nicht.' }, 400, '950'],
    ] as const)('waits for the connection where it goes while the change %s', async (...of) => {
      const [, said, status, shown] = of
      const { enter, save, locked, unlocked, field } = await open()

      serverSays('POST', '/settings/parameters/together', said, status)
      await enter('950')
      await save(1)
      onlineManager.setOnline(false)
      serverSays('GET', '/settings/parameters', [
        ...now.slice(0, 2),
        { ...period(amount, 95_000), id: 'saved' },
      ])
      answer()
      await waitFor(() => {
        expect(queries.isMutating()).toBe(0)
      })
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
      expect(locked()).toEqual([true, true])
      expect(field().value).toBe('950')
      onlineManager.setOnline(true)
      await unlocked()
      expect(field().value).toBe(shown)
    })

    it.each([
      ['is saved', [], 201, '950,00'],
      ['is refused', { message: 'Geht nicht.' }, 400, '950'],
    ] as const)(
      'keeps the form where the change %s and what stands does not load',
      async (...of) => {
        const [, said, status, shown] = of
        const { section, person, enter, save, locked, unlocked, field } = await open()
        const again = () => screen.findByRole('button', { name: 'Noch einmal laden' })

        serverSays('POST', '/settings/parameters/together', said, status)
        await enter('950')
        await save(1)
        serverSays('GET', '/settings/parameters', { message: 'Gerade nicht.' }, 503)
        answer()
        expect((await screen.findByText(/ließ sich nicht laden/)).textContent).toContain(
          'was zuletzt geladen wurde',
        )
        expect(locked()).toEqual([true, true])
        expect(field().value).toBe('950')
        serverSays('GET', '/settings/parameters', [
          ...now.slice(0, 2),
          { ...period(amount, 95_000), id: 'saved' },
        ])
        await person.click(await again())
        await unlocked()
        expect(field().value).toBe(shown)
        expect(screen.queryByRole('button', { name: 'Noch einmal laden' })).toBeNull()
        expect(section.queryByText('Geht nicht.') === null).toBe(status === 201)
      },
    )

    it('changes nothing out of an old state, and keeps what is typed until it is read anew', async () => {
      const { person, enter, field } = await open()
      const locked = () =>
        screen
          .getAllByRole('button', { name: /speichern|eintragen|erklären/i })
          .map((each) => each.closest('fieldset')?.disabled)

      await enter('950')
      expect(new Set(locked())).toEqual(new Set([false]))
      serverSays('GET', '/settings/parameters', { message: 'Gerade nicht.' }, 503)
      await act(() => queries.invalidateQueries({ queryKey: ['parameters'] }))
      expect((await screen.findByText(/ließ sich nicht laden/)).textContent).toContain(
        'Ändern lässt es sich erst wieder, wenn er da ist.',
      )
      expect(locked().length).toBeGreaterThan(2)
      expect(new Set(locked())).toEqual(new Set([true]))
      expect(field().value).toBe('950')

      let read = () => {}

      late.set(
        'GET /settings/parameters',
        new Promise((resolve) => {
          read = resolve
        }),
      )
      serverSays('GET', '/settings/parameters', now)
      await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
      // Not before it is there: until then the state shown is the old one.
      await waitFor(() => {
        expect(queries.isFetching({ queryKey: ['parameters'] })).toBe(1)
      })
      expect(new Set(locked())).toEqual(new Set([true]))
      read()
      await waitFor(() => {
        expect(new Set(locked())).toEqual(new Set([false]))
      })
      expect(field().value).toBe('950')
    })

    it('says nothing of changing to whoever may only read', async () => {
      signedInAs('office')
      serverSays('GET', '/settings/parameters', now)

      render(inQueries(<TaxScreen />))
      await screen.findByText('Erklären kann das nur der Inhaber.')
      serverSays('GET', '/settings/parameters', { message: 'Gerade nicht.' }, 503)
      await act(() => queries.invalidateQueries({ queryKey: ['parameters'] }))
      expect((await screen.findByText(/ließ sich nicht laden/)).textContent).not.toContain('Ändern')
    })

    it.each([
      ['back into the field', 'key'],
      ['back into the field after a click on the way to load it again', 'click'],
      ['back into the field where the page was only scrolled with a finger', 'scroll'],
      ['not away from where somebody went meanwhile', 'field'],
      ['not back where somebody clicked on the page meanwhile', 'page'],
    ])('takes the focus along while the field is locked, and %s', async (_, went) => {
      const { person, enter, field } = await open()
      const { setAttribute } = Element.prototype
      const { focus } = HTMLElement.prototype

      // A browser takes the focus from a field the moment it is locked, and gives
      // it none while it is. The document of the tests does neither.
      vi.spyOn(HTMLFieldSetElement.prototype, 'setAttribute').mockImplementation(function (
        this: HTMLFieldSetElement,
        ...[attribute, value]
      ) {
        if (attribute === 'disabled' && this.contains(document.activeElement)) {
          ;(document.activeElement as HTMLElement).blur()
        }

        setAttribute.call(this, attribute, value)
      })
      vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
        if (this.closest('fieldset[disabled]') === null) {
          focus.call(this)
        }
      })

      await enter('950')
      expect(document.activeElement).toBe(field())
      serverSays('GET', '/settings/parameters', { message: 'Gerade nicht.' }, 503)
      await act(() => queries.invalidateQueries({ queryKey: ['parameters'] }))
      await screen.findByText(/ließ sich nicht laden/)
      expect(document.activeElement?.getAttribute('role')).toBe('status')

      const elsewhere = document.body.appendChild(document.createElement('input'))

      serverSays('GET', '/settings/parameters', now)

      if (went === 'key') {
        await person.tab()
        await person.keyboard('{Enter}')
      } else if (went === 'click') {
        await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
      } else {
        if (went === 'scroll') {
          // The browser takes the touch for itself, and no click follows.
          fireEvent.pointerDown(document.body)
          fireEvent.pointerCancel(document.body)
        } else {
          await person.click(went === 'field' ? elsewhere : document.body)
        }

        await act(() => queries.invalidateQueries({ queryKey: ['parameters'] }))
      }

      await waitFor(() => {
        expect(screen.queryByText(/ließ sich nicht laden/)).toBeNull()
      })
      expect(document.activeElement).toBe(
        went === 'field' ? elsewhere : went === 'page' ? document.body : field(),
      )
      elsewhere.remove()
    })

    it('moves no focus that is not in what is locked', async () => {
      await open()

      const elsewhere = document.body.appendChild(document.createElement('input'))

      elsewhere.focus()
      serverSays('GET', '/settings/parameters', { message: 'Gerade nicht.' }, 503)
      await act(() => queries.invalidateQueries({ queryKey: ['parameters'] }))
      await screen.findByText(/ließ sich nicht laden/)
      expect(document.activeElement).toBe(elsewhere)
      elsewhere.remove()
    })

    it('shows no form any more to whom the server says no by now', async () => {
      await open()
      serverSays('GET', '/settings/parameters', { message: 'Dafür fehlt das Recht.' }, 403)
      await act(() => queries.invalidateQueries({ queryKey: ['parameters'] }))
      expect(await screen.findByText('Dafür fehlt das Recht.')).toBeTruthy()
      expect(screen.queryByRole('region', { name })).toBeNull()
    })

    it('goes on to this year once the amount of the year before is in', async () => {
      itIs('2027-01-20')

      const { section, field, enter, save, locked, saying } = await open(now.slice(0, 2))
      const year = () =>
        section.getByLabelText<HTMLSelectElement>('Vorauszahlung für das Jahr').value

      expect(year()).toBe('2026')
      await enter('950')
      await save(1)
      // The choice, the year and the amount.
      expect(locked()).toEqual([true, true, true])
      expect(year()).toBe('2026')
      expect(field().value).toBe('950')
      await saying([...now.slice(0, 2), { ...period(amount, 95_000), id: 'saved' }])
      expect(year()).toBe('2027')
    })

    it('goes by no year any more that is over for good, where it stays open over New Year', async () => {
      itIs('2027-01-20')

      const { section, person, field } = await open(now.slice(0, 2))

      await person.selectOptions(section.getByLabelText('Vorauszahlung für das Jahr'), '2026')
      expect(field().value).toBe('')
      itIs('2028-01-03')
      await readAnew(now.slice(0, 2).map((each) => ({ ...each, note: 'Bescheid vom 03.01.2028' })))
      expect(section.queryByLabelText(/^Sondervorauszahlung 2026/)).toBeNull()
      expect(field(2027).value).toBe('')
    })

    it.each([
      ['an amount', '950'],
      ['what is none', '95O'],
    ])('leaves out in silence not %s typed for a year that is over meanwhile', async (_, typed) => {
      itIs('2027-01-20')

      const { section, person, choice, field, enter, save } = await open(now.slice(0, 2))
      const button = () =>
        section.getByRole<HTMLButtonElement>('button', {
          name: 'Dauerfristverlängerung speichern',
        })

      await person.selectOptions(choice(), 'Nein')
      await enter(typed)
      itIs('2028-01-03')
      await readAnew(now.slice(0, 2).map((each) => ({ ...each, note: 'Bescheid vom 03.01.2028' })))
      expect(field().value).toBe(typed)
      // The choice beside it says the same year.
      expect(
        section.getByLabelText<HTMLSelectElement>('Vorauszahlung für das Jahr').selectedOptions[0]
          ?.textContent,
      ).toContain('2026')
      expect(
        section.getByText(
          'Für 2026 lässt sich keine Sondervorauszahlung mehr eintragen. Zum Speichern das Feld bitte leeren.',
        ),
      ).toBeTruthy()
      expect(button().disabled).toBe(true)
      // Given up, the change of the extension goes by itself.
      await person.clear(field())
      expect(section.queryByLabelText(/^Sondervorauszahlung 2026/)).toBeNull()
      expect(
        section.getByLabelText<HTMLSelectElement>('Vorauszahlung für das Jahr').selectedOptions[0]
          ?.textContent,
      ).not.toContain('2026')
      expect(button().disabled).toBe(false)
      await save(1)
      expect(set()).toMatchObject([{ key: 'vat_return.extension' }])
    })

    it('sends no amount for a year that is over since the page was drawn, and says so', async () => {
      itIs('2027-01-20')

      const { section, enter, field, save } = await open(now.slice(0, 2))
      const said =
        'Für 2026 lässt sich keine Sondervorauszahlung mehr eintragen. Zum Speichern das Feld bitte leeren.'

      await enter('950')
      // Nothing is typed or read since, so the page still stands as in the old year.
      itIs('2028-01-03')
      expect(section.queryByText(said)).toBeNull()
      await save(0)
      expect(await section.findByText(said)).toBeTruthy()
      expect(field().value).toBe('950')
      expect(set()).toHaveLength(0)
    })

    it('sends the extension at the first click, where no amount was typed for the year that is over', async () => {
      itIs('2027-01-20')

      const { person, choice, save } = await open(now.slice(0, 2))

      await person.selectOptions(choice(), 'Nein')
      itIs('2028-01-03')
      await save(1)
      expect(set()).toMatchObject([{ key: 'vat_return.extension', value: 0 }])
    })

    it('still takes an amount for the year before in the first days of the next', async () => {
      itIs('2026-12-31')

      const { enter, save } = await open(now.slice(0, 2))

      await enter('950')
      itIs('2027-01-02')
      await save(1)
      expect(set()).toMatchObject([
        { key: 'vat_return.special_prepayment_cents', from: '2026-01-01', value: 95_000 },
      ])
    })

    it('is done with a year that is over once the amount typed for it is in', async () => {
      itIs('2027-01-20')

      const { section, enter, field } = await open(now.slice(0, 2))

      await enter('950')
      itIs('2028-01-03')
      await readAnew([...now.slice(0, 2), { ...period(amount, 95_000), id: 'theirs' }])
      expect(section.queryByLabelText(/^Sondervorauszahlung 2026/)).toBeNull()
      expect(field(2027).value).toBe('')
    })

    it('keeps what was entered where it is refused', async () => {
      const { person, choice, enter, field, save, saying } = await open()

      serverSays('POST', '/settings/parameters/together', { message: 'Geht nicht.' }, 400)
      await person.selectOptions(choice(), 'Nein')
      await enter('950')
      await save(2)
      await saying(now)
      expect(choice().value).toBe('no')
      expect(field().value).toBe('950')
    })

    it('says no more why a change was refused once it is given up', async () => {
      const { section, person, enter, field, save, saying } = await open()

      serverSays('POST', '/settings/parameters/together', { message: 'Geht nicht.' }, 400)
      await enter('950')
      await save(1)
      await saying(now)
      expect(section.getByText('Geht nicht.')).toBeTruthy()
      await person.clear(field())
      expect(section.getByText('Geht nicht.')).toBeTruthy()
      await save(1)
      await waitFor(() => {
        expect(section.queryByText('Geht nicht.')).toBeNull()
      })
      expect(field().value).toBe('900,00')
    })

    it('says so where the amount typed replaces one somebody else entered meanwhile', async () => {
      const { section, person, choice, enter, field, save } = await open()
      const said = () => section.queryByText(/^Für 2026 sind inzwischen/)?.textContent

      await enter('950')
      expect(said()).toBeUndefined()
      await readAnew([...now.slice(0, 2), { ...period(amount, 92_000), id: 'theirs' }])
      expect(field().value).toBe('950')
      expect(said()).toMatch(
        /^Für 2026 sind inzwischen 920,00\s€ eingetragen\. Speichern ersetzt sie\.$/,
      )
      await enter('960')
      expect(said()).toBeTruthy()
      // No amount and no day saves nothing, and so replaces nothing.
      await enter('96x')
      expect(said()).toBeUndefined()
      await enter('960')
      expect(said()).toBeTruthy()
      await person.selectOptions(choice(), 'Nein')
      fireEvent.change(section.getByLabelText('Dauerfristverlängerung gilt ab'), {
        target: { value: '' },
      })
      expect(said()).toBeUndefined()
      await person.selectOptions(choice(), 'Ja')
      expect(said()).toBeTruthy()
      // The same as theirs changes nothing, and theirs typed over from there replaces what is seen.
      await enter('920')
      expect(said()).toBeUndefined()
      await enter(' ')
      expect(said()).toBeUndefined()
      await save(0)
      await enter('970')
      expect(said()).toBeUndefined()
    })

    it('keeps the choice where somebody else puts the amount right', async () => {
      const { person, choice, field } = await open()

      await person.selectOptions(choice(), 'Nein')
      await readAnew([...now.slice(0, 2), { ...period(amount, 95_000), id: 'theirs' }])
      expect(choice().value).toBe('no')
      expect(field().value).toBe('950,00')
    })

    it('sends what stood there at the click, also where the connection comes back later', async () => {
      const { person, choice, section, locked, unlocked } = await open()

      answer()
      await person.selectOptions(choice(), 'Nein')
      fireEvent.change(section.getByLabelText('Dauerfristverlängerung gilt ab'), {
        target: { value: '2026-10-01' },
      })
      onlineManager.setOnline(false)
      await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
      await waitFor(() => {
        expect(locked()).toEqual([true, true, true])
      })
      expect(set()).toEqual([])
      // Ended by somebody else meanwhile: whether ours still holds the server says.
      queries.setQueryData(
        ['parameters'],
        [period('vat_return.months', 1), ...ended, period(amount, 90_000)],
      )
      await section.findByText(/Ab dem 01\.11\.2026 ohne Dauerfristverlängerung/)
      onlineManager.setOnline(true)
      await unlocked()
      expect(set()).toEqual([
        {
          key: 'vat_return.extension',
          from: '2026-10-01',
          value: 0,
          note: null,
          over: 'vat_return.extension-2026-01-01',
        },
      ])
    })
  })

  it('takes no amount while nobody knows whether a return of the year set one off', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      period('vat_return.extension', 1),
    ])
    serverSays('GET', '/vat-returns?year=2026', { message: 'Der Server antwortet nicht.' }, 500)
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await person.type(section.getByLabelText(/^Sondervorauszahlung 2026/), '950')
    expect(
      await section.findByText(/Die Voranmeldungen für 2026 ließen sich nicht laden/),
    ).toBeTruthy()
    expect(
      section.getByRole<HTMLButtonElement>('button', { name: 'Dauerfristverlängerung speichern' })
        .disabled,
    ).toBe(true)
  })

  it('takes a first amount where the return that sets it off by now was handed in without one', async () => {
    signedInAs('owner')
    // June was handed in before the extension was given up from July after all.
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1, '2026-01-01'),
      { ...period('vat_return.extension', 1, '2026-01-01'), validUntil: '2026-06-30' },
      period('vat_return.extension', 0, '2026-07-01'),
    ])
    serverSays('GET', '/vat-returns?year=2026', {
      year: 2026,
      chart: 'skr03',
      prepays: true,
      periods: [
        {
          key: '2026-06',
          label: 'Juni 2026',
          from: '2026-06-01',
          until: '2026-06-30',
          dueOn: '2026-08-10',
          state: 'filed',
          filedOn: '2026-07-10',
          payableCents: 0,
          setOff: false,
          setsOff: true,
        },
      ],
    })
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const field = section.getByLabelText(/^Sondervorauszahlung 2026/)
    const person = userEvent.setup()

    await person.clear(field)
    await person.type(field, '950')
    await waitFor(() => {
      expect(
        section.getByRole<HTMLButtonElement>('button', { name: 'Dauerfristverlängerung speichern' })
          .disabled,
      ).toBe(false)
    })
    expect(section.queryByText(/nicht mehr möglich/)).toBeNull()
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2026-01-01',
          value: 95_000,
          note: null,
          over: null,
        },
      ])
    })
  })

  it('goes by the return the server names as the one that sets it off', async () => {
    signedInAs('owner')
    // Quarters from July, the third handed in, free of returns from December: November sets it off.
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 1, '2026-01-01'), validUntil: '2026-06-30' },
      { ...period('vat_return.months', 3, '2026-07-01'), validUntil: '2026-11-30' },
      period('vat_return.months', 0, '2026-12-01'),
      period('vat_return.extension', 1, '2026-01-01'),
      // From October: by the day of September it would stand behind the return.
      period('vat_return.special_prepayment_cents', 90_000, '2026-10-01'),
    ])
    const listed = (key: string, until: string, state: string, setsOff: boolean) => ({
      key,
      label: key,
      from: `${until.slice(0, 8)}01`,
      until,
      dueOn: until,
      state,
      filedOn: state === 'filed' ? until : null,
      payableCents: null,
      setOff: false,
      setsOff,
    })
    serverSays('GET', '/vat-returns?year=2026', {
      year: 2026,
      chart: 'skr03',
      prepays: true,
      periods: [
        listed('2026-Q3', '2026-09-30', 'filed', false),
        listed('2026-10', '2026-10-31', 'open', false),
        listed('2026-11', '2026-11-30', 'open', true),
      ],
    })
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const field = section.getByLabelText(/^Sondervorauszahlung 2026/)
    const person = userEvent.setup()

    await person.clear(field)
    await person.type(field, '950')
    await waitFor(() => {
      expect(
        section.getByRole<HTMLButtonElement>('button', { name: 'Dauerfristverlängerung speichern' })
          .disabled,
      ).toBe(false)
    })
    expect(section.queryByText(/nicht mehr möglich/)).toBeNull()
  })

  it('takes it also where the extension ended within that year', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1, '2025-01-01'),
      { ...period('vat_return.extension', 1, '2025-01-01'), validUntil: '2025-06-30' },
      period('vat_return.extension', 0, '2025-07-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))

    // This year had no month with it: the one of last year is asked for, and comes first.
    expect(section.getByLabelText(/^Sondervorauszahlung 2025/)).toBeTruthy()
    expect(section.queryByLabelText(/^Sondervorauszahlung 2026/)).toBeNull()
  })

  it('does not take it behind the last month with the extension, whose return would miss it', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1, '2025-01-01'),
      { ...period('vat_return.extension', 1, '2025-01-01'), validUntil: '2025-06-30' },
      period('vat_return.extension', 0, '2025-07-01'),
      period('vat_return.special_prepayment_cents', 90_000, '2025-08-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    expect(within(region(name)).queryByLabelText('Vorauszahlung für das Jahr')).toBeNull()
  })

  it('takes the one of this year after the extension was given up, too', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 1), validUntil: '2026-06-30' },
      period('vat_return.months', 0, '2026-07-01'),
      { ...period('vat_return.extension', 1), validUntil: '2026-06-30' },
      period('vat_return.extension', 0, '2026-07-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await person.type(section.getByLabelText(/^Sondervorauszahlung 2026/), '900')
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2026-01-01',
          value: 90_000,
          note: null,
          over: null,
        },
      ])
    })
  })

  it('does not take it behind the last day of that year, where it would count for the next', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1, '2025-01-01'),
      period('vat_return.extension', 1, '2025-01-01'),
      period('vat_return.special_prepayment_cents', 90_000, '2025-12-31'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    expect(within(region(name)).queryByLabelText('Vorauszahlung für das Jahr')).toBeNull()
  })

  it('shows the prepayment of this year, also where the next one is entered', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      period('vat_return.extension', 1),
      { ...period('vat_return.special_prepayment_cents', 90_000), validUntil: '2026-12-31' },
      period('vat_return.special_prepayment_cents', 114_000, '2027-01-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))

    expect(section.getByText(/Sondervorauszahlung 2026: 900,00\s€\./)).toBeTruthy()
    const field = section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/)

    expect(field.value).toBe('900,00')

    // Saved now, it would begin behind the next one, and count for that year instead.
    const person = userEvent.setup()

    await person.clear(field)
    await person.type(field, '950')
    expect(section.getByText(/Für 2026 nicht mehr möglich/)).toBeTruthy()
    expect(
      section.getByRole<HTMLButtonElement>('button', { name: 'Dauerfristverlängerung speichern' })
        .disabled,
    ).toBe(true)
  })

  it('keeps the one of this year where the extension ended, and begins anew in the next', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      { ...period('vat_return.extension', 1), validUntil: '2026-06-30' },
      period('vat_return.extension', 0, '2026-07-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await person.type(section.getByLabelText(/^Sondervorauszahlung 2026/), '900')
    await person.selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'yes')
    fireEvent.change(section.getByLabelText('Dauerfristverlängerung gilt ab'), {
      target: { value: '2027-01-01' },
    })
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        {
          key: 'vat_return.extension',
          from: '2027-01-01',
          value: 1,
          note: null,
          over: 'vat_return.extension-2026-07-01',
        },
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2026-01-01',
          value: 90_000,
          note: null,
          over: null,
        },
      ])
    })
  })

  it('takes a correction until the quarter that sets it off, after a change within the year', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 1), validUntil: '2026-09-30' },
      period('vat_return.months', 3, '2026-10-01'),
      period('vat_return.extension', 1),
      period('vat_return.special_prepayment_cents', 90_000, '2026-10-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()
    const field = section.getByLabelText(/^Sondervorauszahlung 2026/)

    await person.clear(field)
    await person.type(field, '950')
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2026-10-02',
          value: 95_000,
          note: null,
          over: 'vat_return.special_prepayment_cents-2026-10-01',
        },
      ])
    })
  })

  it('asks for one only where a month is still returned with the extension', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 1), validUntil: '2026-11-30' },
      period('vat_return.months', 0, '2026-12-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))

    await userEvent.setup().selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'yes')

    const from = section.getByLabelText('Dauerfristverlängerung gilt ab')

    // November is the last return of the year; from the middle of December there is none.
    fireEvent.change(from, { target: { value: '2026-11-01' } })
    expect(section.getByLabelText(/^Sondervorauszahlung 2026/)).toBeTruthy()
    fireEvent.change(from, { target: { value: '2026-12-15' } })
    expect(section.queryByLabelText(/^Sondervorauszahlung/)).toBeNull()
  })

  it('asks for none of this year where the extension begins only in the next', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [period('vat_return.months', 1)])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))

    await userEvent.setup().selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'yes')
    expect(section.getByLabelText(/^Sondervorauszahlung 2026/)).toBeTruthy()
    fireEvent.change(section.getByLabelText('Dauerfristverlängerung gilt ab'), {
      target: { value: '2027-01-01' },
    })
    expect(section.queryByLabelText(/^Sondervorauszahlung/)).toBeNull()
  })

  it('asks for the special prepayment of this year, whatever it was the year before', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1, '2025-01-01'),
      period('vat_return.extension', 1, '2025-01-01'),
      period('vat_return.special_prepayment_cents', 90_000, '2025-01-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()
    const field = section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/)

    expect(
      await section.findByText(/Sondervorauszahlung 2026: noch nicht eingetragen/),
    ).toBeTruthy()
    expect(field.value).toBe('')
    // As much as the year before, it is entered for this year all the same.
    await person.type(field, '900')
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2026-01-01',
          value: 90_000,
          note: null,
          over: 'vat_return.special_prepayment_cents-2025-01-01',
        },
      ])
    })
  })

  it('asks for it in a year of months, also where quarters are planned, and takes 0 € for an answer', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 1), validUntil: '2026-12-31' },
      period('vat_return.months', 3, '2027-01-01'),
      period('vat_return.extension', 1),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    await returnsRead(2026)

    const section = within(region(name))
    const person = userEvent.setup()
    const save = section.getByRole('button', { name: 'Dauerfristverlängerung speichern' })

    expect(section.getByText(/^Jeden Monat, ab dem 01\.01\.2026\. Mit Dauer/)).toBeTruthy()

    // Left empty it is no answer: nothing is sent, not even an empty list, and the form
    // waits for nothing.
    const asked = () =>
      calls.filter(({ path, method }) => method !== 'GET' || path === '/settings/parameters').length
    const before = asked()

    await person.click(save)
    expect(asked()).toBe(before)
    await person.type(section.getByLabelText(/^Sondervorauszahlung 2026/), '0')
    await person.click(save)
    await waitFor(() => {
      expect(set()).toEqual([
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2026-01-01',
          value: 0,
          note: null,
          over: null,
        },
      ])
    })
  })

  it.each([
    ['every quarter is returned', [period('vat_return.months', 3)]],
    [
      'months come only next year',
      [
        { ...period('vat_return.months', 3), validUntil: '2026-12-31' },
        period('vat_return.months', 1, '2027-01-01'),
      ],
    ],
    ['nothing is returned before next year', [period('vat_return.months', 1, '2027-01-01')]],
  ])('asks for no special prepayment where %s', async (_, periods) => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', periods)
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))

    await userEvent.setup().selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'yes')
    expect(section.queryByLabelText(/^Sondervorauszahlung/)).toBeNull()
  })

  it('keeps an amount entered for a year of quarters in sight, for the last quarter sets it off', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 3),
      period('vat_return.extension', 1),
      period('vat_return.special_prepayment_cents', 90_000),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()
    const field = await section.findByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/)

    expect(field.value).toBe('900,00')
    await person.clear(field)
    await person.type(field, '950')
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(set()).toEqual([
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2026-01-02',
          value: 95_000,
          note: null,
          over: 'vat_return.special_prepayment_cents-2026-01-01',
        },
      ])
    })
  })

  it('takes a correction of it also with the extension given up in the same step', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 3),
      period('vat_return.extension', 1),
      period('vat_return.special_prepayment_cents', 90_000),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()
    const field = await section.findByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/)

    await person.clear(field)
    await person.type(field, '950')
    await person.selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'no')

    const from = section.getByLabelText('Dauerfristverlängerung gilt ab')

    const save = section.getByRole<HTMLButtonElement>('button', {
      name: 'Dauerfristverlängerung speichern',
    })

    // Given up within the first quarter, no return is left that sets it off: what was
    // typed is not left out in silence.
    fireEvent.change(from, { target: { value: '2026-02-01' } })
    expect(section.getByText(/^Für 2026 rechnet keine Voranmeldung .* leeren\.$/)).toBeTruthy()
    expect(save.disabled).toBe(true)
    fireEvent.change(from, { target: { value: '2026-07-01' } })
    expect(section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/).value).toBe('950')
    expect(section.queryByText(/^Für 2026 rechnet keine/)).toBeNull()
    await person.click(save)
    // In one, so that no return is handed in between the two.
    await waitFor(() => {
      expect(calls.filter(({ method }) => method === 'POST')).toEqual([
        {
          path: '/settings/parameters/together',
          method: 'POST',
          body: {
            settings: [
              {
                key: 'vat_return.extension',
                from: '2026-07-01',
                value: 0,
                note: null,
                over: 'vat_return.extension-2026-01-01',
              },
              {
                key: 'vat_return.special_prepayment_cents',
                from: '2026-01-02',
                value: 95_000,
                note: null,
                over: 'vat_return.special_prepayment_cents-2026-01-01',
              },
            ],
          },
        },
      ])
    })
  })

  it('keeps the one of last year in sight as well, where last year had quarters only', async () => {
    itIs('2027-01-20')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 3),
      period('vat_return.extension', 1),
      period('vat_return.special_prepayment_cents', 90_000),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))

    await userEvent
      .setup()
      .selectOptions(await section.findByLabelText('Vorauszahlung für das Jahr'), '2026')
    expect(section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/).value).toBe(
      '900,00',
    )
  })

  it('asks for none in a year of quarters with the extension', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 3),
      period('vat_return.extension', 1),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    await returnsRead(2026)
    expect(within(region(name)).queryByLabelText(/^Sondervorauszahlung/)).toBeNull()
  })

  it('asks for none where no return sets it off, though a month was returned with the extension', async () => {
    signedInAs('owner')
    // Quarters from the day the extension ends: the third is returned as a whole, without it.
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 1, '2026-07-01'), validUntil: '2026-08-14' },
      period('vat_return.months', 3, '2026-08-15'),
      { ...period('vat_return.extension', 1, '2026-07-01'), validUntil: '2026-08-14' },
      period('vat_return.extension', 0, '2026-08-15'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    await returnsRead(2026)
    expect(within(region(name)).queryByLabelText(/^Sondervorauszahlung/)).toBeNull()
  })

  it.each([
    ['', false],
    [' while the list is on its way', true],
  ])(
    'asks for none either in the step that ends the extension with the months%s',
    async (_, out) => {
      signedInAs('owner')

      if (out) {
        late.set('GET /vat-returns?year=2026', new Promise(() => {}))
      }

      serverSays('GET', '/settings/parameters', [
        { ...period('vat_return.months', 1, '2026-07-01'), validUntil: '2026-08-14' },
        period('vat_return.months', 3, '2026-08-15'),
        period('vat_return.extension', 1, '2026-07-01'),
      ])
      render(inQueries(<TaxScreen />))
      await screen.findByRole('region', { name })

      if (!out) {
        await returnsRead(2026)
      }

      const section = within(region(name))

      await userEvent
        .setup()
        .selectOptions(await section.findByLabelText('Dauerfristverlängerung'), 'no')
      // The third quarter is returned as a whole, July not by itself.
      fireEvent.change(section.getByLabelText('Dauerfristverlängerung gilt ab'), {
        target: { value: '2026-08-15' },
      })
      expect(section.queryByLabelText(/^Sondervorauszahlung/)).toBeNull()
    },
  )

  /** Months from within the third quarter of 2026 on, which was handed in as a whole. */
  const quarterHandedIn = () => {
    serverSays('GET', '/vat-returns?year=2026', returnsListed(2026, [7]))
  }

  it('goes by the returns there are, also with an extension that is about to end', async () => {
    itIs('2026-11-20')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 3), validUntil: '2026-08-14' },
      period('vat_return.months', 1, '2026-08-15'),
      period('vat_return.extension', 1, '2026-07-01'),
    ])
    quarterHandedIn()
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))

    // October to December are months with the extension, until it ends before them.
    await section.findByLabelText(/^Sondervorauszahlung 2026/)
    await waitFor(() => {
      expect(calls.some(({ path }) => path === '/vat-returns?year=2026')).toBe(true)
    })
    await userEvent.setup().selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'no')

    const from = section.getByLabelText('Dauerfristverlängerung gilt ab')

    fireEvent.change(from, { target: { value: '2026-11-01' } })
    expect(section.getByLabelText(/^Sondervorauszahlung 2026/)).toBeTruthy()
    fireEvent.change(from, { target: { value: '2026-09-01' } })
    await waitFor(() => {
      expect(section.queryByLabelText(/^Sondervorauszahlung/)).toBeNull()
    })
  })

  it('asks a business of quarters for none, also where a change keeps its month by itself', async () => {
    signedInAs('owner')
    // Months from within the third quarter on: July is listed by itself, in the rhythm of quarters.
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 3), validUntil: '2026-08-14' },
      period('vat_return.months', 1, '2026-08-15'),
      period('vat_return.extension', 1, '2026-07-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    await returnsRead(2026)

    const section = within(region(name))

    await userEvent.setup().selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'no')

    const from = section.getByLabelText('Dauerfristverlängerung gilt ab')

    // August is a month with the extension, and pays; with July alone nobody does.
    fireEvent.change(from, { target: { value: '2026-09-01' } })
    expect(section.getByLabelText(/^Sondervorauszahlung 2026/)).toBeTruthy()
    fireEvent.change(from, { target: { value: '2026-08-01' } })
    expect(section.queryByLabelText(/^Sondervorauszahlung/)).toBeNull()
  })

  it('keeps what is typed for last year out of this year, once the list says last year takes none', async () => {
    itIs('2027-01-20')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 3), validUntil: '2026-08-14' },
      period('vat_return.months', 1, '2026-08-15'),
      { ...period('vat_return.extension', 1, '2026-07-01'), validUntil: '2026-08-31' },
      { ...period('vat_return.extension', 0, '2026-09-01'), validUntil: '2026-12-31' },
      period('vat_return.extension', 1, '2027-01-01'),
    ])
    quarterHandedIn()

    let arrive = () => {}

    late.set(
      'GET /vat-returns?year=2026',
      new Promise((resolve) => {
        arrive = resolve
      }),
    )
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))

    const person = userEvent.setup()
    const save = () =>
      section.getByRole<HTMLButtonElement>('button', { name: 'Dauerfristverlängerung speichern' })
    const none = 'Für 2026 rechnet keine Voranmeldung eine Sondervorauszahlung an.'

    await person.type(section.getByLabelText(/^Sondervorauszahlung 2026/), '950')
    arrive()
    // It stays where it was typed, and is said to have no place there.
    expect(await section.findByText(`${none} Zum Speichern das Feld bitte leeren.`)).toBeTruthy()

    const field = section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/)

    expect(field.value).toBe('950')
    expect(save().disabled).toBe(true)
    // Emptied, the year stays chosen all the same, and says why it asks for nothing.
    await person.clear(field)
    expect(section.queryByLabelText(/^Sondervorauszahlung/)).toBeNull()
    expect(section.getByText(none)).toBeTruthy()
    expect(save().disabled).toBe(false)
    await person.selectOptions(section.getByLabelText('Vorauszahlung für das Jahr'), '2027')
    expect(section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2027/).value).toBe('')
    expect(section.queryByText(none)).toBeNull()
  })

  /** A business that hands in none any more, whose returns with an extension are all handed in. */
  const handsInNoneNow = [
    { ...period('vat_return.months', 3), validUntil: '2026-08-14' },
    { ...period('vat_return.months', 1, '2026-08-15'), validUntil: '2026-10-31' },
    period('vat_return.months', 0, '2026-11-01'),
    { ...period('vat_return.extension', 1, '2026-07-01'), validUntil: '2026-08-31' },
    period('vat_return.extension', 0, '2026-09-01'),
  ]

  it('keeps the form an amount was typed in, also where the list leaves nothing to enter', async () => {
    itIs('2026-11-10')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', handsInNoneNow)
    quarterHandedIn()

    let arrive = () => {}

    late.set(
      'GET /vat-returns?year=2026',
      new Promise((resolve) => {
        arrive = resolve
      }),
    )
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await person.type(await section.findByLabelText(/^Sondervorauszahlung 2026/), '950')
    arrive()
    expect(
      await section.findByText(
        'Für 2026 rechnet keine Voranmeldung eine Sondervorauszahlung an. Zum Speichern das Feld bitte leeren.',
      ),
    ).toBeTruthy()
    expect(section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/).value).toBe('950')

    // Nor does somebody else's amount take it away, another year's as little as this one's.
    for (const [day, cents] of [
      ['2025-01-01', 70_000],
      ['2026-01-01', 90_000],
    ] as const) {
      serverSays('GET', '/settings/parameters', [
        ...held,
        { ...period('vat_return.special_prepayment_cents', cents, day), id: `theirs-${day}` },
      ])
      await act(() => queries.invalidateQueries({ queryKey: ['parameters'] }))
      expect(section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/).value).toBe(
        '950',
      )
    }

    // Saved, there is nothing left to keep.
    serverSays('POST', '/settings/parameters/together', {}, 201)
    await person.clear(section.getByLabelText(/^Sondervorauszahlung 2026/))
    await person.selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'Ja')
    fireEvent.change(section.getByLabelText('Dauerfristverlängerung gilt ab'), {
      target: { value: '2026-11-10' },
    })
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(section.queryByRole('button', { name: 'Dauerfristverlängerung speichern' })).toBeNull()
    })
    expect(set()).toHaveLength(1)
    cleanup()
    serverSays('GET', '/settings/parameters', handsInNoneNow)

    // Untouched, there is nothing to keep, and no form for a business that hands in none.
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    await returnsRead(2026)
    expect(
      within(region(name)).queryByRole('button', { name: 'Dauerfristverlängerung speichern' }),
    ).toBeNull()
  })

  it('takes the form away again where the amount is given up and leaves nothing to save', async () => {
    itIs('2026-11-10')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', handsInNoneNow)
    quarterHandedIn()

    let arrive = () => {}

    late.set(
      'GET /vat-returns?year=2026',
      new Promise((resolve) => {
        arrive = resolve
      }),
    )
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await person.type(await section.findByLabelText(/^Sondervorauszahlung 2026/), '950')
    arrive()
    await section.findByText(/Zum Speichern das Feld bitte leeren\./)
    await person.clear(section.getByLabelText(/^Sondervorauszahlung 2026/))
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    expect(section.queryByLabelText('Dauerfristverlängerung')).toBeNull()
    expect(calls.filter(({ method }) => method !== 'GET')).toEqual([])
  })

  it('keeps the form with what was chosen where the server refuses it', async () => {
    itIs('2026-11-10')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', handsInNoneNow)
    serverSays('POST', '/settings/parameters/together', { message: 'Das geht so nicht.' }, 409)
    quarterHandedIn()

    let arrive = () => {}

    late.set(
      'GET /vat-returns?year=2026',
      new Promise((resolve) => {
        arrive = resolve
      }),
    )
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await person.type(await section.findByLabelText(/^Sondervorauszahlung 2026/), '950')
    arrive()
    await section.findByText(/Zum Speichern das Feld bitte leeren\./)
    await person.clear(section.getByLabelText(/^Sondervorauszahlung 2026/))
    await person.selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'yes')

    const choice = section.getByLabelText<HTMLSelectElement>('Dauerfristverlängerung')
    const readAnew = () => calls.filter(({ path }) => path === '/settings/parameters').length
    const before = readAnew()
    let through = () => {}

    late.set(
      'GET /settings/parameters',
      new Promise((resolve) => {
        through = resolve
      }),
    )
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    await waitFor(() => {
      expect(readAnew()).toBeGreaterThan(before)
    })
    // Free again only once everything a refusal sets off is through.
    expect(choice.disabled).toBe(true)
    through()

    expect(await section.findByText('Das geht so nicht.')).toBeTruthy()
    await waitFor(() => {
      expect(choice.disabled).toBe(false)
    })
    expect(choice.value).toBe('yes')
  })

  it('does not call one missing where no return of the year would set it off', async () => {
    itIs('2026-08-01')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 1, '2026-07-01'), validUntil: '2026-08-14' },
      period('vat_return.months', 3, '2026-08-15'),
      { ...period('vat_return.extension', 1, '2026-07-01'), validUntil: '2026-08-14' },
      period('vat_return.extension', 0, '2026-08-15'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    await returnsRead(2026)

    const section = within(region(name))

    expect(
      section.getByText(
        /^Jeden Monat, ab dem 01\.07\.2026\. Mit Dauerfristverlängerung\. Ab dem 15\.08\.2026 ohne Dauerfristverlängerung\.$/,
      ),
    ).toBeTruthy()
    expect(section.queryByLabelText(/^Sondervorauszahlung/)).toBeNull()
  })

  it('names the amount of a year of quarters to whoever only reads it', async () => {
    signedInAs('office')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 3),
      period('vat_return.extension', 1),
      period('vat_return.special_prepayment_cents', 90_000),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    expect(
      within(region(name)).getByText(
        /^Jedes Quartal, ab dem 01\.01\.2026\. Mit Dauerfristverlängerung, Sondervorauszahlung 2026: 900,00\s€\.$/,
      ),
    ).toBeTruthy()
  })

  it('names it without the extension too, which was given up, ended with the months or is off', async () => {
    const months = { ...period('vat_return.months', 1), validUntil: '2026-06-30' }
    const extension = { ...period('vat_return.extension', 1), validUntil: '2026-06-30' }
    const amount = period('vat_return.special_prepayment_cents', 90_000)

    for (const [settings, said] of [
      // The return of June sets it off, and cannot be handed in without it.
      [
        [
          period('vat_return.months', 1),
          extension,
          period('vat_return.extension', 0, '2026-07-01'),
        ],
        /^Jeden Monat, ab dem 01\.01\.2026\. Ohne Dauerfristverlängerung\. Sondervorauszahlung 2026: noch nicht eingetragen\.$/,
      ],
      [
        [
          period('vat_return.months', 1),
          extension,
          period('vat_return.extension', 0, '2026-07-01'),
          amount,
        ],
        /^Jeden Monat, ab dem 01\.01\.2026\. Ohne Dauerfristverlängerung\. Sondervorauszahlung 2026: 900,00\s€\.$/,
      ],
      // Exempt since July, with the extension never ended.
      [
        [months, period('vat_return.months', 0, '2026-07-01'), period('vat_return.extension', 1)],
        /ab dem 01\.07\.2026\. Sondervorauszahlung 2026: noch nicht eingetragen\.$/,
      ],
      // Entered, and no return sets it off: the form has no field for it.
      [
        [
          { ...period('vat_return.months', 1, '2026-07-01'), validUntil: '2026-08-14' },
          period('vat_return.months', 3, '2026-08-15'),
          { ...period('vat_return.extension', 1, '2026-07-01'), validUntil: '2026-08-14' },
          period('vat_return.extension', 0, '2026-08-15'),
          period('vat_return.special_prepayment_cents', 90_000, '2026-07-01'),
        ],
        /^Jedes Quartal, ab dem 15\.08\.2026\. Ohne Dauerfristverlängerung\. Sondervorauszahlung 2026: 900,00\s€\.$/,
      ],
    ] as const) {
      signedInAs('bookkeeping')
      serverSays('GET', '/settings/parameters', settings)
      render(inQueries(<TaxScreen />))
      await screen.findByRole('region', { name })
      expect(await within(region(name)).findByText(said)).toBeTruthy()
      cleanup()
    }
  })

  it('says nothing by the list of the settings before, once others are saved', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      period('vat_return.extension', 1, '2026-08-01'),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await section.findByText(/noch nicht eingetragen/)
    late.set('GET /vat-returns?year=2026', new Promise(() => {}))
    serverSays('GET', '/settings/parameters', [period('vat_return.months', 1)])
    await person.selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'no')
    await person.click(section.getByRole('button', { name: 'Dauerfristverlängerung speichern' }))
    expect(await section.findByText(/^Jeden Monat.* Ohne Dauerfristverlängerung\.$/)).toBeTruthy()
  })

  it('calls one missing by the returns there are, and only to who may see them', async () => {
    itIs('2026-11-20')
    signedInAs('bookkeeping')
    // By the rhythm alone August would be a month with the extension.
    serverSays('GET', '/settings/parameters', [
      { ...period('vat_return.months', 3), validUntil: '2026-08-14' },
      { ...period('vat_return.months', 1, '2026-08-15'), validUntil: '2026-10-31' },
      period('vat_return.months', 3, '2026-11-01'),
      { ...period('vat_return.extension', 1, '2026-07-01'), validUntil: '2026-08-31' },
      { ...period('vat_return.extension', 0, '2026-09-01'), validUntil: '2026-10-31' },
      period('vat_return.extension', 1, '2026-11-01'),
    ])
    // The list says none is set off; where it cannot be read, nothing is guessed in its place.
    for (const list of [
      quarterHandedIn,
      () => {
        serverSays('GET', '/vat-returns?year=2026', { message: 'Der Server antwortet nicht.' }, 500)
      },
    ]) {
      list()
      render(inQueries(<TaxScreen />))
      await screen.findByRole('region', { name })
      // Not at once and not with the answer either, which this gives the time to arrive.
      await expect(
        within(region(name)).findByText(/noch nicht eingetragen/, {}, { timeout: 200 }),
      ).rejects.toThrow()
      expect(
        within(region(name)).getByText(/ab dem 01\.11\.2026\. Mit Dauerfristverlängerung\.$/),
      ).toBeTruthy()
      cleanup()
    }

    // In a year of months one is missing: told to the bookkeeping, and the office is not
    // even asked for the returns, which it may not see.
    for (const role of ['bookkeeping', 'office'] as const) {
      answers.delete('GET /vat-returns?year=2026')
      calls.length = 0
      signedInAs(role)
      serverSays('GET', '/settings/parameters', [
        period('vat_return.months', 1),
        period('vat_return.extension', 1),
      ])
      render(inQueries(<TaxScreen />))
      await screen.findByRole('region', { name })

      const section = within(region(name))

      if (role === 'bookkeeping') {
        expect(
          await section.findByText(
            /Mit Dauerfristverlängerung, Sondervorauszahlung 2026: noch nicht eingetragen\.$/,
          ),
        ).toBeTruthy()
      } else {
        expect(section.getByText(/Mit Dauerfristverlängerung\.$/)).toBeTruthy()
        expect(calls.some(({ path }) => path.startsWith('/vat-returns'))).toBe(false)
      }

      cleanup()
    }
  })

  it('calls none missing any more once the right to see the returns is gone', async () => {
    signedInAs('bookkeeping')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      period('vat_return.extension', 1),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))

    expect(await section.findByText(/noch nicht eingetragen\.$/)).toBeTruthy()
    // The same person, who is in the office alone by now: the list read before is still there.
    signedInAs('office')
    await act(() => queries.invalidateQueries({ refetchType: 'active' }))
    await waitFor(() => {
      expect(section.queryByText(/noch nicht eingetragen/)).toBeNull()
    })
    expect(section.getByText(/Mit Dauerfristverlängerung\.$/)).toBeTruthy()
  })

  it('begins with last year where only that one has an amount to correct', async () => {
    itIs('2027-01-20')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 3),
      period('vat_return.extension', 1),
      period('vat_return.special_prepayment_cents', 90_000),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))

    expect(section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/).value).toBe(
      '900,00',
    )
    expect(section.queryByLabelText(/^Sondervorauszahlung 2027/)).toBeNull()
  })

  it('does not begin with last year where its amount was set off already', async () => {
    itIs('2027-10-20')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      { ...period('vat_return.extension', 1), validUntil: '2026-12-31' },
      period('vat_return.extension', 0, '2027-01-01'),
      period('vat_return.special_prepayment_cents', 90_000),
    ])

    const last = returnsListed(2026)

    serverSays('GET', '/vat-returns?year=2026', {
      ...last,
      periods: last.periods.map((each) =>
        each.setsOff ? { ...each, state: 'filed', filedOn: '2027-02-10', setOff: true } : each,
      ),
    })
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    await returnsRead(2026)

    const section = within(region(name))

    expect(section.queryByLabelText(/^Sondervorauszahlung/)).toBeNull()
    // Still there to be looked up.
    await userEvent
      .setup()
      .selectOptions(section.getByLabelText('Vorauszahlung für das Jahr'), '2026')
    expect(section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2026/).value).toBe(
      '900,00',
    )
  })

  it('stays at the year typed for when last year is offered too', async () => {
    itIs('2027-01-20')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [period('vat_return.months', 1)])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await person.selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'yes')
    await person.type(section.getByLabelText(/^Sondervorauszahlung 2027/), '900')
    // From last year on, the form would begin with that one.
    fireEvent.change(section.getByLabelText('Dauerfristverlängerung gilt ab'), {
      target: { value: '2026-01-01' },
    })
    expect(section.getByLabelText('Vorauszahlung für das Jahr')).toBeTruthy()
    expect(section.getByLabelText<HTMLInputElement>(/^Sondervorauszahlung 2027/).value).toBe('900')
  })

  it('asks for the one of last year with an extension entered from last year on', async () => {
    itIs('2027-01-20')
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [period('vat_return.months', 1)])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))
    const person = userEvent.setup()

    await person.selectOptions(section.getByLabelText('Dauerfristverlängerung'), 'yes')

    // From this year on, last year had none and takes none.
    const from = section.getByLabelText<HTMLInputElement>('Dauerfristverlängerung gilt ab')

    expect(from.value).toBe('2027-01-01')
    expect(section.getByLabelText(/^Sondervorauszahlung 2027/)).toBeTruthy()
    expect(section.queryByLabelText('Vorauszahlung für das Jahr')).toBeNull()
    fireEvent.change(from, { target: { value: '2026-01-01' } })
    await person.type(section.getByLabelText(/^Sondervorauszahlung 2026/), '900')

    const save = section.getByRole<HTMLButtonElement>('button', {
      name: 'Dauerfristverlängerung speichern',
    })

    await waitFor(() => {
      expect(save.disabled).toBe(false)
    })
    await person.click(save)
    await waitFor(() => {
      expect(set()).toEqual([
        { key: 'vat_return.extension', from: '2026-01-01', value: 1, note: null, over: null },
        {
          key: 'vat_return.special_prepayment_cents',
          from: '2026-01-01',
          value: 90_000,
          note: null,
          over: null,
        },
      ])
    })
  })

  it('names no prepayment for a year in which nothing is returned yet', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1, '2027-01-01'),
      period('vat_return.extension', 1),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })
    expect(
      within(region(name)).getByText(/ab dem 01\.01\.2027\. Mit Dauerfristverlängerung\.$/),
    ).toBeTruthy()
  })

  it('is read by the office, and set by the owner alone', async () => {
    signedInAs('office')
    serverSays('GET', '/settings/parameters', [
      period('vat_return.months', 1),
      period('vat_return.extension', 1),
    ])
    render(inQueries(<TaxScreen />))
    await screen.findByRole('region', { name })

    const section = within(region(name))

    expect(
      section.getByText(/Jeden Monat, ab dem 01\.01\.2026\. Mit Dauerfristverlängerung/),
    ).toBeTruthy()
    expect(section.queryByRole('button')).toBeNull()
  })
})
