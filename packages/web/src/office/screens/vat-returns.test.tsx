import { roles } from '@opengewerk/domain'
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { useMay } from '../../app/queries.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import type { VatReturnsOfYear, VatReturnView } from '../../session/vat-returns.js'
import { csvOf, VatReturnScreen, VatReturnsScreen } from './vat-returns.js'

/**
 * The VAT returns (#342) on the screen: those of a year with where each
 * stands, one of them field by field, and the note that it was handed in.
 */

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useRecord: () => undefined,
  useRecords: () => [],
}))

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useParams: () => ({ period: '2026-09' }),
}))

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
}

let calls: Call[]
let answers: Map<string, { readonly status: number; readonly body: unknown }>

const view: VatReturnView = {
  key: '2026-09',
  label: 'September 2026',
  from: '2026-09-01',
  until: '2026-09-30',
  dueOn: '2026-10-12',
  state: 'open',
  bookedSince: null,
  chart: 'skr03',
  form: {
    name: 'USt 1 A 2026',
    source: 'BMF, Schreiben vom 29.12.2025, Az. 1',
    url: 'https://x.de/',
  },
  smallBusiness: false,
  cashAccounting: false,
  owesAsRecipient: true,
  due: true,
  prepaymentMissing: false,
  prepaymentClosed: false,
  prepaymentLeftOut: null,
  paymentPending: false,
  figures: {
    form: 'USt 1 A 2026',
    lines: [
      {
        line: 13,
        section: 'taxable',
        label: 'Umsätze zum Steuersatz von 19 %',
        baseField: '81',
        baseEuros: 24_560,
        taxField: null,
        taxCents: 466_640,
      },
      {
        line: 15,
        section: 'taxable',
        label: 'Umsätze zum Steuersatz von 0 %',
        baseField: '87',
        baseEuros: 8_900,
        taxField: null,
        taxCents: 0,
      },
      {
        line: 38,
        section: 'input',
        label: 'Vorsteuerbeträge aus Rechnungen',
        baseField: null,
        baseEuros: null,
        taxField: '66',
        taxCents: 231_842,
      },
    ],
    outputTaxCents: 466_640,
    inputTaxCents: 231_842,
    dueCents: 234_798,
    specialPrepaymentCents: 0,
    payableCents: 234_798,
    unplaced: [],
  },
  roundingCents: 13,
  differs: false,
  monthsToClose: [{ year: 2026, month: 9 }],
  filed: null,
}

const year: VatReturnsOfYear = {
  year: 2026,
  chart: 'skr03',
  prepays: false,
  periods: [
    {
      key: '2026-04',
      label: 'April 2026',
      from: '2026-04-01',
      until: '2026-04-30',
      dueOn: '2026-05-11',
      state: 'before',
      filedOn: null,
      payableCents: null,
      setOff: false,
      setsOff: false,
    },
    {
      key: '2026-05',
      label: 'Mai 2026',
      from: '2026-05-01',
      until: '2026-05-31',
      dueOn: '2026-06-10',
      state: 'filed',
      filedOn: '2026-06-09',
      payableCents: -31_822,
      setOff: false,
      setsOff: false,
    },
    {
      key: '2026-08',
      label: 'August 2026',
      from: '2026-08-01',
      until: '2026-08-31',
      dueOn: '2026-09-10',
      state: 'open',
      filedOn: null,
      payableCents: null,
      setOff: false,
      setsOff: false,
    },
    {
      key: '2026-09',
      label: 'September 2026',
      from: '2026-09-01',
      until: '2026-09-30',
      dueOn: '2026-10-12',
      state: 'open',
      filedOn: null,
      payableCents: null,
      setOff: false,
      setsOff: false,
    },
    {
      key: '2026-10',
      label: 'Oktober 2026',
      from: '2026-10-01',
      until: '2026-10-31',
      dueOn: '2026-11-10',
      state: 'running',
      filedOn: null,
      payableCents: null,
      setOff: false,
      setsOff: false,
    },
    {
      key: '2026-11',
      label: 'November 2026',
      from: '2026-11-01',
      until: '2026-11-30',
      dueOn: '2026-12-10',
      state: 'running',
      filedOn: null,
      payableCents: null,
      setOff: false,
      setsOff: false,
    },
  ],
}

function serverSays(method: string, path: string, answer: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body: answer })
}

function signedInAs(rights: readonly string[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'buch@nord.example.de', name: 'Berta Buch' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(['bookkeeping'], { rights: [...rights] })])
}

/** Says when the rights came in: the screen renders with them in the same pass. */
function RightsIn() {
  return useMay('payment.read') ? <span>Rechte da</span> : null
}

function shown(
  screenOf: React.ReactNode,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <QueryClientProvider client={client}>
      <InRouter>{screenOf}</InRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  calls = []
  answers = new Map()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-09T10:00:00Z') })
  signedInAs(['journal.read', 'journal.write'])
  serverSays('GET', '/vat-returns?year=2026', year)
  serverSays('GET', '/vat-returns/2026-09', view)
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : init?.body,
    })

    const answer = answers.get(`${method} ${path}`)

    return Promise.resolve(
      new Response(JSON.stringify(answer?.body ?? {}), { status: answer?.status ?? 404 }),
    )
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const words = (element: Element) => (element.textContent ?? '').replace(/\s+/g, ' ')
const sent = () => calls.filter((call) => call.method === 'POST').map((call) => call.body)

describe('the VAT returns of a year', () => {
  it('say where each stands, and what was paid or came back', async () => {
    shown(<VatReturnsScreen />)
    await screen.findByRole('table')
    expect(screen.getAllByRole('row').slice(1).map(words)).toEqual([
      // Over before the first booking here, so nobody is reminded of it.
      'April 202611.05.2026vor der ersten Buchung',
      'Mai 202610.06.2026-318,22 €Abgegeben',
      // Not handed in, and its day is over.
      'August 202610.09.2026Überfällig',
      'September 202612.10.2026Abzugeben',
      'Oktober 202610.11.2026läuft',
      'November 202610.12.2026kommt noch',
    ])
  })

  it('lead to the setting where the business has none, and to another year', async () => {
    signedInAs(roles.bookkeeping.permissions)
    serverSays('GET', '/vat-returns?year=2025', { year: 2025, chart: 'skr03', periods: [] })
    shown(<VatReturnsScreen />)
    await userEvent.setup().click(await screen.findByRole('button', { name: '2025' }))
    expect(
      (await screen.findByRole('link', { name: 'Einstellungen, Steuern' })).getAttribute('href'),
    ).toBe('/einstellungen/steuern')
  })

  it('are nothing to whoever may not read the journal', async () => {
    signedInAs(['payment.read'])

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    shown(
      <>
        <VatReturnsScreen />
        <RightsIn />
      </>,
      client,
    )
    expect(
      await screen.findByText(/Sehen können sie Inhaber, Buchhaltung und Steuerberater/),
    ).toBeTruthy()
    // The sentence stands before the rights came in. Once they did, the screen has them as
    // well, and whatever they let ask has asked by the time every query rests.
    expect(await screen.findByText('Rechte da')).toBeTruthy()
    await waitFor(() => {
      expect(calls.some((call) => call.path === '/auth/tenants')).toBe(true)
      expect(client.isFetching()).toBe(0)
    })
    expect(calls.some((call) => call.path.startsWith('/vat-returns'))).toBe(false)
  })

  it('are gone from the screen as well, once the right is', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <InRouter>
          <VatReturnsScreen />
        </InRouter>
      </QueryClientProvider>,
    )
    await screen.findByRole('table')
    signedInAs(['payment.read'])
    await act(() =>
      client.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'vat-returns' }),
    )
    expect(
      await screen.findByText(/Sehen können sie Inhaber, Buchhaltung und Steuerberater/),
    ).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })
})

describe('a VAT return', () => {
  it('has its fields as the form has them, with the sums and the note that it is a preview', async () => {
    shown(<VatReturnScreen />)

    const output = within(
      await screen.findByRole('region', { name: 'Umsätze und die Steuer darauf' }),
    )
    const input = within(screen.getByRole('region', { name: 'Abziehbare Vorsteuer' }))

    expect(output.getAllByRole('row').slice(1).map(words)).toEqual([
      '13Umsätze zum Steuersatz von 19 %8124.560 €4.666,40 €',
      // No tax at 0 %, and no field for any.
      '15Umsätze zum Steuersatz von 0 %878.900 €',
    ])
    expect(input.getAllByRole('row').slice(1).map(words)).toEqual([
      '38Vorsteuerbeträge aus Rechnungen662.318,42 €',
    ])
    expect(screen.getByText(/nicht abgabefertig/)).toBeTruthy()
    expect(words(screen.getByRole('region', { name: 'Verbleibende Vorauszahlung' }))).toContain(
      'Kennzahl 832.347,98 €zu zahlen',
    )
    expect(screen.getByText(/0,13\s€ mehr im Journal/)).toBeTruthy()
  })

  it('says what stands in no field, and a difference that rounding does not explain', async () => {
    serverSays('GET', '/vat-returns/2026-09', {
      ...view,
      roundingCents: -5_000,
      differs: true,
      figures: {
        ...(view.figures as object),
        unplaced: [{ label: 'Steuerfreie Umsätze', cents: 12_000 }],
      },
    })
    shown(<VatReturnScreen />)
    expect(await screen.findByText(/Im Journal stehen 50,00\s€ weniger Umsatzsteuer/)).toBeTruthy()
    expect(screen.getByText(/Steuerfreie Umsätze 120,00\s€/)).toBeTruthy()
  })

  it.each([
    [
      'a payment from before',
      { paymentPending: true },
      /Eine Zahlung von früher steht noch nicht im Journal/,
    ],
    [
      'the prepayment',
      { prepaymentMissing: true },
      /rechnet die Sondervorauszahlung an, eingetragen ist noch keine/,
    ],
    [
      'the prepayment that can no longer be entered, also once handed in',
      { prepaymentClosed: true },
      /Nachtragen lässt sie sich nicht mehr/,
    ],
    [
      'the difference',
      { differs: true, roundingCents: -5_000 },
      /Im Journal stehen 50,00\s€ weniger Umsatzsteuer/,
    ],
    [
      'the first booking',
      { bookedSince: '2026-09-14' },
      /Die erste Buchung im Journal ist vom 14\.09\.2026/,
    ],
  ] as const)('puts the note on %s into the file, and no other', async (_, changed, note) => {
    const text = await csvOf(
      { ...view, ...changed },
      view.figures as NonNullable<typeof view.figures>,
    ).text()

    expect(text).toMatch(note)
    expect(text.split('\r\n').filter((row) => row.startsWith('"Hinweis"'))).toHaveLength(1)
  })

  it('puts the amounts without a field into the file, each as a line of its own', async () => {
    const figures = view.figures as NonNullable<typeof view.figures>
    const rows = (
      await csvOf(view, {
        ...figures,
        unplaced: [
          { label: 'Steuerfreie Umsätze', cents: 12_000 },
          { label: 'Nicht steuerbare Umsätze', cents: 3_050 },
        ],
      }).text()
    )
      .replaceAll('\u00a0', ' ')
      .split('\r\n')

    expect(rows).toContain(
      '"Hinweis";"";"Ohne Kennzahl, bitte einer Zeile zuordnen: Steuerfreie Umsätze 120,00 €.";""',
    )
    expect(rows).toContain(
      '"Hinweis";"";"Ohne Kennzahl, bitte einer Zeile zuordnen: Nicht steuerbare Umsätze 30,50 €.";""',
    )
  })

  it('puts no note into the file where the screen shows none', async () => {
    expect(
      await csvOf(view, view.figures as NonNullable<typeof view.figures>).text(),
    ).not.toContain('Hinweis')
  })

  it('says where a payment from before the journal may be missing in it', async () => {
    serverSays('GET', '/vat-returns/2026-09', { ...view, paymentPending: true })
    shown(<VatReturnScreen />)
    expect(
      await screen.findByText(
        /Zahlung von früher steht noch nicht im Journal.*nichts\s+übertragen/s,
      ),
    ).toBeTruthy()
    // The server would not take it either.
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Abgabe vermerken' }).disabled,
    ).toBe(true)
  })

  it('says where it should set a special prepayment off that nobody entered', async () => {
    serverSays('GET', '/vat-returns/2026-09', { ...view, prepaymentMissing: true })
    shown(<VatReturnScreen />)
    expect(
      (await screen.findByRole<HTMLButtonElement>('button', { name: 'Abgabe vermerken' })).disabled,
    ).toBe(true)
    expect(
      await screen.findByText(
        /rechnet die Sondervorauszahlung für 2026 an, eingetragen ist noch keine/,
      ),
    ).toBeTruthy()
  })

  it('is handed in without the special prepayment where it can no longer be entered', async () => {
    serverSays('GET', '/vat-returns/2026-09', {
      ...view,
      prepaymentMissing: true,
      prepaymentClosed: true,
    })
    shown(<VatReturnScreen />)
    expect(await screen.findByText(/lässt sie sich nicht mehr nachtragen/)).toBeTruthy()
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Abgabe vermerken' }).disabled,
    ).toBe(false)
  })

  it('offers no filing of a period the business returns no return for', async () => {
    serverSays('GET', '/vat-returns/2026-09', { ...view, due: false })
    shown(<VatReturnScreen />)
    expect(
      (await screen.findByRole<HTMLButtonElement>('button', { name: 'Abgabe vermerken' })).disabled,
    ).toBe(true)
  })

  it('says where a return handed in leaves out the special prepayment it sets off by now', async () => {
    serverSays('GET', '/vat-returns/2026-09', {
      ...view,
      state: 'filed',
      filed: { on: '2026-10-10', by: null, at: '2026-10-10T09:00:00.000Z' },
      prepaymentLeftOut: { cents: 90_000 },
    })
    shown(<VatReturnScreen />)
    // The whole sentence, so that no part of the way can go missing.
    expect(
      await screen.findByText(
        'Vermerkt ist diese Voranmeldung ohne die Sondervorauszahlung von 900,00 €, die sie nach den heutigen Einstellungen anrechnet. Bitte in ELSTER mit einer berichtigten Voranmeldung nachholen, Kennzahl 39.',
      ),
    ).toBeTruthy()
    expect(
      (
        await csvOf(
          { ...view, prepaymentLeftOut: { cents: 90_000 } },
          view.figures as NonNullable<typeof view.figures>,
        ).text()
      ).replaceAll('\u00a0', ' '),
    ).toContain(
      'Vermerkt ohne die Sondervorauszahlung von 900,00 €, die sie nach den heutigen Einstellungen anrechnet: bitte in ELSTER mit einer berichtigten Voranmeldung nachholen, Kennzahl 39.',
    )
  })

  it('says so as well where nobody entered the special prepayment it sets off by now', async () => {
    serverSays('GET', '/vat-returns/2026-09', {
      ...view,
      state: 'filed',
      filed: { on: '2026-10-10', by: null, at: '2026-10-10T09:00:00.000Z' },
      prepaymentLeftOut: { cents: null },
    })
    shown(<VatReturnScreen />)
    expect(
      await screen.findByText(
        'Vermerkt ist diese Voranmeldung ohne die Sondervorauszahlung, die sie nach den heutigen Einstellungen anrechnet, und eingetragen ist noch keine. Bitte unter „Einstellungen“, „Steuern“ eintragen und dann in ELSTER mit einer berichtigten Voranmeldung nachholen, Kennzahl 39.',
      ),
    ).toBeTruthy()
    expect(
      await csvOf(
        { ...view, prepaymentLeftOut: { cents: null } },
        view.figures as NonNullable<typeof view.figures>,
      ).text(),
    ).toContain(
      'Vermerkt ohne die Sondervorauszahlung, die sie nach den heutigen Einstellungen anrechnet, und eingetragen ist noch keine: bitte unter Einstellungen, Steuern eintragen und dann in ELSTER mit einer berichtigten Voranmeldung nachholen, Kennzahl 39.',
    )
  })

  it('keeps saying so once it is handed in without it', async () => {
    serverSays('GET', '/vat-returns/2026-09', {
      ...view,
      state: 'filed',
      filed: { on: '2026-10-10', by: null, at: '2026-10-10T09:00:00.000Z' },
      prepaymentClosed: true,
    })
    shown(<VatReturnScreen />)
    expect(
      await screen.findByText(
        'Diese Voranmeldung rechnet die Sondervorauszahlung für 2026 an. Eingetragen ist keine, und weil schon ein späterer Wert eingetragen ist, lässt sie sich nicht mehr nachtragen. Die Werte hier rechnen ohne sie; bitte in ELSTER selbst in Kennzahl 39 eintragen.',
      ),
    ).toBeTruthy()
  })

  it('is handed in with what the screen showed, and on a day after its period', async () => {
    const filed = {
      ...view,
      state: 'filed',
      monthsToClose: [],
      filed: { on: '2026-10-08', by: null, at: '2026-10-09T10:00:00.000Z' },
    }

    serverSays('POST', '/vat-returns/2026-09/filing', filed)
    shown(<VatReturnScreen />)

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Abgabe vermerken' }))

    const dialog = within(await screen.findByRole('dialog'))
    const on = dialog.getByLabelText(/^Abgegeben am/)

    // Read afresh after, it is handed in there as well.
    serverSays('GET', '/vat-returns/2026-09', filed)

    const keep = dialog.getByRole('button', { name: 'Vermerken und festschreiben' })

    await person.clear(on)
    await person.type(on, '2026-09-30')
    await person.click(keep)
    expect(dialog.getByRole('alert').textContent).toContain('nach dem 30.09.2026')
    expect(sent()).toEqual([])
    await person.clear(on)
    await person.type(on, '2026-10-08')
    await person.click(keep)
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(sent()).toEqual([{ filedOn: '2026-10-08', figures: view.figures }])
    expect(screen.getByText(/abgegeben am 08\.10\.2026/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Abgabe vermerken' })).toBeNull()
  })

  it('stays open with the sentence of the server, and shows the figures afresh', async () => {
    const changed = {
      ...view,
      figures: { ...(view.figures as object), payableCents: 999_900 },
    }

    serverSays(
      'POST',
      '/vat-returns/2026-09/filing',
      { message: 'Inzwischen ist in diesen Zeitraum etwas gebucht worden.' },
      409,
    )
    shown(<VatReturnScreen />)

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Abgabe vermerken' }))

    const dialog = within(await screen.findByRole('dialog'))

    serverSays('GET', '/vat-returns/2026-09', changed)
    await person.click(dialog.getByRole('button', { name: 'Vermerken und festschreiben' }))
    expect((await dialog.findByRole('alert')).textContent).toContain('etwas gebucht')
    // The page behind has the new ones. What was carried over is what the dialog still says.
    expect(await screen.findAllByText(/9\.999,00/)).not.toHaveLength(0)
    expect(dialog.queryByText(/9\.999,00/)).toBeNull()
    await person.click(dialog.getByRole('button', { name: 'Vermerken und festschreiben' }))
    await waitFor(() => {
      expect(sent()).toHaveLength(2)
    })
    expect(sent()[1]).toMatchObject({ figures: view.figures })
  })

  it('shows no figures from before once they could not be read afresh', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <InRouter>
          <VatReturnScreen />
        </InRouter>
      </QueryClientProvider>,
    )
    await screen.findByRole('button', { name: 'Als CSV speichern' })
    expect(screen.getByText('Umsätze zum Steuersatz von 19 %')).toBeTruthy()
    serverSays('GET', '/vat-returns/2026-09', { message: 'Der Server antwortet nicht.' }, 500)
    await act(() => client.invalidateQueries({ queryKey: ['vat-returns'] }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Als CSV speichern' })).toBeNull()
    })
    expect(screen.queryByRole('button', { name: 'Abgabe vermerken' })).toBeNull()
    // The figures go with the buttons, not only the buttons.
    expect(screen.queryByText('Umsätze zum Steuersatz von 19 %')).toBeNull()
  })

  it('reads nothing afresh when the window comes back, also where the figures are stale', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 0 } } })
    const read = () =>
      calls.filter((call) => call.path === '/vat-returns/2026-09' && call.method === 'GET').length

    render(
      <QueryClientProvider client={client}>
        <InRouter>
          <VatReturnScreen />
        </InRouter>
      </QueryClientProvider>,
    )
    await screen.findByRole('button', { name: 'Abgabe vermerken' })
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(read()).toBe(1)
    focusManager.setFocused(undefined)
  })

  it('keeps the figures while somebody is in ELSTER, and reads them afresh when opened again', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } })
    const read = () =>
      calls.filter((call) => call.path === '/vat-returns/2026-09' && call.method === 'GET').length
    const opened = () =>
      render(
        <QueryClientProvider client={client}>
          <InRouter>
            <VatReturnScreen />
          </InRouter>
        </QueryClientProvider>,
      )
    const { unmount } = opened()

    await screen.findByRole('button', { name: 'Abgabe vermerken' })
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(read()).toBe(1)
    unmount()
    await new Promise((resolve) => setTimeout(resolve, 10))
    serverSays('GET', '/vat-returns/2026-09', {
      ...view,
      figures: { ...(view.figures as object), payableCents: 999_900 },
    })
    opened()
    // None of the ones from before to carry over meanwhile: what comes first is the new one.
    await screen.findByRole('button', { name: 'Abgabe vermerken' })
    expect(screen.getAllByText(/9\.999,00/)).not.toHaveLength(0)
    expect(read()).toBe(2)
    focusManager.setFocused(undefined)
  })

  it.each([
    ['by whoever may not close a month', { rights: ['journal.read'], change: {} }],
    [
      'while its months still run',
      { rights: ['journal.read', 'journal.write'], change: { state: 'running' as const } },
    ],
    [
      'by a small business that owes nothing itself',
      {
        rights: ['journal.read', 'journal.write'],
        change: { smallBusiness: true, owesAsRecipient: false },
      },
    ],
  ])('is not handed in %s', async (_, { rights, change }) => {
    signedInAs(rights)
    serverSays('GET', '/vat-returns/2026-09', { ...view, ...change })
    shown(<VatReturnScreen />)
    await screen.findByRole('heading', { name: 'September 2026' })
    expect(screen.queryByRole('button', { name: 'Abgabe vermerken' })).toBeNull()
  })

  it('says where the journal begins after it or within it, and still takes a return of nothing', async () => {
    serverSays('GET', '/vat-returns/2026-09', {
      ...view,
      state: 'before',
      bookedSince: '2026-10-05',
      figures: {
        form: 'USt 1 A 2026',
        lines: [],
        outputTaxCents: 0,
        inputTaxCents: 0,
        dueCents: 0,
        specialPrepaymentCents: 0,
        payableCents: 0,
        unplaced: [],
      },
    })

    const { unmount } = shown(<VatReturnScreen />)

    expect(await screen.findByText(/kommt aus der bisherigen Buchhaltung/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Abgabe vermerken' })).toBeTruthy()
    unmount()
    serverSays('GET', '/vat-returns/2026-09', { ...view, bookedSince: '2026-09-14' })
    shown(<VatReturnScreen />)
    expect(await screen.findByText(/erste Buchung im Journal ist vom 14\.09\.2026/)).toBeTruthy()
  })

  it('leads to the settings only whoever may see them (#326)', async () => {
    serverSays('GET', '/vat-returns?year=2026', { year: 2026, chart: 'skr03', periods: [] })
    signedInAs(roles.tax_adviser.permissions)

    const { unmount } = shown(<VatReturnsScreen />)

    expect(await screen.findByText(/Einstellungen, Steuern/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Einstellungen, Steuern' })).toBeNull()
    unmount()
    signedInAs(roles.bookkeeping.permissions)
    shown(<VatReturnsScreen />)
    expect(await screen.findByRole('link', { name: 'Einstellungen, Steuern' })).toBeTruthy()
  })

  it('tells a small business that it returns none, but for tax it owes itself', async () => {
    serverSays('GET', '/vat-returns/2026-09', {
      ...view,
      smallBusiness: true,
      owesAsRecipient: false,
    })

    const { unmount } = shown(<VatReturnScreen />)

    expect(await screen.findByText(/gibt keine Voranmeldung ab/)).toBeTruthy()
    expect(screen.queryByText(/Kennzahl 83/)).toBeNull()
    unmount()
    serverSays('GET', '/vat-returns/2026-09', { ...view, smallBusiness: true })
    shown(<VatReturnScreen />)
    expect(await screen.findByText(/dafür ist eine abzugeben/)).toBeTruthy()
    expect(screen.getByText(/Kennzahl 83/)).toBeTruthy()
  })

  it('goes out as a file with a field to a line, said to be a preview', async () => {
    if (view.figures === null) {
      throw new Error('The return has figures.')
    }

    const bytes = new Uint8Array(await csvOf(view, view.figures).arrayBuffer())
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)

    // The mark a table program knows UTF-8 by.
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(text.slice(1).trimEnd().split('\r\n')).toEqual([
      '"Umsatzsteuer-Voranmeldung September 2026";"USt 1 A 2026";"Vorschau, nicht abgabefertig"',
      '"Zeile";"Kennzahl";"Bezeichnung";"Betrag in Euro"',
      '"13";"81";"Umsätze zum Steuersatz von 19 %";"24560"',
      '"13";"";"Steuer: Umsätze zum Steuersatz von 19 %";"4666,40"',
      '"15";"87";"Umsätze zum Steuersatz von 0 %";"8900"',
      '"38";"66";"Vorsteuerbeträge aus Rechnungen";"2318,42"',
      '"50";"83";"Verbleibende Umsatzsteuer-Vorauszahlung";"2347,98"',
    ])
  })
})
