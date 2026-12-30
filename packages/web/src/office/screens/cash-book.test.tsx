import { roles } from '@opengewerk/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { clearMoneyRequests } from '../../app/money-request.js'
import type { CashBookMonth } from '../../session/cash-book.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { CashBookScreen } from './cash-book.js'

/**
 * The cash book of #336 on its screen: the lines of a month with the balance
 * after each and at the end of each day, the cash still with a technician,
 * taking it, writing a line and reversing one, and nothing to press without
 * the right to record payments.
 */

const records: Record<string, Record<string, unknown>> = {
  'j-1': { id: 'j-1', number: 'A-2026-0147', designation: 'Wallbox Garage montieren' },
  'c-1': { id: 'c-1', name: 'Weber, Familie' },
}

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useRecord: (_entity: string, id: string | undefined) => (id ? records[id] : undefined),
  useRecords: (entity: string) =>
    entity === 'customers'
      ? [records['c-1'], { id: 'c-9', name: 'Altkunde', deletedAt: '2026-01-01T00:00:00.000Z' }]
      : [],
}))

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
    user: { id: 'u-1', email: 'buero@nord.example.de', name: 'Britta Büro' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [
    aTenantChoice(['office'], rights === undefined ? {} : { rights: [...rights] }),
  ])
}

const line = {
  text: '',
  tax: null,
  paymentId: null,
  noteId: null,
  customerId: null,
  customerName: null,
  reverses: null,
  reversedBy: null,
  invoiceNumber: null,
  supplierName: null,
} as const

const october: CashBookMonth = {
  month: '2026-10',
  openingCents: 8_850,
  todayCents: 74_090,
  lines: [
    {
      ...line,
      id: 'e-14',
      number: 14,
      kind: 'contribution',
      label: 'Einlage',
      on: '2026-10-01',
      amountCents: 20_000,
      text: 'Wechselgeld',
      balanceCents: 28_850,
    },
    {
      ...line,
      id: 'e-15',
      number: 15,
      kind: 'invoice',
      label: 'Rechnung bar bezahlt',
      on: '2026-10-02',
      amountCents: 31_240,
      paymentId: 'p-1',
      invoiceNumber: 'RE-2026-0229',
      balanceCents: 60_090,
    },
    {
      ...line,
      id: 'e-17',
      number: 17,
      kind: 'receipt',
      label: 'Bareinnahme ohne Rechnung',
      on: '2026-10-07',
      amountCents: 2_380,
      text: 'Kabelbinder',
      tax: 'standard',
      reversedBy: 'e-20',
      balanceCents: 62_470,
    },
    {
      ...line,
      id: 'e-19',
      number: 19,
      kind: 'withdrawal',
      label: 'Entnahme',
      on: '2026-10-08',
      amountCents: -10_000,
      text: 'Privat',
      balanceCents: 52_470,
    },
    {
      ...line,
      id: 'e-19b',
      number: 21,
      kind: 'to_bank',
      label: 'Einzahlung auf die Bank',
      on: '2026-10-08',
      amountCents: -2_000,
      balanceCents: 50_470,
    },
    {
      ...line,
      id: 'e-20',
      number: 20,
      kind: 'reversal',
      label: 'Storno',
      on: '2026-10-09',
      amountCents: -2_380,
      text: 'Storno von Nr. 17',
      reverses: 'e-17',
      balanceCents: 48_090,
    },
  ] as CashBookMonth['lines'],
  notes: [
    {
      id: 'n-1',
      jobId: 'j-1',
      amountCents: 18_600,
      receivedAt: '2026-10-09T12:10:00.000Z',
      createdBy: 'u-7',
      customerId: 'c-1',
      version: 1,
    },
  ],
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={client}>
      <InRouter>
        <CashBookScreen />
      </InRouter>
    </QueryClientProvider>,
  )
}

const openInvoice = {
  documentId: 'd-242',
  number: 'RE-2026-0242',
  kind: 'final_invoice',
  customerId: 'c-1',
  customerName: 'Weber, Familie',
  documentDate: '2026-10-01',
  dueOn: '2026-10-15',
  billedCents: 218_603,
  receivedCents: 0,
  openCents: 218_603,
  state: 'open',
  overdueDays: null,
  cashDiscount: null,
} as const

beforeEach(() => {
  clearMoneyRequests()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-09T10:00:00Z') })
  calls = []
  answers = new Map()
  serverSays('GET', '/cash-book?month=2026-10', october)
  serverSays('GET', '/payments/open-items', { invoices: [], credits: [], bankAccount: '1200' })
  serverSays('GET', '/cash-notes/n-1/invoices', {
    restricted: false,
    invoices: [openInvoice],
  })
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    })

    const answer =
      answers.get(`${method} ${path}`) ??
      (method === 'GET'
        ? { status: 200, body: {} }
        : { status: 404, body: { message: 'Nicht eingerichtet' } })

    return Promise.resolve(
      new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'content-type': 'application/json' },
      }),
    )
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const writes = () => calls.filter((call) => call.method !== 'GET')

describe('the cash book', () => {
  it('lists the lines of the month with the balance after each and at the end of each day', async () => {
    signedInAs()
    mount()

    const table = await screen.findByRole('table', { name: 'Einträge im Kassenbuch' })
    const rows = within(table)
      .getAllByRole('row')
      .map((row) => row.textContent ?? '')

    expect(rows.some((row) => row.includes('Anfangsbestand') && row.includes('88,50'))).toBe(true)
    // The day ends with the balance of its last line.
    expect(
      rows.filter((row) => row.includes('Bestand am Ende des Tages') && row.includes('504,70')),
    ).toHaveLength(1)
    expect(rows.some((row) => row.includes('RE-2026-0229'))).toBe(true)
    expect(
      screen.getAllByText('Bestand heute').map((label) => label.parentElement?.textContent ?? ''),
    ).toContainEqual(expect.stringContaining('740,90'))
  })

  it('offers no reversal of a reversal or of a line already reversed', async () => {
    signedInAs()
    mount()

    await screen.findByRole('table', { name: 'Einträge im Kassenbuch' })

    expect(screen.queryAllByRole('button', { name: 'Eintrag Nr. 17 stornieren' })).toHaveLength(0)
    expect(screen.queryAllByRole('button', { name: 'Eintrag Nr. 20 stornieren' })).toHaveLength(0)
    expect(screen.getAllByRole('button', { name: 'Eintrag Nr. 19 stornieren' })).not.toHaveLength(0)
  })

  it('reverses a line after asking', async () => {
    signedInAs()
    serverSays('POST', '/cash-book/e-19/reversal', {}, 201)
    mount()

    const person = userEvent.setup()

    await person.click(
      (
        await screen.findAllByRole('button', { name: 'Eintrag Nr. 19 stornieren' })
      )[0] as HTMLElement,
    )

    const asking = await screen.findByRole('alertdialog', { name: 'Eintrag stornieren' })

    // A refund stays and becomes a claim, whatever it booked (#1319).
    expect(asking.textContent).toContain('wird eine Forderung an den Kunden.')
    expect(asking.textContent).not.toContain('Rechnungskorrektur')
    await person.click(within(asking).getByRole('button', { name: 'Stornieren' }))

    await waitFor(() => {
      expect(writes()).toEqual([
        { path: '/cash-book/e-19/reversal', method: 'POST', body: undefined },
      ])
    })
  })

  it('takes the money of a technician only once the invoices of the customer are known', async () => {
    signedInAs()
    serverSays('GET', '/cash-notes/n-1/invoices', { message: 'Fehler' }, 500)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Geld entgegennehmen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Geld vom Monteur entgegennehmen' })

    expect(
      await within(dialog).findByText(/offenen Rechnungen des Kunden ließen sich nicht laden/),
    ).toBeTruthy()
    expect(
      (
        within(dialog).getByRole('button', {
          name: 'Entgegennehmen und buchen',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true)
  })

  it('leads to the job of a note for nobody who has no jobs (#326)', async () => {
    signedInAs(roles.tax_adviser.permissions)

    const { unmount } = mount()

    expect(await screen.findByText(/bar erhalten am/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Auftrag|A-/ })).toBeNull()
    unmount()
    signedInAs()
    mount()
    expect((await screen.findByRole('link', { name: /Auftrag|A-/ })).getAttribute('href')).toBe(
      '/auftraege/j-1',
    )
  })

  it('offers every month back to the first of the book', async () => {
    signedInAs()
    serverSays('GET', '/cash-book?month=2026-10', { ...october, firstMonth: '2023-05' })
    mount()

    expect(await screen.findByRole('option', { name: 'Mai 2023' })).toBeTruthy()
  })

  it('takes the money of a technician onto an invoice of the customer, on the day of handing over', async () => {
    signedInAs()
    serverSays('POST', '/cash-notes/n-1/taking', {}, 201)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Geld entgegennehmen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Geld vom Monteur entgegennehmen' })

    await within(dialog).findByRole('option', { name: /RE-2026-0242, offen 2\.186,03\s€/ })
    await person.selectOptions(within(dialog).getByLabelText(/^Auf die Rechnung/), 'd-242')
    await person.click(within(dialog).getByRole('button', { name: 'Entgegennehmen und buchen' }))

    await waitFor(() => {
      expect(writes()).toEqual([
        {
          path: '/cash-notes/n-1/taking',
          method: 'POST',
          body: { documentId: 'd-242', on: '2026-10-09', version: 1 },
        },
      ])
    })
  })

  it('offers the invoices of a customer restricted on a request for deletion and says what becomes of the rest (#1289)', async () => {
    signedInAs()

    const listed = answers.get('GET /cash-notes/n-1/invoices')?.body as Record<string, unknown>

    serverSays('GET', '/cash-notes/n-1/invoices', { ...listed, restricted: true })
    serverSays('POST', '/cash-notes/n-1/taking', {}, 201)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Geld entgegennehmen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Geld vom Monteur entgegennehmen' })

    expect(
      await within(dialog).findByRole('option', { name: /RE-2026-0242, offen 2\.186,03\s€/ }),
    ).toBeTruthy()
    expect(
      within(dialog).getByText(
        /nach einer Löschanfrage gesperrt.*was darüber hinausgeht oder ohne Rechnung entgegengenommen wird, ist sein\s+Guthaben und wird ihm zurückgezahlt oder mit einer Forderung an ihn verrechnet/s,
      ),
    ).toBeTruthy()

    await person.selectOptions(within(dialog).getByLabelText(/^Auf die Rechnung/), 'd-242')
    await person.click(within(dialog).getByRole('button', { name: 'Entgegennehmen und buchen' }))

    await waitFor(() => {
      expect(writes()).toEqual([
        {
          path: '/cash-notes/n-1/taking',
          method: 'POST',
          body: { documentId: 'd-242', on: '2026-10-09', version: 1 },
        },
      ])
    })
  })

  it('names the note as the list showed it when the dialog was opened (#1321)', async () => {
    signedInAs()
    serverSays('POST', '/cash-notes/n-1/taking', { message: 'Inzwischen storniert.' }, 422)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Geld entgegennehmen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Geld vom Monteur entgegennehmen' })
    const confirm = () => within(dialog).getByRole('button', { name: 'Entgegennehmen und buchen' })

    await within(dialog).findByRole('option', { name: /RE-2026-0242/ })

    // Taken and reversed in another tab. The refusal reads the list again,
    // and the dialog still stands for the note it was opened on.
    serverSays('GET', '/cash-book?month=2026-10', {
      ...october,
      // Shown once the answer is taken over, which the test waits for.
      todayCents: 12_345,
      notes: october.notes.map((note) => ({ ...note, version: 3 })),
    })
    await person.click(confirm())
    await within(dialog).findByText('Inzwischen storniert.')
    await screen.findAllByText(/^123,45\s€$/)
    await person.click(confirm())
    await waitFor(() => {
      expect(writes()).toHaveLength(2)
    })

    // Opened anew, it names the note as it is now.
    await person.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
    await person.click(await screen.findByRole('button', { name: 'Geld entgegennehmen' }))

    const anew = await screen.findByRole('dialog', { name: 'Geld vom Monteur entgegennehmen' })

    await within(anew).findByRole('option', { name: /RE-2026-0242/ })
    await person.click(within(anew).getByRole('button', { name: 'Entgegennehmen und buchen' }))
    await waitFor(() => {
      expect(writes().map((call) => (call.body as { version: number }).version)).toEqual([1, 1, 3])
    })
  })

  it('takes nothing on an answer that does not say whether the customer is restricted', async () => {
    signedInAs()

    const listed = answers.get('GET /cash-notes/n-1/invoices')?.body as Record<string, unknown>

    serverSays('GET', '/cash-notes/n-1/invoices', { invoices: listed['invoices'] })
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Geld entgegennehmen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Geld vom Monteur entgegennehmen' })

    expect(
      await within(dialog).findByText(/offenen Rechnungen des Kunden ließen sich nicht laden/),
    ).toBeTruthy()
    expect(
      (
        within(dialog).getByRole('button', {
          name: 'Entgegennehmen und buchen',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true)
  })

  it('says nothing of a restriction for a customer who is not restricted', async () => {
    signedInAs()
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Geld entgegennehmen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Geld vom Monteur entgegennehmen' })

    await within(dialog).findByRole('option', { name: /RE-2026-0242/ })
    expect(within(dialog).queryByText(/nach einer Löschanfrage gesperrt/)).toBeNull()
  })

  it('names the customer a line without an invoice is about, and shows him at the line (#1291)', async () => {
    signedInAs()
    serverSays('GET', '/cash-book?month=2026-10', {
      ...october,
      lines: october.lines.map((item) =>
        item.kind === 'contribution'
          ? { ...item, customerId: 'c-1', customerName: 'Weber, Familie', text: 'Pfand' }
          : item,
      ),
    })
    serverSays('POST', '/cash-book', {}, 201)
    mount()

    const table = await screen.findByRole('table', { name: 'Einträge im Kassenbuch' })

    // At his line and at no other.
    await within(table).findByText(/Weber, Familie, Pfand/)
    expect(
      within(table)
        .getAllByRole('row')
        .filter((row) => /Weber, Familie/.test(row.textContent))
        .map((row) => /Pfand/.test(row.textContent)),
    ).toEqual([true])

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Eintragen' }))

    const dialog = await screen.findByRole('dialog', { name: 'In das Kassenbuch eintragen' })
    const kind = within(dialog).getByLabelText(/^Art/)

    // An invoice names its customer itself, and the bank is nobody's.
    expect(within(dialog).queryByLabelText('Kunde')).toBeNull()

    await person.selectOptions(kind, 'withdrawal')
    // Nobody who is gone from the lists.
    expect(
      within(within(dialog).getByLabelText('Kunde'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Betrifft keinen Kunden', 'Weber, Familie'])
    await person.selectOptions(within(dialog).getByLabelText('Kunde'), 'c-1')
    await person.type(within(dialog).getByLabelText(/^Betrag in Euro/), '10,00')

    // Chosen for another kind before, he does not go along with this one.
    await person.selectOptions(kind, 'to_bank')
    expect(within(dialog).queryByLabelText('Kunde')).toBeNull()
    await person.click(within(dialog).getByRole('button', { name: 'Eintragen und buchen' }))
    await waitFor(() => {
      expect(writes()).toHaveLength(1)
    })
    expect(writes()[0]?.body).not.toHaveProperty('customerId')

    await person.click(await screen.findByRole('button', { name: 'Eintragen' }))

    const anew = await screen.findByRole('dialog', { name: 'In das Kassenbuch eintragen' })

    await person.selectOptions(within(anew).getByLabelText(/^Art/), 'contribution')
    await person.selectOptions(within(anew).getByLabelText('Kunde'), 'c-1')
    await person.type(within(anew).getByLabelText(/^Betrag in Euro/), '10,00')
    await person.click(within(anew).getByRole('button', { name: 'Eintragen und buchen' }))
    await waitFor(() => {
      expect(writes()).toHaveLength(2)
    })
    expect(writes()[1]?.body).toMatchObject({ kind: 'contribution', customerId: 'c-1' })
  })

  it('asks for the note of cash taken without an invoice before it sends, and sends a key with the line', async () => {
    signedInAs()
    serverSays('POST', '/cash-book', {}, 201)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Eintragen' }))

    const dialog = await screen.findByRole('dialog', { name: 'In das Kassenbuch eintragen' })

    await person.selectOptions(within(dialog).getByLabelText(/^Art/), 'receipt')
    await person.type(within(dialog).getByLabelText(/^Betrag in Euro, brutto/), '28,56')
    await person.click(within(dialog).getByRole('button', { name: 'Eintragen und buchen' }))

    expect(
      await within(dialog).findByText(
        'Ohne Rechnung braucht eine Bareinnahme eine Notiz, wofür das Geld kam.',
      ),
    ).toBeTruthy()
    expect(writes()).toEqual([])

    await person.type(within(dialog).getByLabelText(/^Notiz/), 'Kabelbinder an Laufkunden')
    await person.click(within(dialog).getByRole('button', { name: 'Eintragen und buchen' }))

    await waitFor(() => {
      expect(writes()).toEqual([
        {
          path: '/cash-book',
          method: 'POST',
          body: {
            kind: 'receipt',
            on: '2026-10-09',
            amountCents: 2_856,
            text: 'Kabelbinder an Laufkunden',
            key: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
            tax: 'standard',
          },
        },
      ])
    })
  })

  it('sends a line again as it was, with its key, after its answer was lost', async () => {
    signedInAs()
    serverSays('POST', '/cash-book', { message: '' }, 503)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Eintragen' }))

    const dialog = await screen.findByRole('dialog', { name: 'In das Kassenbuch eintragen' })

    await person.selectOptions(within(dialog).getByLabelText(/^Art/), 'contribution')
    await person.type(within(dialog).getByLabelText(/^Betrag in Euro/), '50,00')
    await person.click(within(dialog).getByRole('button', { name: 'Eintragen und buchen' }))

    // Whether it arrived is open: the line goes again, unchanged, with its key.
    const again = await within(dialog).findByRole('button', { name: 'Noch einmal senden' })

    serverSays('POST', '/cash-book', {}, 201)
    await person.click(again)

    await waitFor(() => {
      expect(writes()).toHaveLength(2)
    })

    const [first, second] = writes()

    expect(second?.body).toEqual(first?.body)
  })

  it('says in the book that a line without an answer was refused, once its dialog is left', async () => {
    signedInAs()
    serverSays('POST', '/cash-book', { message: '' }, 503)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Eintragen' }))

    const dialog = await screen.findByRole('dialog', { name: 'In das Kassenbuch eintragen' })

    await person.selectOptions(within(dialog).getByLabelText(/^Art/), 'contribution')
    await person.type(within(dialog).getByLabelText(/^Betrag in Euro/), '50,00')
    await person.click(within(dialog).getByRole('button', { name: 'Eintragen und buchen' }))
    await within(dialog).findByRole('button', { name: 'Noch einmal senden' })
    await person.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
    serverSays('POST', '/cash-book', { message: 'Der Monat ist festgeschrieben.' }, 422)
    await person.click(await screen.findByRole('button', { name: /noch einmal senden$/ }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Nicht gebucht: Der Monat ist festgeschrieben.',
    )
  })

  it('asks in the next form whether a line without an answer goes again or is another one', async () => {
    signedInAs()
    mount()

    const person = userEvent.setup()
    const opened = async () => {
      await person.click(await screen.findByRole('button', { name: 'Eintragen' }))

      return screen.findByRole('dialog', { name: 'In das Kassenbuch eintragen' })
    }
    const fill = async (dialog: HTMLElement) => {
      await person.selectOptions(within(dialog).getByLabelText(/^Art/), 'contribution')
      await person.type(within(dialog).getByLabelText(/^Betrag in Euro/), '50,00')
      await person.click(within(dialog).getByRole('button', { name: 'Eintragen und buchen' }))
    }
    const keys = () => writes().map((call) => (call.body as { key: string }).key)

    for (const choice of ['Noch einmal senden', 'Neue Buchung']) {
      serverSays('POST', '/cash-book', { message: '' }, 503)

      const first = await opened()

      await fill(first)
      await within(first).findByRole('button', { name: 'Noch einmal senden' })
      await person.click(within(first).getByRole('button', { name: 'Abbrechen' }))

      const next = await opened()

      expect(within(next).getByRole('status').textContent).toMatch(
        /Einlage über 50,00\s€ am 09\.10\.2026/,
      )
      serverSays('POST', '/cash-book', {}, 201)
      await person.click(within(next).getByRole('button', { name: choice }))

      if (choice === 'Neue Buchung') {
        await fill(next)
      }

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
      })
    }

    expect(keys()).toHaveLength(4)

    const [lost, again, other, another] = keys()

    expect(another).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/)

    expect(writes()[1]?.body).toEqual(writes()[0]?.body)
    expect(again).toBe(lost)
    expect(new Set([lost, other, another]).size).toBe(3)
  })

  it('names the invoice a payment without an answer went to, also once it is paid (#1318)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items', {
      invoices: [openInvoice],
      credits: [],
      bankAccount: '1200',
    })
    serverSays('POST', '/cash-book', { message: '' }, 503)
    mount()

    const person = userEvent.setup()
    const opened = async () => {
      await person.click(await screen.findByRole('button', { name: 'Eintragen' }))

      return screen.findByRole('dialog', { name: 'In das Kassenbuch eintragen' })
    }
    const dialog = await opened()

    await person.selectOptions(within(dialog).getByLabelText(/^Art/), 'invoice')
    await within(dialog).findByRole('option', { name: /RE-2026-0242/ })
    await person.selectOptions(within(dialog).getByLabelText(/^Rechnung/), openInvoice.documentId)
    // Choosing the invoice proposes what is open on it.
    await person.clear(within(dialog).getByLabelText(/^Betrag in Euro/))
    await person.type(within(dialog).getByLabelText(/^Betrag in Euro/), '50,00')
    await person.click(within(dialog).getByRole('button', { name: 'Eintragen und buchen' }))
    await within(dialog).findByRole('button', { name: 'Noch einmal senden' })
    await person.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
    serverSays('GET', '/payments/open-items', { invoices: [], credits: [], bankAccount: '1200' })

    expect(within(await opened()).getByRole('status').textContent).toContain(
      `Rechnung RE-2026-0242 von ${openInvoice.customerName}`,
    )
  })

  it('offers nothing to write to whoever may only read payments', async () => {
    signedInAs(['payment.read'])
    mount()

    await screen.findByRole('table', { name: 'Einträge im Kassenbuch' })

    expect(screen.queryAllByRole('button', { name: 'Eintragen' })).toHaveLength(0)
    expect(screen.queryAllByRole('button', { name: 'Geld entgegennehmen' })).toHaveLength(0)
    expect(screen.queryAllByRole('button', { name: /stornieren/ })).toHaveLength(0)
  })
})
