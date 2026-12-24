import { roles } from '@opengewerk/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { clearMoneyRequests, sendAgain } from '../../app/money-request.js'
import type { OpenItems } from '../../session/open-items.js'
import { erasureRequestKey } from '../../session/privacy.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { CustomerPaymentsCard } from './customer-payments.js'
import { OpenItemsCard, OpenItemsScreen } from './open-items.js'

/**
 * The open items (#327) on their screen: the open invoices with their state
 * and the credits, a payment spread over the invoices of its customer, a
 * credit set off and paid back, and nothing to press without the right to
 * record payments.
 */

const customers = [
  { id: 'c-1', name: 'Autohaus Brenner OHG', deletedAt: null },
  { id: 'c-2', name: 'Hausverwaltung Süd GmbH', deletedAt: null },
]

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useRecords: () => customers,
}))

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
}

let calls: Call[]
let answers: Map<string, { status: number; body: unknown }>
// Answers held back until a test lets them go.
let held: Map<string, Promise<void>>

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

let client: QueryClient

function mount(cached?: OpenItems, what: 'screen' | 'card' | 'payments' = 'screen') {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  if (cached !== undefined) {
    client.setQueryData(['open-items'], cached)
  }

  render(
    <QueryClientProvider client={client}>
      <InRouter>
        {what === 'screen' ? (
          <OpenItemsScreen />
        ) : what === 'card' ? (
          <OpenItemsCard customerId="c-2" />
        ) : (
          <CustomerPaymentsCard customerId="c-2" />
        )}
      </InRouter>
    </QueryClientProvider>,
  )
}

const fixed = new Date('2026-10-09T10:00:00Z')

const final = {
  documentId: 'd-240',
  number: 'RE-2026-0240',
  kind: 'final_invoice',
  customerId: 'c-1',
  customerName: 'Autohaus Brenner OHG',
  documentDate: '2026-09-24',
  dueOn: '2026-10-08',
  billedCents: 1_186_826,
  receivedCents: 500_000,
  openCents: 686_826,
  state: 'partly_paid',
  overdueDays: 1,
  cashDiscount: null,
} as const

const later = {
  documentId: 'd-242',
  number: 'RE-2026-0242',
  kind: 'final_invoice',
  customerId: 'c-1',
  customerName: 'Autohaus Brenner OHG',
  documentDate: '2026-10-01',
  dueOn: '2026-10-15',
  billedCents: 218_603,
  receivedCents: 0,
  openCents: 218_603,
  state: 'open',
  overdueDays: null,
  cashDiscount: null,
} as const

const credit = {
  paymentId: 'p-9',
  customerId: 'c-2',
  customerName: 'Hausverwaltung Süd GmbH',
  receivedOn: '2026-09-30',
  paymentCents: 129_470,
  creditCents: 5_000,
  spread: {
    invoices: [{ number: 'RE-2026-0219', amountCents: 124_470 }],
    refundedCents: 0,
    creditCents: 5_000,
  },
  restricted: false,
  onInvoice: true,
  keptByFinal: false,
} as const

const items: OpenItems = { invoices: [final, later], credits: [credit], bankAccount: '1200' }

beforeEach(() => {
  clearMoneyRequests()
  vi.useFakeTimers({ toFake: ['Date'], now: fixed })
  calls = []
  answers = new Map()
  held = new Map()
  serverSays('GET', '/payments/open-items', items)
  serverSays('GET', '/payments/open-items?customerId=c-1', {
    invoices: [later, final],
    credits: [],
    bankAccount: '1200',
  })
  serverSays('GET', '/payments/open-items?customerId=c-2', {
    invoices: [{ ...later, documentId: 'd-231', number: 'RE-2026-0231', customerId: 'c-2' }],
    credits: [credit],
    bankAccount: '1200',
  })
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    })

    // A write nobody set up is refused, so that a wrong method or path shows.
    const answer =
      answers.get(`${method} ${path}`) ??
      (method === 'GET'
        ? { status: 200, body: {} }
        : { status: 404, body: { message: 'Nicht eingerichtet' } })

    return (held.get(`${method} ${path}`) ?? Promise.resolve()).then(
      () =>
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

describe('the open items', () => {
  it('list the open invoices with their state and what is open, and the credits', async () => {
    signedInAs()
    mount()

    const table = await screen.findByRole('table', { name: 'Offene Rechnungen und Guthaben' })

    expect(within(table).getByText('RE-2026-0240')).toBeDefined()
    expect(within(table).getByText('Teilweise, überfällig seit 1 Tag')).toBeDefined()
    expect(within(table).getByText('6.868,26')).toBeDefined()
    expect(within(table).getByText('aus der Zahlung vom 30.09.2026')).toBeDefined()
    expect(within(table).getByText('-50,00')).toBeDefined()
    expect(screen.getByText('Davon überfällig').parentElement?.textContent).toMatch(/6\.868,26\s€/)
  })

  it('offer no reversal of a payment that came in cash: the cash book reverses it, with its line (#336)', async () => {
    signedInAs()
    // From the bank, the credit offers its reversal.
    mount()

    await screen.findByRole('button', { name: 'Guthaben von Hausverwaltung Süd GmbH zurückzahlen' })
    expect(
      screen.getAllByRole('button', {
        name: /Zahlung vom 30\.09\.2026 über 1\.294,70\s€ stornieren/,
      }),
    ).not.toHaveLength(0)

    cleanup()
    serverSays('GET', '/payments/open-items', {
      ...items,
      credits: [{ ...credit, account: 'cash' }],
    })
    mount()

    await screen.findByRole('button', { name: 'Guthaben von Hausverwaltung Süd GmbH zurückzahlen' })
    expect(
      screen.queryAllByRole('button', {
        name: /Zahlung vom 30\.09\.2026 über 1\.294,70\s€ stornieren/,
      }),
    ).toHaveLength(0)
  })

  it('narrow to the overdue invoices and to the credits', async () => {
    signedInAs()
    mount()

    const person = userEvent.setup()
    const table = await screen.findByRole('table', { name: 'Offene Rechnungen und Guthaben' })

    expect(within(table).getByText('RE-2026-0242')).toBeDefined()

    await person.click(screen.getByRole('button', { name: 'Überfällig' }))

    expect(within(table).queryByText('RE-2026-0242')).toBeNull()
    expect(within(table).queryByText('aus der Zahlung vom 30.09.2026')).toBeNull()

    await person.click(screen.getByRole('button', { name: 'Guthaben' }))

    expect(within(table).queryByText('RE-2026-0240')).toBeNull()
    expect(within(table).getByText('aus der Zahlung vom 30.09.2026')).toBeDefined()
  })

  it('record a payment on the invoice longest due first, the rest as credit', async () => {
    signedInAs()
    serverSays('POST', '/payments', { payment: { id: 'p-1' } }, 201)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung erfassen' })

    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
    await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '7000')

    const share = await within(dialog).findByLabelText('Betrag für RE-2026-0240')

    expect((share as HTMLInputElement).value).toBe('6.868,26')
    expect(
      (within(dialog).getByLabelText('Betrag für RE-2026-0242') as HTMLInputElement).value,
    ).toBe('131,74')
    expect(within(dialog).getByText(/Rest als Guthaben: 0,00\s€/)).toBeDefined()
    expect(within(dialog).getByText('1200 Bank')).toBeDefined()

    await person.clear(within(dialog).getByLabelText('Betrag für RE-2026-0242'))

    expect(within(dialog).getByText(/Rest als Guthaben: 131,74\s€/)).toBeDefined()

    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/payments')?.body,
      ).toEqual({
        customerId: 'c-1',
        amountCents: 700_000,
        receivedOn: '2026-10-09',
        shares: [{ documentId: 'd-240', amountCents: 686_826 }],
        key: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        ),
      })
    })
  })

  it('take the cash discount an invoice offers on the day of the payment, ticked (#329)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items?customerId=c-1', {
      invoices: [
        { ...final, cashDiscount: { amountCents: 13_737, lastDay: '2026-10-12' } },
        // Its last day was before the payment came in: no box.
        { ...later, cashDiscount: { amountCents: 500, lastDay: '2026-10-05' } },
      ],
      credits: [],
      bankAccount: '1200',
    })
    serverSays('POST', '/payments', { payment: { id: 'p-1' } }, 201)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung erfassen' })

    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
    await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '6730,89')

    const box = await within(dialog).findByRole('checkbox', { name: /137,37\s€ abziehen/ })

    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(1)
    expect(within(dialog).getByText('bis 12.10.2026')).toBeDefined()

    await person.click(box)

    expect(
      (within(dialog).getByLabelText('Betrag für RE-2026-0240') as HTMLInputElement).value,
    ).toBe('6.730,89')
    expect(within(dialog).getByText(/Zugeordnet 6\.730,89\s€, Skonto 137,37\s€/)).toBeDefined()

    // More off than offered is refused before the server is asked.
    await person.clear(within(dialog).getByLabelText('Betrag für RE-2026-0240'))
    await person.type(within(dialog).getByLabelText('Betrag für RE-2026-0240'), '6000')
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    expect(await within(dialog).findByText(/bietet höchstens 137,37\s€ Skonto an/)).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)

    // A ticked discount without a part of the payment would drop out unsaid.
    await person.clear(within(dialog).getByLabelText('Betrag für RE-2026-0240'))
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    expect(
      await within(dialog).findByText(
        'Skonto für RE-2026-0240 gibt es nur mit einem Betrag aus dieser Zahlung.',
      ),
    ).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)

    await person.clear(within(dialog).getByLabelText('Betrag für RE-2026-0240'))
    await person.type(within(dialog).getByLabelText('Betrag für RE-2026-0240'), '6730,89')
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/payments')?.body,
      ).toMatchObject({
        amountCents: 673_089,
        shares: [{ documentId: 'd-240', amountCents: 673_089, discountCents: 13_737 }],
      })
    })
  })

  it('refuse a payment that gives an invoice more than is open, before the server is asked', async () => {
    signedInAs()
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung erfassen' })

    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
    await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '10000')

    const share = await within(dialog).findByLabelText('Betrag für RE-2026-0242')

    await person.clear(share)
    await person.type(share, '3000')
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    expect(
      await within(dialog).findByText(
        /So viel fordert die Rechnung RE-2026-0242 nicht\. Offen ist noch 2\.186,03\s€\./,
      ),
    ).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('record nothing while the open invoices of the customer could not be read', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items?customerId=c-1', { message: 'Fehler' }, 500)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung erfassen' })

    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
    await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '7000')

    expect(await within(dialog).findByText(/ließen sich nicht laden/)).toBeDefined()
    expect(
      (within(dialog).getByRole('button', { name: 'Zahlung buchen' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(within(dialog).queryByText(/Die Zahlung wird ganz sein Guthaben/)).toBeNull()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('send nothing while the invoices of the customer load again after a refusal', async () => {
    signedInAs()
    serverSays('POST', '/payments', { message: 'Die Rechnung ist nicht mehr offen.' }, 422)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung erfassen' })

    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
    await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '7000')
    await within(dialog).findByLabelText('Betrag für RE-2026-0240')

    // The list the refusal loads again stays out until the test lets it in.
    let letIn = (): void => undefined

    held.set(
      'GET /payments/open-items?customerId=c-1',
      new Promise<void>((resolve) => {
        letIn = resolve
      }),
    )
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    expect(await within(dialog).findByText('Die Rechnung ist nicht mehr offen.')).toBeDefined()
    expect(
      await within(dialog).findByText('Die offenen Rechnungen dieses Kunden werden geladen.'),
    ).toBeDefined()

    // Pressed again while the list loads, it sends nothing.
    const book = within(dialog).getByRole('button', { name: 'Zahlung buchen' })

    expect(
      book.getAttribute('aria-disabled') === 'true' || (book as HTMLButtonElement).disabled,
    ).toBe(true)
    await person.click(book)

    letIn()

    await waitFor(() => {
      expect(
        within(dialog).queryByText('Die offenen Rechnungen dieses Kunden werden geladen.'),
      ).toBeNull()
    })
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('send a payment again exactly as it was after its answer got lost', async () => {
    signedInAs()
    serverSays('POST', '/payments', { message: 'Keine Antwort' }, 502)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung erfassen' })

    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
    await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '7000')
    await within(dialog).findByLabelText('Betrag für RE-2026-0240')
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    expect(
      await within(dialog).findByText(/Ob die Anfrage angekommen ist, ist offen/),
    ).toBeDefined()
    expect(
      (within(dialog).getByLabelText('Betrag für RE-2026-0240') as HTMLInputElement).disabled,
    ).toBe(true)

    serverSays('POST', '/payments', { payment: { id: 'p-1' } }, 201)
    await person.click(within(dialog).getByRole('button', { name: 'Noch einmal senden' }))

    await waitFor(() => {
      expect(
        calls.filter((call) => call.method === 'POST' && call.path === '/payments'),
      ).toHaveLength(2)
    })

    const [first, second] = calls
      .filter((call) => call.method === 'POST' && call.path === '/payments')
      .map((call) => call.body)

    expect(second).toEqual(first)
  })

  it('refuse a share that is no amount, rather than make it credit', async () => {
    signedInAs()
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung erfassen' })

    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
    await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '100')

    const share = await within(dialog).findByLabelText('Betrag für RE-2026-0240')

    await person.clear(share)
    await person.type(share, 'abc')
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    expect(
      await within(dialog).findByText(
        'Der Betrag für RE-2026-0240 ist kein Betrag in Euro und Cent.',
      ),
    ).toBeDefined()

    // Less than nothing is no amount either.
    await person.clear(share)
    await person.type(share, '-10')
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    expect(
      await within(dialog).findByText(
        'Der Betrag für RE-2026-0240 ist kein Betrag in Euro und Cent.',
      ),
    ).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('ask again when an invoice somebody typed an amount for is no longer open', async () => {
    signedInAs()
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung erfassen' })

    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
    await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '100')

    const share = await within(dialog).findByLabelText('Betrag für RE-2026-0242')

    await person.clear(share)
    await person.type(share, '100')

    // Paid elsewhere in the meantime: the list comes back without it.
    serverSays('GET', '/payments/open-items?customerId=c-1', {
      invoices: [final],
      credits: [],
      bankAccount: '1200',
    })
    await client.invalidateQueries()
    await waitFor(() => {
      expect(within(dialog).queryByLabelText('Betrag für RE-2026-0242')).toBeNull()
    })
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    expect(
      await within(dialog).findByText(
        /ist inzwischen nicht mehr offen\. Bitte die Verteilung prüfen\./,
      ),
    ).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('ask again when an invoice whose cash discount was ticked is no longer open (#329)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items?customerId=c-1', {
      invoices: [{ ...final, cashDiscount: { amountCents: 13_737, lastDay: '2026-10-12' } }, later],
      credits: [],
      bankAccount: '1200',
    })
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung erfassen' })

    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
    await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '6730,89')
    await person.click(await within(dialog).findByRole('checkbox', { name: /abziehen/ }))

    // Paid elsewhere in the meantime: the list comes back without it, and the
    // payment would go to the credit unseen.
    serverSays('GET', '/payments/open-items?customerId=c-1', {
      invoices: [later],
      credits: [],
      bankAccount: '1200',
    })
    await client.invalidateQueries()
    await waitFor(() => {
      expect(within(dialog).queryByRole('checkbox')).toBeNull()
    })
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    expect(
      await within(dialog).findByText(
        /Skonto angekreuzt war, ist inzwischen nicht mehr offen\. Bitte die Verteilung prüfen\./,
      ),
    ).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('forget the ticked discounts of a customer when another one is chosen (#329)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items?customerId=c-1', {
      invoices: [{ ...final, cashDiscount: { amountCents: 13_737, lastDay: '2026-10-12' } }],
      credits: [],
      bankAccount: '1200',
    })
    serverSays('POST', '/payments', { payment: { id: 'p-1' } }, 201)
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung erfassen' })

    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
    await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '6730,89')
    await person.click(await within(dialog).findByRole('checkbox', { name: /abziehen/ }))
    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-2')
    await within(dialog).findByLabelText('Betrag für RE-2026-0231')
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    await waitFor(() => {
      expect(calls.some((call) => call.method === 'POST')).toBe(true)
    })
    expect(within(dialog).queryByText(/ist inzwischen nicht mehr offen/)).toBeNull()
  })

  it('keep a refund to send again when the server turns away the second try for no reason of its own', async () => {
    signedInAs()
    serverSays('POST', '/payments/p-9/refunds', { message: 'Keine Antwort' }, 502)
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Guthaben von Hausverwaltung Süd GmbH zurückzahlen',
      }),
    )

    const refund = await screen.findByRole('dialog', { name: 'Guthaben zurückzahlen' })

    await person.click(within(refund).getByRole('button', { name: 'Rückzahlung buchen' }))
    expect(
      await within(refund).findByText(/Ob die Anfrage angekommen ist, ist offen/),
    ).toBeDefined()

    // Signed out meanwhile: that says nothing about the first request.
    serverSays('POST', '/payments/p-9/refunds', { message: 'Bitte neu anmelden.' }, 403)
    await person.click(within(refund).getByRole('button', { name: 'Noch einmal senden' }))

    expect(await within(refund).findByText(/Bitte neu anmelden\. Ob die Anfrage/)).toBeDefined()
    expect((within(refund).getByLabelText(/Betrag in Euro/) as HTMLInputElement).disabled).toBe(
      true,
    )
    expect(within(refund).getByRole('button', { name: 'Noch einmal senden' })).toBeDefined()
  })

  it('say there is no match rather than that nothing is open', async () => {
    signedInAs()
    mount()

    const person = userEvent.setup()

    await screen.findByRole('table', { name: 'Offene Rechnungen und Guthaben' })
    await person.type(screen.getByRole('searchbox'), 'Zebra')

    expect(await screen.findByText('Keine Treffer für „Zebra“.')).toBeDefined()
  })

  it('ask again when the invoice a set-off amount was typed for is no longer open', async () => {
    signedInAs()
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Guthaben von Hausverwaltung Süd GmbH verrechnen',
      }),
    )

    const setOff = await screen.findByRole('dialog', { name: 'Guthaben verrechnen' })

    await within(setOff).findByText(/Danach sind von RE-2026-0231/)

    const amount = within(setOff).getByLabelText(/Betrag in Euro/)

    await person.clear(amount)
    await person.type(amount, '30')

    // Paid elsewhere: another invoice comes first now.
    serverSays('GET', '/payments/open-items?customerId=c-2', {
      invoices: [{ ...later, documentId: 'd-233', number: 'RE-2026-0233', customerId: 'c-2' }],
      credits: [credit],
      bankAccount: '1200',
    })
    await client.invalidateQueries()
    await within(setOff).findByText(/Danach sind von RE-2026-0233/)
    await person.click(within(setOff).getByRole('button', { name: 'Verrechnen' }))

    expect(
      await within(setOff).findByText(/für die der Betrag eingetragen war, ist nicht mehr offen/),
    ).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('set nothing off while the invoices of the customer load again', async () => {
    signedInAs()
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Guthaben von Hausverwaltung Süd GmbH verrechnen',
      }),
    )

    const setOff = await screen.findByRole('dialog', { name: 'Guthaben verrechnen' })

    await within(setOff).findByText(/Danach sind von RE-2026-0231/)

    // The list loads again and stays out until the test lets it in.
    let letIn = (): void => undefined

    held.set(
      'GET /payments/open-items?customerId=c-2',
      new Promise<void>((resolve) => {
        letIn = resolve
      }),
    )
    void client.invalidateQueries()

    const button = within(setOff).getByRole('button', { name: 'Verrechnen' })

    await waitFor(() => {
      expect((button as HTMLButtonElement).disabled).toBe(true)
    })
    await person.click(button)

    expect(calls.some((call) => call.method === 'POST')).toBe(false)

    letIn()

    await waitFor(() => {
      expect((button as HTMLButtonElement).disabled).toBe(false)
    })
  })

  it('set nothing off while the invoices could not be loaded again', async () => {
    signedInAs()
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Guthaben von Hausverwaltung Süd GmbH verrechnen',
      }),
    )

    const setOff = await screen.findByRole('dialog', { name: 'Guthaben verrechnen' })

    await within(setOff).findByText(/Danach sind von RE-2026-0231/)

    // The list it showed stays, but whether it still holds is unknown.
    serverSays('GET', '/payments/open-items?customerId=c-2', { message: 'Fehler' }, 500)
    await client.invalidateQueries()

    expect(await within(setOff).findByText(/ließen sich nicht laden/)).toBeDefined()
    expect(
      (within(setOff).getByRole('button', { name: 'Verrechnen' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('take an answer without its lists for no list, and record nothing on it', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items?customerId=c-1', {})
    mount()

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung erfassen' })

    await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
    await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '70')

    expect(await within(dialog).findByText(/ließen sich nicht laden/)).toBeDefined()
    expect(within(dialog).queryByText(/Die Zahlung wird ganz sein Guthaben/)).toBeNull()
    expect(
      (within(dialog).getByRole('button', { name: 'Zahlung buchen' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
  })

  it('set a credit off against an open invoice of its customer, and pay one back', async () => {
    signedInAs()
    serverSays('POST', '/payments/p-9/set-offs', { id: 'a-1' }, 201)
    serverSays('POST', '/payments/p-9/refunds', { id: 'a-2' }, 201)
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Guthaben von Hausverwaltung Süd GmbH verrechnen',
      }),
    )

    const setOff = await screen.findByRole('dialog', { name: 'Guthaben verrechnen' })

    expect(
      await within(setOff).findByText(/Danach sind von RE-2026-0231 noch 2\.136,03\s€ offen/),
    ).toBeDefined()

    await person.click(within(setOff).getByRole('button', { name: 'Verrechnen' }))

    await waitFor(() => {
      expect(calls.find((call) => call.path === '/payments/p-9/set-offs')?.body).toEqual({
        documentId: 'd-231',
        amountCents: 5_000,
        on: '2026-10-09',
        key: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        ),
      })
    })

    await person.click(
      await screen.findByRole('button', {
        name: 'Guthaben von Hausverwaltung Süd GmbH zurückzahlen',
      }),
    )

    const refund = await screen.findByRole('dialog', { name: 'Guthaben zurückzahlen' })

    await person.clear(within(refund).getByLabelText(/Betrag in Euro/))
    await person.type(within(refund).getByLabelText(/Betrag in Euro/), '60')
    await person.click(within(refund).getByRole('button', { name: 'Rückzahlung buchen' }))

    expect(await within(refund).findByText(/Das Guthaben ist 50,00\s€\./)).toBeDefined()
    expect(calls.some((call) => call.path === '/payments/p-9/refunds')).toBe(false)

    await person.clear(within(refund).getByLabelText(/Betrag in Euro/))
    await person.type(within(refund).getByLabelText(/Betrag in Euro/), '50')
    await person.click(within(refund).getByRole('button', { name: 'Rückzahlung buchen' }))

    await waitFor(() => {
      expect(calls.find((call) => call.path === '/payments/p-9/refunds')?.body).toEqual({
        amountCents: 5_000,
        on: '2026-10-09',
        key: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        ),
      })
    })
  })

  it('send a refund again with the same key after its answer got lost, so it is recorded once', async () => {
    signedInAs()
    serverSays('POST', '/payments/p-9/refunds', { message: 'Keine Antwort' }, 502)
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Guthaben von Hausverwaltung Süd GmbH zurückzahlen',
      }),
    )

    const refund = await screen.findByRole('dialog', { name: 'Guthaben zurückzahlen' })

    await person.click(within(refund).getByRole('button', { name: 'Rückzahlung buchen' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.path === '/payments/p-9/refunds')).toHaveLength(1)
    })
    expect(
      await within(refund).findByText(/Ob die Anfrage angekommen ist, ist offen/),
    ).toBeDefined()
    expect((within(refund).getByLabelText(/Betrag in Euro/) as HTMLInputElement).disabled).toBe(
      true,
    )

    serverSays('POST', '/payments/p-9/refunds', { id: 'a-2' }, 201)
    await person.click(within(refund).getByRole('button', { name: 'Noch einmal senden' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.path === '/payments/p-9/refunds')).toHaveLength(2)
    })

    const [first, second] = calls
      .filter((call) => call.path === '/payments/p-9/refunds')
      .map((call) => (call.body as { key: string }).key)

    expect(first).toMatch(/^[0-9a-f-]{36}$/)
    expect(second).toBe(first)
  })

  it('reverse the payment a credit is left of, naming every invoice it went to', async () => {
    signedInAs()
    serverSays('POST', '/payments/p-9/reversal', { id: 'p-9', reversedOn: '2026-10-09' })
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: /Zahlung vom 30\.09\.2026 über 1\.294,70\s€ stornieren/,
      }),
    )

    const asking = await screen.findByRole('alertdialog', { name: 'Zahlung stornieren' })

    expect(
      within(asking).getByText(/RE-2026-0219 mit 1\.244,70\s€, Guthaben 50,00\s€\./),
    ).toBeDefined()
    expect(calls.some((call) => call.path === '/payments/p-9/reversal')).toBe(false)

    await person.click(within(asking).getByRole('button', { name: 'Stornieren' }))

    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/payments/p-9/reversal')
          ?.body,
      ).toEqual({ creditCents: 5_000 })
    })
  })

  it('say before the reversal that a final invoice keeps the payment, and send nothing', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items', {
      ...items,
      credits: [
        {
          ...credit,
          spread: {
            ...credit.spread,
            invoices: [
              { number: 'RE-2026-0219', amountCents: 124_470, takenOffBy: 'RE-2026-0300' },
            ],
          },
        },
      ],
    })
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: /Zahlung vom 30\.09\.2026 über 1\.294,70\s€ stornieren/,
      }),
    )

    const asking = await screen.findByRole('alertdialog', { name: 'Zahlung stornieren' })

    expect(
      within(asking).getByText(
        /Die Schlussrechnung RE-2026-0300 zieht ab, .*Erst die Schlussrechnung stornieren/,
      ),
    ).toBeDefined()

    await person.click(within(asking).getByRole('button', { name: 'Schließen' }))

    expect(calls.some((call) => call.path === '/payments/p-9/reversal')).toBe(false)
  })

  it('ask nothing of the server for whoever may not see payments', async () => {
    signedInAs(['document.read'])
    mount()

    expect(
      await screen.findByText('Die offenen Posten sieht, wer Zahlungen sehen darf.'),
    ).toBeDefined()
    expect(calls.some((call) => call.path.startsWith('/payments/'))).toBe(false)
  })

  it('show nothing the cache still holds to whoever may no longer see payments', async () => {
    signedInAs(['document.read'])
    mount(items)

    expect(
      await screen.findByText('Die offenen Posten sieht, wer Zahlungen sehen darf.'),
    ).toBeDefined()
    expect(screen.queryByText('RE-2026-0240')).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('offer at the customer the credit to set off and pay back, and its reversal in the list', async () => {
    signedInAs()
    mount(undefined, 'card')

    expect(await screen.findByRole('button', { name: /verrechnen/i })).toBeDefined()
    expect(screen.getByRole('button', { name: /zurückzahlen/i })).toBeDefined()
    expect(screen.queryByRole('button', { name: /stornieren/i })).toBeNull()
  })

  // A customer restricted on a request for deletion (#1169): his credit is
  // owed to him and paid back, not set off; a payment entered wrong is
  // reversed like any other.
  it('mark the credit of a restricted customer and offer to pay it back, not to set it off', async () => {
    const restricted = {
      invoices: [],
      credits: [
        {
          ...credit,
          customerName: 'Familie Kern',
          customerId: 'c-9',
          // The server names no invoice of his.
          spread: { ...credit.spread, invoices: [] },
          restricted: true,
        },
      ],
      bankAccount: '1200',
    }

    signedInAs()
    // The server says the same as the cache, whichever comes first.
    serverSays('GET', '/payments/open-items', restricted)
    mount(restricted)

    const table = await screen.findByRole('table', { name: 'Offene Rechnungen und Guthaben' })

    expect(within(table).getByText('Kunde gesperrt')).toBeDefined()
    // His file is on no device, so his name leads nowhere.
    expect(within(table).queryByRole('link', { name: 'Familie Kern' })).toBeNull()
    expect(
      within(table).getByRole('button', { name: 'Guthaben von Familie Kern zurückzahlen' }),
    ).toBeDefined()
    expect(within(table).queryByRole('button', { name: /verrechnen/ })).toBeNull()

    // The reversal says his invoices open again, which it does not name.
    await userEvent.setup().click(within(table).getByRole('button', { name: /stornieren/ }))

    expect(
      await screen.findByText(/Was sie auf seine Rechnungen gezahlt hat, ist danach wieder offen/),
    ).toBeDefined()
  })

  // An entry made twice for a payment that came once: on no invoice, so its
  // reversal opens nothing and takes nothing from the bank (#1169).
  it('offer to reverse a payment of a restricted customer that is on no invoice', async () => {
    const madeTwice = {
      invoices: [],
      credits: [
        {
          ...credit,
          customerName: 'Familie Kern',
          customerId: 'c-9',
          paymentCents: 5_000,
          spread: { invoices: [], refundedCents: 0, creditCents: 5_000 },
          restricted: true,
          onInvoice: false,
        },
      ],
      bankAccount: '1200',
    }

    signedInAs()
    serverSays('GET', '/payments/open-items', madeTwice)
    mount(madeTwice)

    const table = await screen.findByRole('table', { name: 'Offene Rechnungen und Guthaben' })

    expect(within(table).getByRole('button', { name: /stornieren/ })).toBeDefined()
    expect(within(table).queryByRole('button', { name: /verrechnen/ })).toBeNull()
  })

  // A final invoice keeps the payment: its reversal would be refused with
  // the numbers of his invoices, which are in no list (#1169).
  it('offer no reversal of a payment of a restricted customer that a final invoice keeps', async () => {
    const kept = {
      invoices: [],
      credits: [
        {
          ...credit,
          customerName: 'Familie Kern',
          customerId: 'c-9',
          spread: { ...credit.spread, invoices: [] },
          restricted: true,
          keptByFinal: true,
        },
      ],
      bankAccount: '1200',
    }

    signedInAs()
    serverSays('GET', '/payments/open-items', kept)
    mount(kept)

    const table = await screen.findByRole('table', { name: 'Offene Rechnungen und Guthaben' })

    expect(
      within(table).getByRole('button', { name: 'Guthaben von Familie Kern zurückzahlen' }),
    ).toBeDefined()
    expect(within(table).queryByRole('button', { name: /stornieren/ })).toBeNull()
  })

  it('mark the credit of a restricted customer in his file too, and offer only to pay it back', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items?customerId=c-2', {
      invoices: [],
      credits: [{ ...credit, restricted: true }],
      bankAccount: '1200',
    })
    mount(undefined, 'card')

    expect(await screen.findByText('Kunde gesperrt')).toBeDefined()
    expect(screen.getByRole('button', { name: /zurückzahlen/i })).toBeDefined()
    expect(screen.queryByRole('button', { name: /verrechnen/i })).toBeNull()
  })

  // A refund that stayed when the cash book reversed its payment (#1318).
  const claim = {
    paymentId: 'p-5',
    customerId: 'c-2',
    customerName: 'Hausverwaltung Süd GmbH',
    receivedOn: '2026-10-01',
    reversedOn: '2026-10-05',
    refundedCents: 2_000,
    openCents: 2_000,
    restricted: false,
  } as const

  it('name a card by its kind alone where the server gives no name (#326)', async () => {
    // As on a phone, where the rows are cards.
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    signedInAs(roles.tax_adviser.permissions)
    serverSays('GET', '/payments/open-items', {
      ...items,
      credits: [{ ...credit, customerName: '', restricted: true }],
      claims: [{ ...claim, customerName: '', restricted: true }],
    })
    mount()

    expect(await screen.findAllByText('Kunde gesperrt')).not.toHaveLength(0)
    expect(screen.getAllByText('Guthaben')).not.toHaveLength(0)
    expect(screen.getAllByText('Forderung')).not.toHaveLength(0)
    // Without a blank behind the comma: the search takes it off the end of a text.
    expect(screen.queryByText(/^(Guthaben|Forderung),/)).toBeNull()
  })

  it('list a claim on a customer and set a credit of his off against it (#1318)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
    serverSays('GET', '/payments/open-items?customerId=c-2', {
      invoices: [],
      credits: [credit],
      claims: [claim],
      bankAccount: '1200',
    })
    serverSays('POST', '/payments/p-9/claim-set-offs', {}, 201)
    mount()

    const person = userEvent.setup()

    expect(await screen.findByText(/1 Forderung/)).toBeDefined()
    await person.click(
      await screen.findByRole('button', {
        name: 'Forderung an Hausverwaltung Süd GmbH verrechnen',
      }),
    )

    const dialog = await screen.findByRole('dialog', { name: 'Forderung verrechnen' })

    await within(dialog).findByRole('option', {
      name: /aus der Zahlung vom 30\.09\.2026, 50,00\s€/,
    })
    expect((within(dialog).getByLabelText(/Betrag in Euro/) as HTMLInputElement).value).toBe(
      '20,00',
    )
    await person.click(within(dialog).getByRole('button', { name: 'Verrechnen' }))

    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'POST')).toEqual([
        {
          path: '/payments/p-9/claim-set-offs',
          method: 'POST',
          body: {
            claimPaymentId: 'p-5',
            amountCents: 2_000,
            on: '2026-10-09',
            key: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
          },
        },
      ])
    })
  })

  it('send nothing for a claim while the customer has no credit, and say why', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
    serverSays('GET', '/payments/open-items?customerId=c-2', {
      invoices: [],
      credits: [],
      claims: [claim],
      bankAccount: '1200',
    })
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Forderung an Hausverwaltung Süd GmbH verrechnen',
      }),
    )

    const dialog = await screen.findByRole('dialog', { name: 'Forderung verrechnen' })

    await within(dialog).findByText(/Der Kunde hat kein Guthaben. Zahlt er die Forderung zurück/)
    await person.click(within(dialog).getByRole('button', { name: 'Verrechnen' }))

    expect(
      await within(dialog).findByText(/Seine Zahlung bitte an der Forderung erfassen/),
    ).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('keep the credit that was shown first when another one comes before it (#1318)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
    serverSays('GET', '/payments/open-items?customerId=c-2', {
      invoices: [],
      credits: [credit],
      claims: [claim],
      bankAccount: '1200',
    })
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Forderung an Hausverwaltung Süd GmbH verrechnen',
      }),
    )

    const dialog = await screen.findByRole('dialog', { name: 'Forderung verrechnen' })

    await within(dialog).findByRole('option', { name: /aus der Zahlung vom 30\.09\.2026/ })

    // Another credit comes first now, and the one before is still there.
    serverSays('GET', '/payments/open-items?customerId=c-2', {
      invoices: [],
      credits: [{ ...credit, paymentId: 'p-8', receivedOn: '2026-10-02' }, credit],
      claims: [claim],
      bankAccount: '1200',
    })
    await client.invalidateQueries()
    await within(dialog).findByRole('option', { name: /aus der Zahlung vom 02\.10\.2026/ })
    serverSays('POST', '/payments/p-9/claim-set-offs', {}, 201)
    await person.click(within(dialog).getByRole('button', { name: 'Verrechnen' }))

    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
        '/payments/p-9/claim-set-offs',
      ])
    })
  })

  it('record at a claim what the customer paid back, also more than is open (#1318)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
    serverSays('GET', '/payments/open-items?customerId=c-2', {
      invoices: [],
      credits: [],
      claims: [claim],
      bankAccount: '1200',
    })
    serverSays('POST', '/payments/p-5/repayments', {}, 201)
    mount()
    client.setQueryData(erasureRequestKey('c-2'), null)

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Zahlung zur Forderung an Hausverwaltung Süd GmbH erfassen',
      }),
    )

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung zur Forderung erfassen' })
    const amount = within(dialog).getByLabelText(/Betrag in Euro/)

    expect((amount as HTMLInputElement).value).toBe('20,00')

    expect(within(dialog).getByText(/was darüber hinausgeht, wird sein Guthaben/)).toBeDefined()

    await person.clear(amount)
    await person.type(amount, '25')
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'POST')).toEqual([
        {
          path: '/payments/p-5/repayments',
          method: 'POST',
          body: {
            amountCents: 2_500,
            receivedOn: '2026-10-09',
            key: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
          },
        },
      ])
    })
    // The file of the customer says whether the claim still holds him.
    await waitFor(() => {
      expect(client.getQueryState(erasureRequestKey('c-2'))?.isInvalidated).toBe(true)
    })
  })

  it('propose for a repayment what is still open, and nothing once the claim is covered (#1318)', async () => {
    const open = (claims: unknown[]) => {
      serverSays('GET', '/payments/open-items?customerId=c-2', {
        invoices: [],
        credits: [],
        claims,
        bankAccount: '1200',
      })
    }

    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
    open([{ ...claim, openCents: 500 }])
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Zahlung zur Forderung an Hausverwaltung Süd GmbH erfassen',
      }),
    )

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung zur Forderung erfassen' })
    const amount = within(dialog).getByLabelText(/Betrag in Euro/) as HTMLInputElement

    // The list behind it still says 20,00 €.
    await waitFor(() => {
      expect(amount.value).toBe('5,00')
    })
    open([])
    await client.invalidateQueries()
    await waitFor(() => {
      expect(amount.value).toBe('')
    })
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))
    expect(await within(dialog).findByText(/in Euro und Cent über null/)).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('take a repayment of a day before the reversal, and none without a day (#1318)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
    serverSays('GET', '/payments/open-items?customerId=c-2', {
      invoices: [],
      credits: [],
      claims: [claim],
      bankAccount: '1200',
    })
    serverSays('POST', '/payments/p-5/repayments', {}, 201)
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Zahlung zur Forderung an Hausverwaltung Süd GmbH erfassen',
      }),
    )

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung zur Forderung erfassen' })
    const day = within(dialog).getByLabelText(/^Eingegangen am/)

    await person.clear(day)
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))
    expect(await within(dialog).findByText(/wann die Zahlung eingegangen ist/)).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)

    await person.type(day, '2026-09-01')
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toMatchObject(
        [{ amountCents: 2_000, receivedOn: '2026-09-01' }],
      )
    })
  })

  it('show nothing on an answer whose claims are no list (#1318)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: {} })
    mount()

    expect(await screen.findByText(/lassen sich ohne Verbindung nicht anzeigen/)).toBeDefined()
  })

  it('say of a claim covered in the meantime that the money becomes credit (#1318)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
    serverSays('GET', '/payments/open-items?customerId=c-2', {
      invoices: [],
      credits: [],
      claims: [],
      bankAccount: '1200',
    })
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Zahlung zur Forderung an Hausverwaltung Süd GmbH erfassen',
      }),
    )

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung zur Forderung erfassen' })

    expect(
      await within(dialog).findByText(
        /inzwischen gedeckt\. Was der Kunde überwiesen hat, wird ganz sein/,
      ),
    ).toBeDefined()

    // Recorded all the same: the money came in.
    const amount = within(dialog).getByLabelText(/Betrag in Euro/)

    serverSays('POST', '/payments/p-5/repayments', {}, 201)
    await person.clear(amount)
    await person.type(amount, '25')
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'POST')).toEqual([
        {
          path: '/payments/p-5/repayments',
          method: 'POST',
          body: {
            amountCents: 2_500,
            receivedOn: '2026-10-09',
            key: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
          },
        },
      ])
    })
  })

  it('ask again when the chosen credit is used up while the customer has another one (#1318)', async () => {
    const other = { ...credit, paymentId: 'p-8', receivedOn: '2026-10-02' }
    const open = (credits: unknown[]) => {
      serverSays('GET', '/payments/open-items?customerId=c-2', {
        invoices: [],
        credits,
        claims: [claim],
        bankAccount: '1200',
      })
    }

    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
    open([credit, other])
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Forderung an Hausverwaltung Süd GmbH verrechnen',
      }),
    )

    const dialog = await screen.findByRole('dialog', { name: 'Forderung verrechnen' })

    await within(dialog).findByRole('option', { name: /vom 02\.10\.2026/ })
    await person.selectOptions(within(dialog).getByLabelText(/^Guthaben/), 'p-8')
    open([credit])
    await client.invalidateQueries()
    await within(dialog).findByRole('option', { name: 'Bitte wählen' })
    await person.click(within(dialog).getByRole('button', { name: 'Verrechnen' }))

    expect(await within(dialog).findByText(/Das gewählte Guthaben ist nicht mehr da/)).toBeDefined()

    // Nor the other one instead, until somebody chooses it.
    serverSays('POST', '/payments/p-9/claim-set-offs', {}, 201)
    await person.click(within(dialog).getByRole('button', { name: 'Verrechnen' }))
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
    await person.selectOptions(within(dialog).getByLabelText(/^Guthaben/), 'p-9')
    await person.click(within(dialog).getByRole('button', { name: 'Verrechnen' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
        '/payments/p-9/claim-set-offs',
      ])
    })
  })

  it('show a repayment as it was sent while its answer is lost, and send it so again (#1318)', async () => {
    const open = (claims: unknown[]) => {
      serverSays('GET', '/payments/open-items?customerId=c-2', {
        invoices: [],
        credits: [],
        claims,
        bankAccount: '1200',
      })
    }

    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
    open([claim])
    serverSays('POST', '/payments/p-5/repayments', { message: '' }, 503)
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Zahlung zur Forderung an Hausverwaltung Süd GmbH erfassen',
      }),
    )

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung zur Forderung erfassen' })
    const amount = within(dialog).getByLabelText(/Betrag in Euro/) as HTMLInputElement

    await waitFor(() => {
      expect(amount.value).toBe('20,00')
    })
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))

    const again = await within(dialog).findByRole('button', { name: 'Noch einmal senden' })

    // It had arrived: the claim is covered, and the form still shows what goes again.
    open([])
    await client.invalidateQueries()
    await within(dialog).findByText(/inzwischen gedeckt/)
    expect(amount.value).toBe('20,00')
    serverSays('POST', '/payments/p-5/repayments', {}, 201)
    await person.click(again)
    await waitFor(() => {
      const sent = calls.filter((call) => call.method === 'POST').map((call) => call.body)

      expect(sent).toHaveLength(2)
      expect(sent[1]).toEqual(sent[0])
    })
  })

  it.each([
    {
      form: 'a payment',
      open: 'Zahlung erfassen',
      path: '/payments',
      summary: /Zahlung von .+ über 7\.000,00\s€ vom 09\.10\.2026/,
      fill: async (person: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => {
        await person.selectOptions(within(dialog).getByLabelText(/Kunde/), 'c-1')
        await person.type(within(dialog).getByLabelText(/Betrag in Euro/), '7000')
        await within(dialog).findByLabelText('Betrag für RE-2026-0240')
      },
      send: 'Zahlung buchen',
    },
    {
      form: 'a credit set off',
      open: 'Guthaben von Hausverwaltung Süd GmbH verrechnen',
      path: '/payments/p-9/set-offs',
      summary: /Verrechnung von 50,00\s€ Guthaben von Hausverwaltung Süd GmbH am 09\.10\.2026/,
      fill: async (_: unknown, dialog: HTMLElement) => {
        await within(dialog).findByRole('option', { name: /RE-2026-0231/ })
      },
      send: 'Verrechnen',
    },
    {
      form: 'a refund',
      open: 'Guthaben von Hausverwaltung Süd GmbH zurückzahlen',
      path: '/payments/p-9/refunds',
      summary: /Rückzahlung von 50,00\s€ an Hausverwaltung Süd GmbH am 09\.10\.2026/,
      fill: () => Promise.resolve(),
      send: 'Rückzahlung buchen',
    },
    {
      form: 'a claim set off',
      open: 'Forderung an Hausverwaltung Süd GmbH verrechnen',
      path: '/payments/p-9/claim-set-offs',
      summary:
        /Verrechnung von 20,00\s€ mit der Forderung an Hausverwaltung Süd GmbH am 09\.10\.2026/,
      fill: async (_: unknown, dialog: HTMLElement) => {
        await within(dialog).findByRole('option', { name: /aus der Zahlung vom 30\.09\.2026/ })
      },
      send: 'Verrechnen',
    },
    {
      form: 'a repayment',
      open: 'Zahlung zur Forderung an Hausverwaltung Süd GmbH erfassen',
      path: '/payments/p-5/repayments',
      summary: /Zahlung von Hausverwaltung Süd GmbH über 20,00\s€ vom 09\.10\.2026/,
      fill: async (_: unknown, dialog: HTMLElement) => {
        await waitFor(() => {
          expect((within(dialog).getByLabelText(/Betrag in Euro/) as HTMLInputElement).value).toBe(
            '20,00',
          )
        })
      },
      send: 'Zahlung buchen',
    },
  ])(
    'ask in the next form whether $form without an answer goes again or is another one',
    async ({ open, path, fill, send, summary }) => {
      signedInAs()
      serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
      serverSays('GET', '/payments/open-items?customerId=c-2', {
        invoices: [{ ...later, documentId: 'd-231', number: 'RE-2026-0231', customerId: 'c-2' }],
        credits: [credit],
        claims: [claim],
        bankAccount: '1200',
      })
      mount()

      const person = userEvent.setup()
      const sent = () =>
        calls
          .filter((call) => call.method === 'POST' && call.path === path)
          .map((call) => call.body as { key: string })
      const opened = async () => {
        await person.click(await screen.findByRole('button', { name: open }))

        return screen.findByRole('dialog')
      }
      const lost = async () => {
        const dialog = await opened()

        await fill(person, dialog)
        await person.click(within(dialog).getByRole('button', { name: send }))
        await within(dialog).findByText(/Ob die Anfrage angekommen ist, ist offen/)
        await person.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
      }

      serverSays('POST', path, { message: '' }, 503)
      await lost()

      // The next form says what is open, and sends exactly that again.
      const asking = await opened()

      expect(within(asking).getByRole('status').textContent).toMatch(summary)
      expect(within(asking).queryByRole('button', { name: send })).toBeNull()
      await person.click(within(asking).getByRole('button', { name: 'Noch einmal senden' }))
      await within(asking).findByText(/Ob die Anfrage angekommen ist, ist offen/)
      serverSays('POST', path, { payment: { id: 'p-1' } }, 201)
      await person.click(within(asking).getByRole('button', { name: 'Noch einmal senden' }))
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
      })
      expect(sent()).toHaveLength(3)
      expect(sent()[1]).toEqual(sent()[0])
      expect(sent()[2]).toEqual(sent()[0])

      // Answered, the next form is an ordinary one. Lost again, and this time
      // somebody saw it in the list: the same amount is another booking.
      serverSays('POST', path, { message: '' }, 503)
      await lost()

      const other = await opened()

      await person.click(within(other).getByRole('button', { name: 'Neue Buchung' }))
      serverSays('POST', path, { payment: { id: 'p-1' } }, 201)
      await fill(person, other)
      await person.click(within(other).getByRole('button', { name: send }))
      await waitFor(() => {
        expect(sent()).toHaveLength(5)
      })

      const [first, , , another, last] = sent().map((body) => body.key)

      // Another booking has a key of its own as well: lost, it could not be sent again without.
      expect(last).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/)
      expect(new Set([first, another, last]).size).toBe(3)
    },
  )

  it('lists a booking without an answer, also once the line it was made at is gone (#1318)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
    serverSays('GET', '/payments/open-items?customerId=c-2', {
      invoices: [],
      credits: [credit],
      claims: [claim],
      bankAccount: '1200',
    })
    serverSays('POST', '/payments/p-5/repayments', { message: '' }, 503)
    mount()

    const person = userEvent.setup()
    const repay = { name: 'Zahlung zur Forderung an Hausverwaltung Süd GmbH erfassen' }
    const sent = () =>
      calls
        .filter((call) => call.method === 'POST' && call.path === '/payments/p-5/repayments')
        .map((call) => call.body)

    await person.click(await screen.findByRole('button', repay))

    const dialog = await screen.findByRole('dialog')

    await waitFor(() => {
      expect((within(dialog).getByLabelText(/Betrag in Euro/) as HTMLInputElement).value).toBe(
        '20,00',
      )
    })
    expect(screen.queryByRole('region', { name: 'Buchungen ohne Antwort' })).toBeNull()
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))
    await within(dialog).findByText(/Ob die Anfrage angekommen ist, ist offen/)

    // It had arrived: the claim is covered, and its line is gone.
    serverSays('GET', '/payments/open-items', { ...items, claims: [] })
    await person.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
    await waitFor(() => {
      expect(screen.queryByRole('button', repay)).toBeNull()
    })

    const list = within(await screen.findByRole('region', { name: 'Buchungen ohne Antwort' }))

    expect(list.getByRole('listitem').textContent).toMatch(
      /Zahlung von Hausverwaltung Süd GmbH über 20,00\s€ vom 09\.10\.2026 zur Forderung/,
    )
    await person.click(list.getByRole('button', { name: /noch einmal senden$/ }))
    expect(await list.findByRole('alert')).toBeDefined()
    serverSays('POST', '/payments/p-5/repayments', { payment: { id: 'p-1' } }, 201)
    await person.click(list.getByRole('button', { name: /noch einmal senden$/ }))
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Buchungen ohne Antwort' })).toBeNull()
    })
    expect(sent()).toHaveLength(3)
    expect(new Set(sent().map((body) => JSON.stringify(body))).size).toBe(1)
  })

  it('says that a booking sent again was refused, and nothing of it at the next one (#1318)', async () => {
    signedInAs()
    mount()

    const person = userEvent.setup()
    const path = '/payments/p-9/refunds'
    const region = { name: 'Buchungen ohne Antwort' }
    const refund = {
      name: 'Guthaben von Hausverwaltung Süd GmbH zurückzahlen',
    }
    const lost = async () => {
      serverSays('POST', path, { message: '' }, 503)
      await person.click(await screen.findByRole('button', refund))

      const dialog = await screen.findByRole('dialog')

      await person.click(within(dialog).getByRole('button', { name: 'Rückzahlung buchen' }))
      await within(dialog).findByText(/Ob die Anfrage angekommen ist, ist offen/)
      await person.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
    }

    await lost()
    serverSays('POST', path, { message: 'Aus dieser Zahlung ist kein Guthaben mehr da.' }, 422)
    await person.click(await screen.findByRole('button', { name: /noch einmal senden$/ }))

    const list = within(await screen.findByRole('region', region))

    // Gone from the open ones, and not the way a booking goes that was written.
    expect((await list.findByRole('alert')).textContent).toBe(
      'Nicht gebucht: Aus dieser Zahlung ist kein Guthaben mehr da.',
    )
    expect(list.queryByRole('button', { name: /noch einmal senden$/ })).toBeNull()

    // The next one for the same credit is another booking, and open.
    await lost()
    await waitFor(() => {
      expect(list.getAllByRole('listitem')).toHaveLength(2)
    })
    expect(list.getAllByRole('alert')).toHaveLength(1)
    await person.click(list.getByRole('button', { name: /ausblenden$/ }))
    expect(list.getAllByRole('listitem')).toHaveLength(1)
    expect(list.queryByRole('alert')).toBeNull()
  })

  it('say at the customer as well that a booking without an answer was refused (#1318)', async () => {
    const path = '/payments/p-9/refunds'

    signedInAs()
    serverSays('POST', path, { message: '' }, 503)
    mount(undefined, 'card')

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zurückzahlen' }))

    const dialog = await screen.findByRole('dialog')

    await person.click(within(dialog).getByRole('button', { name: 'Rückzahlung buchen' }))
    await within(dialog).findByText(/Ob die Anfrage angekommen ist, ist offen/)
    await person.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
    serverSays('POST', path, { message: 'Aus dieser Zahlung ist kein Guthaben mehr da.' }, 422)
    await person.click(await screen.findByRole('button', { name: /noch einmal senden$/ }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Nicht gebucht: Aus dieser Zahlung ist kein Guthaben mehr da.',
    )
  })

  it('keep a booking without an answer at the customer, also while the items cannot be read (#1318)', async () => {
    signedInAs()
    serverSays('POST', '/payments/p-9/refunds', { message: '' }, 503)
    mount(undefined, 'card')

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zurückzahlen' }))

    const dialog = await screen.findByRole('dialog')

    await person.click(within(dialog).getByRole('button', { name: 'Rückzahlung buchen' }))
    await within(dialog).findByText(/Ob die Anfrage angekommen ist, ist offen/)
    cleanup()
    serverSays('GET', '/payments/open-items?customerId=c-2', { message: '' }, 503)
    mount(undefined, 'card')
    expect(await screen.findByText(/ohne Verbindung nicht anzeigen/)).toBeTruthy()
    expect(
      within(screen.getByRole('region', { name: 'Buchungen ohne Antwort' })).getByRole('button', {
        name: /noch einmal senden$/,
      }),
    ).toBeTruthy()

    // Who may only read payments sends none again.
    cleanup()
    signedInAs(['payment.read'])
    mount(undefined, 'card')
    expect(await screen.findByText(/ohne Verbindung nicht anzeigen/)).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Buchungen ohne Antwort' })).toBeNull()
  })

  it('closes the dialog that still shows a booking once the list settled it (#1318)', async () => {
    const path = '/payments/p-9/refunds'

    signedInAs()
    serverSays('POST', path, { message: '' }, 503)
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Guthaben von Hausverwaltung Süd GmbH zurückzahlen',
      }),
    )

    const dialog = await screen.findByRole('dialog')

    await person.click(within(dialog).getByRole('button', { name: 'Rückzahlung buchen' }))
    await within(dialog).findByText(/Ob die Anfrage angekommen ist, ist offen/)
    serverSays('POST', path, { payment: { id: 'p-9' } }, 201)
    // The list behind the dialog has the same booking.
    const { key } = calls.find((call) => call.path === path)?.body as { readonly key: string }

    await sendAgain(key)
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(calls.filter((call) => call.path === path)).toHaveLength(2)
  })

  it('takes a booking without an answer out of the list once somebody looked (#1318)', async () => {
    signedInAs()
    serverSays('POST', '/payments/p-9/refunds', { message: '' }, 503)
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Guthaben von Hausverwaltung Süd GmbH zurückzahlen',
      }),
    )

    const dialog = await screen.findByRole('dialog')

    await person.click(within(dialog).getByRole('button', { name: 'Rückzahlung buchen' }))
    await within(dialog).findByText(/Ob die Anfrage angekommen ist, ist offen/)
    await person.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
    await person.click(
      await screen.findByRole('button', {
        name: /^Rückzahlung von 50,00\s€ an Hausverwaltung Süd GmbH am 09\.10\.2026 erledigt$/,
      }),
    )
    expect(screen.queryByRole('region', { name: 'Buchungen ohne Antwort' })).toBeNull()
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('say that the claim as it stands now is not known, and ask again for it (#1318)', async () => {
    // Paid back, open in the list, and open by now: three amounts, so that each tells which it is.
    const claimed = { ...claim, refundedCents: 4_000, openCents: 2_000 }

    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claimed] })
    serverSays('GET', '/payments/open-items?customerId=c-2', { message: 'Fehler' }, 500)
    mount()

    const person = userEvent.setup()

    for (const [button, title] of [
      [
        'Zahlung zur Forderung an Hausverwaltung Süd GmbH erfassen',
        'Zahlung zur Forderung erfassen',
      ],
      ['Forderung an Hausverwaltung Süd GmbH verrechnen', 'Forderung verrechnen'],
    ] as const) {
      await person.click(await screen.findByRole('button', { name: button }))

      const dialog = await screen.findByRole('dialog', { name: title })

      expect(await within(dialog).findByText(/noch offen ist, ließ sich nicht laden/)).toBeDefined()
      // What the list showed stands nowhere, not in the field either.
      const amount = () =>
        (within(dialog).getByLabelText(/Betrag in Euro/) as HTMLInputElement).value

      expect(dialog.textContent).not.toMatch(/20,00/)
      expect(amount()).not.toBe('20,00')

      if (title === 'Forderung verrechnen') {
        await person.click(within(dialog).getByRole('button', { name: 'Verrechnen' }))
        expect(await within(dialog).findByRole('alert')).toBeDefined()
      }

      serverSays('GET', '/payments/open-items?customerId=c-2', {
        invoices: [],
        credits: [credit],
        claims: [{ ...claimed, openCents: 1_500 }],
        bankAccount: '1200',
      })
      await person.click(within(dialog).getByRole('button', { name: 'Noch einmal laden' }))
      await waitFor(() => {
        expect(dialog.textContent).toMatch(
          title === 'Forderung verrechnen' ? /Offen ist noch 15,00\s€/ : /15,00\s€ offen/,
        )
        expect(amount()).toBe('15,00')
      })
      expect(dialog.textContent).not.toMatch(/20,00/)
      expect(dialog.textContent).not.toMatch(/nicht laden/)
      expect(within(dialog).queryByRole('alert')).toBeNull()

      await person.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
      serverSays('GET', '/payments/open-items?customerId=c-2', { message: 'Fehler' }, 500)
    }
  })

  it('propose no repayment while the claim as it stands now is not known (#1318)', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items', { ...items, claims: [claim] })
    serverSays('GET', '/payments/open-items?customerId=c-2', { message: 'Fehler' }, 500)
    mount()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Zahlung zur Forderung an Hausverwaltung Süd GmbH erfassen',
      }),
    )

    const dialog = await screen.findByRole('dialog', { name: 'Zahlung zur Forderung erfassen' })

    // After the answer, which says the claim of now is not known: while it is
    // on its way the field is empty anyway.
    await waitFor(() => {
      expect(
        client.getQueryCache().findAll({ predicate: (query) => query.state.status === 'error' }),
      ).toHaveLength(1)
    })
    expect((within(dialog).getByLabelText(/Betrag in Euro/) as HTMLInputElement).value).toBe('')
    await person.click(within(dialog).getByRole('button', { name: 'Zahlung buchen' }))
    expect(await within(dialog).findByText(/in Euro und Cent über null/)).toBeDefined()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('show a claim in the file of the customer, with its amount', async () => {
    signedInAs()
    serverSays('GET', '/payments/open-items?customerId=c-2', {
      invoices: [],
      credits: [],
      claims: [{ ...claim, openCents: 1_500 }],
      bankAccount: '1200',
    })
    mount(undefined, 'card')

    expect(await screen.findByText('Rückzahlung, Zahlung vom 01.10.2026 storniert')).toBeDefined()
    // What is still open, in the figure and the line, not what was paid back.
    expect(screen.getAllByText(/^15,00\s€$/)).toHaveLength(2)
    expect(screen.queryByText(/^20,00\s€$/)).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Forderung an Hausverwaltung Süd GmbH verrechnen' }),
    ).toBeDefined()
  })

  it('offer nothing to press to whoever may only read payments', async () => {
    signedInAs(['payment.read'])
    mount()

    await screen.findByRole('table', { name: 'Offene Rechnungen und Guthaben' })

    expect(screen.queryByRole('button', { name: 'Zahlung erfassen' })).toBeNull()
    expect(screen.queryByRole('button', { name: /verrechnen/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /zurückzahlen/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /stornieren/ })).toBeNull()
  })
})

describe('the payments in the file of a customer (#1165)', () => {
  const settled = (over: Record<string, unknown>) => ({
    ...credit,
    creditCents: 0,
    spread: { invoices: [], refundedCents: 0, creditCents: 0 },
    onInvoice: false,
    reversedOn: null,
    ...over,
  })
  const payments = [
    { ...credit, paymentId: 'p-9', reversedOn: null },
    settled({
      paymentId: 'p-8',
      receivedOn: '2026-09-22',
      paymentCents: 12_000,
      spread: { invoices: [], refundedCents: 12_000, creditCents: 0 },
    }),
    settled({
      paymentId: 'p-7',
      receivedOn: '2026-06-02',
      paymentCents: 38_000,
      spread: {
        invoices: [{ number: 'RE-2026-0142', amountCents: 38_000 }],
        refundedCents: 0,
        creditCents: 0,
      },
      onInvoice: true,
      reversedOn: '2026-06-03',
    }),
  ]

  beforeEach(() => {
    serverSays('GET', '/payments?customerId=c-2', payments)
  })

  it('lists each payment with where it went and how it stands, a reversed one without a button', async () => {
    signedInAs()
    mount(undefined, 'payments')

    expect(await screen.findByText(/^Ohne Rechnung, zurückgezahlt 120,00\s€$/)).toBeDefined()
    expect(
      screen.getByText(/^RE-2026-0142 mit 380,00\s€, storniert am 03\.06\.2026$/),
    ).toBeDefined()
    expect(screen.getByText(/^RE-2026-0219 mit 1\.244,70\s€, Guthaben 50,00\s€$/)).toBeDefined()
    expect(screen.getAllByRole('button', { name: /stornieren$/ })).toHaveLength(2)
    expect(
      screen.queryByRole('button', { name: /Zahlung vom 02\.06\.2026 über 380,00\s€ stornieren/ }),
    ).toBeNull()
  })

  it('reverses one paid back in full, its refund with it, and asks the server only once confirmed', async () => {
    signedInAs()
    serverSays('POST', '/payments/p-8/reversal', { id: 'p-8', reversedOn: '2026-10-09' })
    mount(undefined, 'payments')

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: /Zahlung vom 22\.09\.2026 über 120,00\s€ stornieren/,
      }),
    )

    const asking = await screen.findByRole('alertdialog', { name: 'Zahlung stornieren' })

    expect(asking.textContent).toContain(
      'zurückgezahlt 120,00 €. Das Storno bucht die Zahlung mit allem zurück, was aus ihr gebucht ist, auch die Rückzahlung. Die Buchungen bleiben im Journal stehen.',
    )
    expect(asking.textContent).not.toContain('Guthaben entfällt')
    expect(calls.some((call) => call.path === '/payments/p-8/reversal')).toBe(false)

    await person.click(within(asking).getByRole('button', { name: 'Stornieren' }))

    await waitFor(() => {
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/payments/p-8/reversal')
          ?.body,
      ).toEqual({ creditCents: 0 })
    })
  })

  it('offers no reversal to whoever only reads payments', async () => {
    signedInAs(['payment.read'])
    mount(undefined, 'payments')

    expect(await screen.findByText(/^Ohne Rechnung, zurückgezahlt 120,00\s€$/)).toBeDefined()
    expect(screen.queryAllByRole('button', { name: /stornieren$/ })).toHaveLength(0)
  })
})
