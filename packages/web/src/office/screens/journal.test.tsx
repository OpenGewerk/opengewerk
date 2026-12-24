import { roles } from '@opengewerk/domain'
import { today } from '@opengewerk/platform-web/format'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import type { JournalView } from '../../session/journal.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { JournalScreen } from './journal.js'

/**
 * The journal of a business (#321) on its screen: the bookings of a month
 * with their lines, an opening booking, the reversal of one and closing a
 * month, and nothing to press without the right to book.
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

function signedInAs(rights?: readonly string[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'chefin@nord.example.de', name: 'Christa Chefin' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [
    aTenantChoice(['owner'], rights === undefined ? {} : { rights: [...rights] }),
  ])
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  render(
    <QueryClientProvider client={client}>
      <InRouter>
        <JournalScreen />
      </InRouter>
    </QueryClientProvider>,
  )
}

/**
 * A fixed day in the middle of a month, so that the suite does not cross
 * midnight or a month while it runs: only the clock of `Date`, the timers stay
 * real for the events of the screen.
 */
const fixed = new Date('2026-11-15T10:00:00Z')

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useRecords: (entity: string) =>
    entity === 'customers' ? [{ id: 'c-1', name: 'Berg, Familie' }] : [],
}))

/** The month of today, the one before and their paths, as the screen asks them. */
const now = today(fixed)
const thisMonth = { year: Number(now.slice(0, 4)), month: Number(now.slice(5, 7)) }
const lastMonth =
  thisMonth.month === 1
    ? { year: thisMonth.year - 1, month: 12 }
    : { year: thisMonth.year, month: thisMonth.month - 1 }
const pathOf = (month: { year: number; month: number }) =>
  `/journal?year=${String(month.year)}&month=${String(month.month)}`
const labelOf = (month: { year: number; month: number }) =>
  `${new Date(Date.UTC(month.year, month.month - 1, 1)).toLocaleDateString('de-DE', {
    month: 'long',
    timeZone: 'UTC',
  })} ${String(month.year)}`

function monthView(
  month: { year: number; month: number },
  over: Partial<JournalView> = {},
): JournalView {
  const day = `${String(month.year)}-${String(month.month).padStart(2, '0')}-01`

  return {
    chart: 'skr03',
    period: { ...month, label: labelOf(month) },
    closed: false,
    closedAt: null,
    months: [],
    entries: [
      {
        id: 'e-1',
        number: 1,
        year: month.year,
        kind: 'opening',
        kindLabel: 'Eröffnungsbuchung',
        bookedOn: day,
        documentDate: day,
        text: 'Saldovortrag Bank',
        customerId: null,
        customerName: null,
        reverses: null,
        reversedBy: null,
        lines: [
          {
            account: '1200',
            side: 'debit',
            sideLabel: 'Soll',
            amountCents: 1_250_000,
            taxKey: null,
            name: 'Bank',
          },
          {
            account: '9000',
            side: 'credit',
            sideLabel: 'Haben',
            amountCents: 1_250_000,
            taxKey: null,
            name: 'Saldenvorträge, Sachkonten',
          },
        ],
      },
      {
        id: 'e-2',
        number: 2,
        year: month.year,
        kind: 'opening',
        kindLabel: 'Eröffnungsbuchung',
        bookedOn: day,
        documentDate: day,
        text: 'Saldovortrag Kasse',
        customerId: null,
        customerName: null,
        reverses: null,
        reversedBy: { year: month.year, number: 3 },
        lines: [
          {
            account: '1000',
            side: 'debit',
            sideLabel: 'Soll',
            amountCents: 35_000,
            taxKey: null,
            name: 'Kasse',
          },
          {
            account: '9000',
            side: 'credit',
            sideLabel: 'Haben',
            amountCents: 35_000,
            taxKey: null,
            name: 'Saldenvorträge, Sachkonten',
          },
        ],
      },
    ],
    ...over,
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: fixed })
  calls = []
  answers = new Map()
  serverSays('GET', pathOf(thisMonth), monthView(thisMonth))
  serverSays('GET', pathOf(lastMonth), monthView(lastMonth))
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
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the journal', () => {
  it('shows the bookings of the month with their lines, and what is reversed', async () => {
    signedInAs()
    mount()

    const table = await screen.findByRole('table', { name: `Buchungen im ${labelOf(thisMonth)}` })

    expect(within(table).getByText('Saldovortrag Bank')).toBeTruthy()
    expect(within(table).getAllByText('12.500,00 €')).toHaveLength(2)
    expect(within(table).getAllByText('Saldenvorträge, Sachkonten')).toHaveLength(2)
    expect(within(table).getByText('Storniert mit 3')).toBeTruthy()
    // Only the booking that is not reversed yet offers its reversal.
    expect(within(table).getAllByRole('button', { name: 'Stornieren' })).toHaveLength(1)
  })

  it('offers nothing to book, reverse or close without the right to book', async () => {
    signedInAs([...roles.office.permissions, 'journal.read'])
    mount()

    await screen.findByRole('table', { name: `Buchungen im ${labelOf(thisMonth)}` })
    await userEvent.click(screen.getByRole('button', { name: labelOf(lastMonth) }))
    await screen.findByRole('table', { name: `Buchungen im ${labelOf(lastMonth)}` })

    expect(screen.queryByRole('button', { name: 'Eröffnungsbuchung' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stornieren' })).toBeNull()
    expect(screen.queryByRole('button', { name: `${labelOf(lastMonth)} festschreiben` })).toBeNull()
  })

  it('shows the customer an opening booking is about (#1291)', async () => {
    signedInAs()
    serverSays(
      'GET',
      pathOf(thisMonth),
      monthView(thisMonth, {
        entries: monthView(thisMonth).entries.map((entry) =>
          entry.id === 'e-1'
            ? { ...entry, customerId: 'c-1', customerName: 'Berg, Familie' }
            : entry,
        ),
      }),
    )
    mount()

    // At the one that names him, and not at the other.
    const named = await screen.findByText(/Eröffnungsbuchung, Berg, Familie/)
    const entry = named.closest('tr, li')

    expect(entry?.textContent).toContain('Saldovortrag Bank')
    expect(screen.getAllByText(/Berg, Familie/)).toHaveLength(1)
  })

  it('sends an opening booking with its lines in cents, and shows the month it went into', async () => {
    signedInAs()

    // Into last month, while the screen shows this one.
    const firstOfLastMonth = `${String(lastMonth.year)}-${String(lastMonth.month).padStart(2, '0')}-01`

    serverSays('POST', '/journal/opening', monthView(lastMonth))
    mount()

    await screen.findByRole('table', { name: `Buchungen im ${labelOf(thisMonth)}` })
    await userEvent.click(await screen.findByRole('button', { name: 'Eröffnungsbuchung' }))

    const dialog = await screen.findByRole('dialog', { name: 'Eröffnungsbuchung' })
    const day = within(dialog).getByLabelText(/^Buchungsdatum/)

    await userEvent.clear(day)
    await userEvent.type(day, firstOfLastMonth)
    await userEvent.type(within(dialog).getByLabelText(/^Text/), 'Saldovortrag Bank')

    const [first, second] = within(dialog).getAllByRole('group', { name: /Zeile/ })

    await userEvent.type(within(first!).getByLabelText('Konto'), '1200')
    await userEvent.type(within(first!).getByLabelText(/Betrag/), '12.500,00')
    await userEvent.type(within(second!).getByLabelText(/Betrag/), '12.500,00')

    expect(within(dialog).getByText('Soll 12.500,00 € · Haben 12.500,00 €')).toBeTruthy()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Buchen' }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Eröffnungsbuchung' })).toBeNull()
    })
    expect(
      await screen.findByRole('table', { name: `Buchungen im ${labelOf(lastMonth)}` }),
    ).toBeTruthy()
    expect(calls.find((call) => call.method === 'POST')).toEqual({
      path: '/journal/opening',
      method: 'POST',
      body: {
        chart: 'skr03',
        bookedOn: firstOfLastMonth,
        text: 'Saldovortrag Bank',
        lines: [
          { account: '1200', side: 'debit', amountCents: 1_250_000 },
          { account: '9000', side: 'credit', amountCents: 1_250_000 },
        ],
      },
    })
  })

  it('books by hand against any account, and takes such a booking back (#341)', async () => {
    const day = `${String(thisMonth.year)}-${String(thisMonth.month).padStart(2, '0')}-01`
    const path = `/journal?year=${String(thisMonth.year)}&month=${String(thisMonth.month)}`
    const booked = monthView(thisMonth, {
      entries: [
        {
          ...monthView(thisMonth).entries[0]!,
          id: 'm-1',
          kind: 'manual',
          kindLabel: 'Buchung von Hand',
        },
      ],
    })
    const cancelled = {
      ...booked,
      entries: booked.entries.map((entry) => ({
        ...entry,
        reversedBy: { year: thisMonth.year, number: 8 },
      })),
    }

    signedInAs()
    serverSays('POST', '/journal/manual', booked)
    serverSays('GET', path, monthView(thisMonth, { entries: [] }))
    mount()
    await userEvent.click(await screen.findByRole('button', { name: 'Buchung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Buchung von Hand' })
    const on = within(dialog).getByLabelText(/^Buchungsdatum/)
    const [debit, credit] = within(dialog).getAllByRole('group', { name: /Zeile/ })

    await userEvent.clear(on)
    await userEvent.type(on, day)
    await userEvent.type(within(dialog).getByLabelText(/^Text/), 'Löhne')
    await userEvent.type(within(debit!).getByLabelText('Konto'), '4120')
    await userEvent.type(within(debit!).getByLabelText(/Betrag/), '2.500')
    await userEvent.type(within(credit!).getByLabelText('Konto'), '1200')
    await userEvent.type(within(credit!).getByLabelText(/Betrag/), '2.500')
    expect(screen.queryByRole('button', { name: 'Stornieren' })).toBeNull()
    serverSays('GET', path, booked)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Buchen' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(calls.find((call) => call.method === 'POST')).toEqual({
      path: '/journal/manual',
      method: 'POST',
      body: {
        chart: 'skr03',
        bookedOn: day,
        text: 'Löhne',
        lines: [
          { account: '4120', side: 'debit', amountCents: 250_000 },
          { account: '1200', side: 'credit', amountCents: 250_000 },
        ],
      },
    })

    serverSays('POST', '/journal/m-1/reversal', cancelled)
    await userEvent.click(await screen.findByRole('button', { name: 'Stornieren' }))
    serverSays('GET', path, cancelled)

    const reversing = within(await screen.findByRole('dialog', { name: 'Buchung stornieren' }))
    // Another day than the booking's, and that one goes out.
    const other = day.replace(/-01$/, '-02')

    expect(other).not.toBe(day)
    fireEvent.change(reversing.getByLabelText(/Buchungsdatum/), { target: { value: other } })
    await userEvent.click(reversing.getByRole('button', { name: 'Stornieren' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
        '/journal/manual',
        '/journal/m-1/reversal',
      ])
    })
    expect(calls.filter((call) => call.method === 'POST')[1]?.body).toEqual({ bookedOn: other })
    expect(await screen.findByText('Storniert mit 8')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Stornieren' })).toBeNull()
  })

  it('keeps the dialog open with the sentence of the server when it refuses', async () => {
    signedInAs()
    serverSays(
      'POST',
      '/journal/opening',
      { message: 'Soll und Haben einer Buchung sind nicht gleich.' },
      400,
    )
    mount()

    await userEvent.click(await screen.findByRole('button', { name: 'Eröffnungsbuchung' }))

    const dialog = await screen.findByRole('dialog', { name: 'Eröffnungsbuchung' })
    const [first, second] = within(dialog).getAllByRole('group', { name: /Zeile/ })

    await userEvent.type(within(dialog).getByLabelText(/^Text/), 'Bank')
    await userEvent.type(within(first!).getByLabelText('Konto'), '1200')
    await userEvent.type(within(first!).getByLabelText(/Betrag/), '100')
    await userEvent.type(within(second!).getByLabelText(/Betrag/), '99')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Buchen' }))

    expect(await within(dialog).findByRole('alert')).toHaveProperty(
      'textContent',
      'Soll und Haben einer Buchung sind nicht gleich.',
    )
  })

  it('reverses a booking on the day given', async () => {
    signedInAs()
    serverSays('POST', '/journal/e-1/reversal', monthView(thisMonth))
    mount()

    await userEvent.click(await screen.findByRole('button', { name: 'Stornieren' }))

    const dialog = await screen.findByRole('dialog', { name: 'Buchung stornieren' })

    expect(
      within(dialog).getByText(/Buchung 1 vom .*Saldovortrag Bank, 12\.500,00 €\./),
    ).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stornieren' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')).toEqual({
        path: '/journal/e-1/reversal',
        method: 'POST',
        body: { bookedOn: now },
      })
    })
  })

  it('closes a month that is over after asking, and not the running one', async () => {
    signedInAs()
    serverSays(
      'POST',
      '/journal/periods',
      monthView(lastMonth, { closed: true, closedAt: '2026-11-29T10:00:00Z' }),
    )
    mount()

    await screen.findByRole('table', { name: `Buchungen im ${labelOf(thisMonth)}` })
    expect(screen.queryByRole('button', { name: `${labelOf(thisMonth)} festschreiben` })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: labelOf(lastMonth) }))
    await userEvent.click(
      await screen.findByRole('button', { name: `${labelOf(lastMonth)} festschreiben` }),
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Festschreiben' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')).toEqual({
        path: '/journal/periods',
        method: 'POST',
        body: lastMonth,
      })
    })
  })

  it('reverses a booking of a closed month as well, into an open one', async () => {
    signedInAs()
    serverSays(
      'GET',
      pathOf(lastMonth),
      monthView(lastMonth, { closed: true, closedAt: '2026-11-02T10:00:00Z' }),
    )
    serverSays('POST', '/journal/e-1/reversal', monthView(thisMonth))
    mount()

    await userEvent.click(await screen.findByRole('button', { name: labelOf(lastMonth) }))

    const table = await screen.findByRole('table', { name: `Buchungen im ${labelOf(lastMonth)}` })

    await userEvent.click(within(table).getByRole('button', { name: 'Stornieren' }))

    const dialog = await screen.findByRole('dialog', { name: 'Buchung stornieren' })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Stornieren' }))

    // Into today's month, and the screen follows it there.
    expect(
      await screen.findByRole('table', { name: `Buchungen im ${labelOf(thisMonth)}` }),
    ).toBeTruthy()
    expect(calls.find((call) => call.method === 'POST')).toEqual({
      path: '/journal/e-1/reversal',
      method: 'POST',
      body: { bookedOn: now },
    })
  })

  it('cannot be closed while it sends, so that its answer lands in no other dialog', async () => {
    signedInAs()

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(JSON.stringify(monthView(thisMonth)), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            }
          })
        : answered(path, init),
    )
    mount()

    await userEvent.click(await screen.findByRole('button', { name: 'Stornieren' }))

    const dialog = await screen.findByRole('dialog', { name: 'Buchung stornieren' })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Stornieren' }))
    await waitFor(() => {
      expect(land).toBeDefined()
    })

    const cancel = within(dialog).getByRole('button', { name: 'Abbrechen' })

    expect(cancel).toHaveProperty('disabled', true)
    // What is shown is what went out: the day cannot change while it sends.
    // A browser locks every field in a disabled fieldset; jsdom does not tell.
    expect(
      within(dialog)
        .getByLabelText(/^Buchungsdatum/)
        .closest('fieldset')?.disabled,
    ).toBe(true)
    await userEvent.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'Buchung stornieren' })).toBeTruthy()

    land?.()
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Buchung stornieren' })).toBeNull()
    })
  })

  it('cannot be closed by Escape while it closes a month', async () => {
    signedInAs()

    const answered = globalThis.fetch
    let land: (() => void) | undefined

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Promise<Response>((resolve) => {
            land = () => {
              resolve(
                new Response(
                  JSON.stringify(
                    monthView(lastMonth, { closed: true, closedAt: '2026-11-29T10:00:00Z' }),
                  ),
                  { status: 200, headers: { 'Content-Type': 'application/json' } },
                ),
              )
            }
          })
        : answered(path, init),
    )
    mount()

    await userEvent.click(await screen.findByRole('button', { name: labelOf(lastMonth) }))
    await userEvent.click(
      await screen.findByRole('button', { name: `${labelOf(lastMonth)} festschreiben` }),
    )

    const title = `${labelOf(lastMonth)} festschreiben`
    const dialog = await screen.findByRole('alertdialog', { name: title })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Festschreiben' }))
    await waitFor(() => {
      expect(land).toBeDefined()
    })

    expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toHaveProperty(
      'disabled',
      true,
    )
    await userEvent.keyboard('{Escape}')
    expect(screen.getByRole('alertdialog', { name: title })).toBeTruthy()

    land?.()
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog', { name: title })).toBeNull()
    })
  })

  it('shows a month as closed once the server took it, though reading it again fails', async () => {
    signedInAs()
    serverSays(
      'POST',
      '/journal/periods',
      monthView(lastMonth, { closed: true, closedAt: '2026-11-29T10:00:00Z' }),
    )
    mount()

    await userEvent.click(await screen.findByRole('button', { name: labelOf(lastMonth) }))
    await userEvent.click(
      await screen.findByRole('button', { name: `${labelOf(lastMonth)} festschreiben` }),
    )
    serverSays('GET', pathOf(lastMonth), { message: 'Gerade nicht erreichbar.' }, 503)
    await userEvent.click(await screen.findByRole('button', { name: 'Festschreiben' }))

    expect(await screen.findByText(/Festgeschrieben am/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: `${labelOf(lastMonth)} festschreiben` })).toBeNull()
  })

  it('marks a booking of an earlier month as reversed, though reading that month again fails', async () => {
    signedInAs()

    const reversal = {
      ...monthView(thisMonth).entries[0]!,
      id: 'e-7',
      number: 7,
      kind: 'reversal' as const,
      kindLabel: 'Storno',
      bookedOn: now,
      text: 'Storno 2026-1: Saldovortrag Bank',
      reverses: 'e-1',
    }

    serverSays('POST', '/journal/e-1/reversal', monthView(thisMonth, { entries: [reversal] }))
    mount()

    await userEvent.click(await screen.findByRole('button', { name: labelOf(lastMonth) }))

    const before = await screen.findByRole('table', { name: `Buchungen im ${labelOf(lastMonth)}` })

    await userEvent.click(within(before).getByRole('button', { name: 'Stornieren' }))

    const dialog = await screen.findByRole('dialog', { name: 'Buchung stornieren' })

    // From here on the month of the booking is not read again.
    serverSays('GET', pathOf(lastMonth), { message: 'Gerade nicht erreichbar.' }, 503)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stornieren' }))
    await screen.findByRole('table', { name: `Buchungen im ${labelOf(thisMonth)}` })
    await userEvent.click(screen.getByRole('button', { name: labelOf(lastMonth) }))

    const after = await screen.findByRole('table', { name: `Buchungen im ${labelOf(lastMonth)}` })

    expect(await within(after).findByText('Storniert mit 7')).toBeTruthy()
    expect(within(after).queryByRole('button', { name: 'Stornieren' })).toBeNull()
  })

  it('says that it loads a month it has not read yet', async () => {
    signedInAs()
    vi.stubGlobal('fetch', (path: string) =>
      path.startsWith('/journal')
        ? new Promise<Response>(() => undefined)
        : Promise.resolve(
            new Response(JSON.stringify(answers.get(`GET ${path}`)?.body ?? {}), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          ),
    )
    mount()

    expect(await screen.findByText('Wird geladen.')).toBeTruthy()
  })

  it('reads the month again when the server says it is closed already', async () => {
    signedInAs()
    serverSays(
      'POST',
      '/journal/periods',
      { message: `${labelOf(lastMonth)} ist schon festgeschrieben.` },
      409,
    )
    mount()

    await userEvent.click(await screen.findByRole('button', { name: labelOf(lastMonth) }))
    await userEvent.click(
      await screen.findByRole('button', { name: `${labelOf(lastMonth)} festschreiben` }),
    )
    // Another desk closed it while the dialog was open.
    serverSays(
      'GET',
      pathOf(lastMonth),
      monthView(lastMonth, { closed: true, closedAt: '2026-11-29T10:00:00Z' }),
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Festschreiben' }))

    expect(await screen.findByText(`${labelOf(lastMonth)} ist schon festgeschrieben.`)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }))

    expect(await screen.findByText(/Festgeschrieben am/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: `${labelOf(lastMonth)} festschreiben` })).toBeNull()
  })

  it('keeps the answer of a booking, though a reading of its month begun before lands after it', async () => {
    signedInAs()

    const answered = globalThis.fetch
    let late: (() => void) | undefined
    let asked = false

    // The first reading of last month answers only when the test says so, and
    // with the month as it was before the booking.
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      if (!asked && (init?.method ?? 'GET') === 'GET' && path === pathOf(lastMonth)) {
        asked = true

        return new Promise<Response>((resolve) => {
          late = () => {
            resolve(
              new Response(JSON.stringify(monthView(lastMonth, { entries: [] })), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            )
          }
        })
      }

      return answered(path, init)
    })
    serverSays('POST', '/journal/opening', monthView(lastMonth))
    mount()

    await userEvent.click(await screen.findByRole('button', { name: labelOf(lastMonth) }))
    await waitFor(() => {
      expect(late).toBeDefined()
    })
    await userEvent.click(screen.getByRole('button', { name: labelOf(thisMonth) }))
    await screen.findByRole('table', { name: `Buchungen im ${labelOf(thisMonth)}` })
    await userEvent.click(screen.getByRole('button', { name: 'Eröffnungsbuchung' }))

    const dialog = await screen.findByRole('dialog', { name: 'Eröffnungsbuchung' })
    const day = within(dialog).getByLabelText(/^Buchungsdatum/)

    await userEvent.clear(day)
    await userEvent.type(
      day,
      `${String(lastMonth.year)}-${String(lastMonth.month).padStart(2, '0')}-01`,
    )
    await userEvent.type(within(dialog).getByLabelText(/^Text/), 'Saldovortrag Bank')

    const [first, second] = within(dialog).getAllByRole('group', { name: /Zeile/ })

    await userEvent.type(within(first!).getByLabelText('Konto'), '1200')
    await userEvent.type(within(first!).getByLabelText(/Betrag/), '12.500,00')
    await userEvent.type(within(second!).getByLabelText(/Betrag/), '12.500,00')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Buchen' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Eröffnungsbuchung' })).toBeNull()
    })

    // Now the old reading lands.
    late?.()
    await new Promise((settled) => setTimeout(settled, 50))

    const table = await screen.findByRole('table', { name: `Buchungen im ${labelOf(lastMonth)}` })

    expect(within(table).getByText('Saldovortrag Kasse')).toBeTruthy()
  })

  it('reads the month of a booking again when the server says it is reversed already', async () => {
    signedInAs()
    serverSays(
      'POST',
      '/journal/e-1/reversal',
      { message: 'Diese Buchung ist schon storniert.' },
      409,
    )
    mount()

    const before = await screen.findByRole('table', { name: `Buchungen im ${labelOf(thisMonth)}` })

    await userEvent.click(within(before).getByRole('button', { name: 'Stornieren' }))

    const dialog = await screen.findByRole('dialog', { name: 'Buchung stornieren' })

    // Another desk reversed it while the dialog was open.
    serverSays(
      'GET',
      pathOf(thisMonth),
      monthView(thisMonth, {
        entries: [
          { ...monthView(thisMonth).entries[0]!, reversedBy: { year: thisMonth.year, number: 9 } },
        ],
      }),
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stornieren' }))

    expect(await within(dialog).findByText('Diese Buchung ist schon storniert.')).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))

    const after = await screen.findByRole('table', { name: `Buchungen im ${labelOf(thisMonth)}` })

    expect(await within(after).findByText('Storniert mit 9')).toBeTruthy()
    expect(within(after).queryByRole('button', { name: 'Stornieren' })).toBeNull()
  })

  it('reads the month again when the server turns an opening away', async () => {
    signedInAs()
    serverSays(
      'POST',
      '/journal/opening',
      { message: `${labelOf(thisMonth)} ist festgeschrieben und nimmt keine Buchung mehr an.` },
      409,
    )
    mount()

    await screen.findByRole('table', { name: `Buchungen im ${labelOf(thisMonth)}` })
    await userEvent.click(screen.getByRole('button', { name: 'Eröffnungsbuchung' }))

    const dialog = await screen.findByRole('dialog', { name: 'Eröffnungsbuchung' })

    await userEvent.type(within(dialog).getByLabelText(/^Text/), 'Saldovortrag Bank')

    const [first, second] = within(dialog).getAllByRole('group', { name: /Zeile/ })

    await userEvent.type(within(first!).getByLabelText('Konto'), '1200')
    await userEvent.type(within(first!).getByLabelText(/Betrag/), '100,00')
    await userEvent.type(within(second!).getByLabelText(/Betrag/), '100,00')
    // What the server holds by now: the month is closed.
    serverSays(
      'GET',
      pathOf(thisMonth),
      monthView(thisMonth, { closed: true, closedAt: '2026-11-15T09:00:00Z' }),
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Buchen' }))

    expect(await within(dialog).findByText(/ist festgeschrieben/)).toBeTruthy()
    expect(await screen.findByText(/Festgeschrieben am/)).toBeTruthy()
  })

  it('takes an added line away again, and keeps the others', async () => {
    signedInAs()
    mount()

    await userEvent.click(await screen.findByRole('button', { name: 'Eröffnungsbuchung' }))

    const dialog = await screen.findByRole('dialog', { name: 'Eröffnungsbuchung' })

    expect(within(dialog).queryByRole('button', { name: 'Zeile entfernen' })).toBeNull()
    await userEvent.type(
      within(within(dialog).getAllByRole('group', { name: /Zeile/ })[0]!).getByLabelText('Konto'),
      '1200',
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Zeile hinzufügen' }))
    expect(within(dialog).getAllByRole('group', { name: /Zeile/ })).toHaveLength(3)

    await userEvent.click(within(dialog).getByRole('button', { name: 'Zeile entfernen' }))

    const left = within(dialog).getAllByRole('group', { name: /Zeile/ })

    expect(left).toHaveLength(2)
    expect(within(left[0]!).getByLabelText('Konto')).toHaveProperty('value', '1200')
  })

  it('says that nothing is booked before the chart is chosen', async () => {
    signedInAs()
    serverSays('GET', pathOf(thisMonth), monthView(thisMonth, { chart: null, entries: [] }))
    mount()

    expect(
      await screen.findByText(/Gebucht wird erst, wenn der Kontenrahmen gewählt ist/),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Eröffnungsbuchung' })).toBeNull()
  })
})
