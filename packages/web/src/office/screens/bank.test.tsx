import type { BankProposal } from '@opengewerk/domain'
import { today } from '@opengewerk/platform-web/format'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import {
  type BankFetching,
  bankKey,
  type BankTransactionRow,
  type BankView,
} from '../../session/bank.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { BankScreen, fetchedAt, proposalText } from './bank.js'

/** The bank account of the business (#333), on the screen. */

/** How often the page changed its account or its tenant. */
const page = vi.hoisted(() => ({ turn: 0 }))

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useSyncStatus: () => ({ online: true }),
  accountTurn: () => page.turn,
  stillTurn: (turn: number) => turn === page.turn,
}))

const invoice: BankProposal = {
  kind: 'receivables',
  customerId: 'c-1',
  customerName: 'Familie Berg',
  shares: [
    {
      documentId: 'd-1',
      number: 'RE-1',
      openCents: 119_000,
      amountCents: 116_620,
      discountCents: 2_380,
    },
  ],
  restCents: 0,
  reason: 'Rechnung RE-1 im Verwendungszweck, der Betrag stimmt abzüglich Skonto',
  exact: true,
}

const row = (change: Partial<BankTransactionRow> = {}): BankTransactionRow => ({
  id: 't-1',
  accountId: 'a-1',
  bookedOn: '2026-11-20' as never,
  amountCents: 116_620,
  partnerName: 'Thomas Berg',
  partnerIban: null,
  purpose: 'RE-1',
  ignored: false,
  openCents: 116_620,
  links: [],
  proposals: [invoice],
  cashLines: [],
  ...change,
})

const view = (transactions: readonly BankTransactionRow[], change: Partial<BankView> = {}) => ({
  accounts: [{ id: 'a-1', name: 'Girokonto', iban: 'DE02120300000000202051' }],
  transactions,
  total: 3,
  openTotal: transactions.length,
  rules: [],
  chart: 'skr03' as const,
  chargesAccount: '4970',
  transitAccount: '1360',
  scanned: true,
  ...change,
})

let calls: { readonly method: string; readonly path: string; readonly body: unknown }[]
let answers: Map<string, unknown>
/** The names of the files the server takes for no statement. */
let refused: Set<string>
/** With what the server answers a question for the bank instead of its content. */
let failing: number | null
/** What the server says to every change, where it takes none. */
let declined: string | null
/** With what it says so. */
let refusedWith: number
/** What the answer to a change waits for. */
let held: Promise<void> | null
/** What the answer to a question waits for, by its path. */
let slow: Map<string, Promise<void>>

const mayAll = [
  'journal.read',
  'journal.write',
  'payment.read',
  'payment.write',
  'incoming_invoice.read',
]

function signedInAs(rights: readonly string[]) {
  answers.set('/api/auth/get-session', {
    user: { id: 'u-1', email: 'buch@nord.example.de', name: 'Bea Buch' },
    session: { activeTenantId: 't-1' },
  })
  answers.set('/auth/tenants', [aTenantChoice(['bookkeeping'], { rights: [...rights] })])
}

const shown = (queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })) =>
  render(
    <QueryClientProvider client={queries}>
      <InRouter>
        <BankScreen />
      </InRouter>
    </QueryClientProvider>,
  )
const sent = () =>
  calls.filter((call) => call.method !== 'GET').map((call) => [call.method, call.path, call.body])

beforeEach(() => {
  calls = []
  refused = new Set()
  failing = null
  declined = null
  refusedWith = 422
  held = null
  slow = new Map()
  answers = new Map<string, unknown>([['/bank?show=open&page=0', view([row()])]])
  signedInAs(mayAll)
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      method,
      path,
      body:
        typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : (init?.body ?? null),
    })

    if (refused.has(new Headers(init?.headers).get('X-File-Name') ?? '')) {
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Das ist kein Kontoauszug.' }), { status: 422 }),
      )
    }

    if (failing !== null && method === 'GET' && path.startsWith('/bank?')) {
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Das geht gerade nicht.' }), { status: failing }),
      )
    }

    if (declined !== null && method !== 'GET') {
      const answer = new Response(JSON.stringify({ message: declined }), {
        status: refusedWith,
      })

      return (held ?? Promise.resolve()).then(() => answer)
    }

    const answer = method === 'GET' ? answers.get(path) : (answers.get(`${method} ${path}`) ?? null)

    return ((method === 'GET' ? slow.get(path) : held) ?? Promise.resolve()).then(() =>
      method !== 'GET' && answer === null
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify(answer ?? {}), { status: answer === undefined ? 404 : 200 }),
    )
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('a proposal', () => {
  it('says what it books, with the discount and what is left over', () => {
    const text = (proposal: BankProposal, amountCents = 116_620) =>
      proposalText(proposal, amountCents).replaceAll('\u00a0', ' ')

    expect(text(invoice)).toBe('Zahlung von Familie Berg: RE-1 1.166,20 €, Skonto 23,80 €')
    expect(text({ ...invoice, restCents: 500 })).toContain('; Guthaben 5,00 €')
    expect(
      text({ kind: 'account', account: '4970', text: 'Gebühr', reason: '', exact: true }),
    ).toBe('Konto 4970, Gebühr')

    const supplier = {
      kind: 'payables',
      supplierName: 'Müller',
      payments: [
        {
          invoiceId: 'i-1',
          number: 'RG-7',
          openCents: 5_000,
          amountCents: 5_000,
          discountCents: 0,
        },
      ],
      reason: '',
      exact: true,
    } as const

    expect(text(supplier, -5_000)).toBe('Zahlung an Müller: RG-7 50,00 €')
    expect(text(supplier, 5_000)).toBe('Gutschrift von Müller: RG-7 50,00 €')
  })

  it('is booked with one click, with its figures and nothing else', async () => {
    shown()
    await userEvent.click(await screen.findByRole('button', { name: 'Buchen' }))
    await waitFor(() => {
      expect(sent()).toEqual([
        [
          'POST',
          '/bank/transactions/t-1/receivables',
          {
            openCents: 116_620,
            customerId: 'c-1',
            shares: [
              { documentId: 'd-1', openCents: 119_000, amountCents: 116_620, discountCents: 2_380 },
            ],
          },
        ],
      ])
    })
  })

  it('that was recorded before is only put to the transaction', async () => {
    answers.set(
      '/bank?show=open&page=0',
      view([
        row({
          proposals: [
            {
              kind: 'recorded',
              recorded: { kind: 'payment', ids: ['p-9', 'p-10'], label: 'Familie Berg' },
              reason: 'Schon gebucht in 2 Buchungen, Betrag und Tag passen',
              exact: true,
            },
          ],
        }),
      ]),
    )
    shown()
    await userEvent.click(await screen.findByRole('button', { name: 'Zuordnen' }))
    await waitFor(() => {
      expect(sent()).toEqual([
        [
          'POST',
          '/bank/transactions/t-1/links',
          { openCents: 116_620, kind: 'payment', ids: ['p-9', 'p-10'] },
        ],
      ])
    })
  })
})

describe('by hand', () => {
  it('a transaction names the account for charges of the chart the business has', async () => {
    answers.set(
      '/bank?show=open&page=0',
      view([row({ amountCents: -890, openCents: -890, proposals: [] })], {
        chart: 'skr04',
        chargesAccount: '6855',
      }),
    )
    shown()
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Von Hand buchen' }))
    expect(screen.getByText(/^Etwa 6855 für Bankgebühren\./)).toBeTruthy()
  })

  it('a transaction goes on an account, and is remembered only where somebody asks for it', async () => {
    answers.set(
      '/bank?show=open&page=0',
      view([row({ amountCents: -890, openCents: -890, proposals: [], partnerName: 'Volksbank' })]),
    )
    shown()

    const user = userEvent.setup()
    const open = async () => {
      await user.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))

      return within(screen.getByRole('dialog'))
    }
    const first = await open()

    await user.click(first.getByRole('button', { name: 'Buchen' }))
    expect(first.getByRole('alert').textContent).toContain('Konto und Text')
    await user.type(first.getByLabelText(/^Konto/), '4970')
    await user.type(first.getByLabelText(/^Text/), 'Gebühr')
    await user.click(first.getByRole('button', { name: 'Buchen' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    const second = await open()

    await user.type(second.getByLabelText(/^Konto/), '4970')
    await user.type(second.getByLabelText(/^Text/), 'Gebühr')
    await user.click(second.getByRole('checkbox'))
    await user.click(second.getByRole('button', { name: 'Buchen' }))
    await waitFor(() => {
      expect(sent()).toEqual(
        [null, 'Volksbank'].map((remember) => [
          'POST',
          '/bank/transactions/t-1/booking',
          { openCents: -890, account: '4970', text: 'Gebühr', remember, cashEntryId: null },
        ]),
      )
    })
  })

  it('a transaction in transit says which line of the cash book it settles, or none', async () => {
    // Also of one booked in part, which has no proposal any more.
    answers.set(
      '/bank?show=open&page=0',
      view([
        row({
          openCents: 50_000,
          proposals: [],
          cashLines: [
            { id: 'k-12', number: 12, on: '2026-11-19' as never, amountCents: 50_000 },
            { id: 'k-9', number: 9, on: '2026-11-17' as never, amountCents: 50_000 },
          ],
        }),
      ]),
    )
    shown()

    const user = userEvent.setup()
    const lines = () => screen.queryByLabelText<HTMLSelectElement>('Zeile im Kassenbuch')

    for (const choice of [null, 'Nr. 9 vom 17.11.2026', 'Keine davon']) {
      await user.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))

      const form = within(screen.getByRole('dialog'))

      await user.type(form.getByLabelText(/^Konto/), '136')
      expect(lines()).toBeNull()
      await user.type(form.getByLabelText(/^Konto/), '0')
      expect([...(lines()?.options ?? [])].map(({ text }) => text)).toEqual([
        'Nr. 12 vom 19.11.2026',
        'Nr. 9 vom 17.11.2026',
        'Keine davon',
      ])

      if (choice !== null) {
        await user.selectOptions(lines() as HTMLSelectElement, choice)
      }

      expect(form.queryByText(/^Sie ist damit erledigt/) === null).toBe(choice === 'Keine davon')

      await user.type(form.getByLabelText(/^Text/), 'Bargeld')
      await user.click(form.getByRole('button', { name: 'Buchen' }))
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
      })
    }

    // Each for what is open, and not for all of the transaction.
    expect(sent().map(([, , body]) => body)).toMatchObject([
      { openCents: 50_000, cashEntryId: 'k-12' },
      { openCents: 50_000, cashEntryId: 'k-9' },
      { openCents: 50_000, cashEntryId: null },
    ])
  })

  it.each([
    ['chosen', 'k-9', [12], [12, 9]],
    ['there from the beginning', 'k-12', [9], [12, 9]],
    ['there once the list brought it', 'k-12', [9], []],
  ])(
    'a line of the cash book %s, settled since, gives way to no other unasked',
    async (_, stood, others, first) => {
      const line = (number: number) => ({
        id: `k-${String(number)}`,
        number,
        on: '2026-11-19' as never,
        amountCents: 50_000,
      })
      const withLines = (...numbers: readonly number[]) =>
        view([row({ proposals: [], cashLines: numbers.map(line) })])
      const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

      answers.set('/bank?show=open&page=0', withLines(...first))
      shown(queries)

      const user = userEvent.setup()

      await user.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))

      const form = within(screen.getByRole('dialog'))
      const lines = () => form.getByLabelText<HTMLSelectElement>('Zeile im Kassenbuch')
      const offered = () => [...lines().options].map(({ text }) => text)

      await user.type(form.getByLabelText(/^Konto/), '1360')
      await user.type(form.getByLabelText(/^Text/), 'Bargeld')
      answers.set('/bank?show=open&page=0', withLines(12, 9))
      await act(() => queries.invalidateQueries())
      await waitFor(() => {
        expect(lines().value).toBe('k-12')
      })

      if (lines().value !== stood) {
        await user.selectOptions(lines(), stood)
      }

      for (const left of [others, []]) {
        answers.set('/bank?show=open&page=0', withLines(...left))
        await act(() => queries.invalidateQueries())
        await waitFor(() => {
          expect(offered()).toEqual([
            'Nicht mehr offen',
            ...left.map((number) => `Nr. ${String(number)} vom 19.11.2026`),
            'Keine davon',
          ])
        })
        expect(lines().value).toBe(stood)
        await user.click(form.getByRole('button', { name: 'Buchen' }))
        expect(form.getByRole('alert').textContent).toContain('nicht mehr offen')
        expect(sent()).toEqual([])
      }

      await user.selectOptions(lines(), 'Keine davon')
      await user.click(form.getByRole('button', { name: 'Buchen' }))
      await waitFor(() => {
        expect(sent()).toMatchObject([['POST', expect.anything(), { cashEntryId: null }]])
      })
    },
  )

  it('a booking of the journal takes the line of the cash book along that it settles', async () => {
    const recorded = (change: object): BankProposal => ({
      kind: 'recorded',
      recorded: { kind: 'entry', ids: ['e-1'], label: 'Bargeld', ...change },
      reason: 'Schon gebucht',
      exact: true,
    })

    for (const change of [{ cashEntryId: 'k-12' }, {}]) {
      answers.set('/bank?show=open&page=0', view([row({ proposals: [recorded(change)] })]))

      const { unmount } = shown()

      await userEvent.setup().click(await screen.findByRole('button', { name: 'Zuordnen' }))
      await waitFor(() => {
        expect(sent().at(-1)).toEqual([
          'POST',
          '/bank/transactions/t-1/links',
          { openCents: 116_620, kind: 'entry', ids: ['e-1'], ...change },
        ])
      })
      unmount()
    }
  })

  it('takes no other word while it is booked, and does again once it is refused', async () => {
    let answered = () => undefined as void

    declined = 'Dieses Konto gibt es nicht.'
    held = new Promise((resolve) => {
      answered = resolve
    })
    shown()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))

    const form = within(screen.getByRole('dialog'))
    const text = () => form.getByLabelText<HTMLInputElement>(/^Text/)

    await user.type(form.getByLabelText(/^Konto/), '4970')
    await user.type(text(), 'Gebühr')
    await user.click(form.getByRole('button', { name: 'Buchen' }))
    await user.type(text(), ' vom November')
    expect(text().value).toBe('Gebühr')
    answered()
    await form.findByRole('alert')
    await user.type(text(), ' vom November')
    expect(text().value).toBe('Gebühr vom November')
  })

  it('pays an invoice of a supplier with no more than is open', async () => {
    answers.set(
      '/bank?show=open&page=0',
      view([row({ amountCents: -20_000, openCents: -20_000, proposals: [] })]),
    )
    answers.set('/incoming-invoices/proposal', [
      { id: 'i-1', number: 'RG-1', supplierName: 'Müller', creditNote: false, openCents: 11_900 },
      { id: 'i-2', number: 'GS-1', supplierName: 'Müller', creditNote: true, openCents: 5_000 },
    ])
    shown()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))

    const dialog = within(screen.getByRole('dialog'))

    await user.selectOptions(dialog.getByLabelText('Buchen auf'), 'eine Eingangsrechnung')
    await dialog.findByRole('option', { name: /RG-1/ })
    // A credit note is settled by money that comes in.
    expect(dialog.queryByRole('option', { name: /GS-1/ })).toBeNull()
    await user.selectOptions(dialog.getByLabelText('Rechnung'), 's i-1')
    await user.click(dialog.getByRole('button', { name: 'Buchen' }))
    await waitFor(() => {
      expect(sent()).toEqual([
        [
          'POST',
          '/bank/transactions/t-1/payables',
          {
            openCents: -20_000,
            payments: [
              { invoiceId: 'i-1', openCents: 11_900, amountCents: 11_900, discountCents: 0 },
            ],
          },
        ],
      ])
    })
  })

  it.each([
    [
      'a customer',
      20_000,
      'eine offene Rechnung',
      'c d-1',
      'receivables',
      {
        customerId: 'c-1',
        shares: [{ documentId: 'd-1', openCents: 50_000, amountCents: 20_000, discountCents: 0 }],
      },
    ],
    [
      'a supplier',
      -20_000,
      'eine Eingangsrechnung',
      's i-1',
      'payables',
      {
        payments: [{ invoiceId: 'i-1', openCents: 50_000, amountCents: 20_000, discountCents: 0 }],
      },
    ],
  ])('pays an invoice of %s with no more than moved', async (_, cents, what, which, path, body) => {
    answers.set(
      '/bank?show=open&page=0',
      view([row({ amountCents: cents, openCents: cents, proposals: [] })]),
    )
    answers.set('/payments/open-items', {
      invoices: [
        {
          documentId: 'd-1',
          number: 'RE-1',
          customerId: 'c-1',
          customerName: 'Thomas Berg',
          openCents: 50_000,
        },
      ],
      credits: [],
    })
    answers.set('/incoming-invoices/proposal', [
      { id: 'i-1', number: 'RG-1', supplierName: 'Müller', creditNote: false, openCents: 50_000 },
    ])
    shown()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))

    const dialog = within(screen.getByRole('dialog'))

    await user.selectOptions(dialog.getByLabelText('Buchen auf'), what)
    await dialog.findByRole('option', { name: /-1, / })
    await user.selectOptions(dialog.getByLabelText('Rechnung'), which)
    await user.click(dialog.getByRole('button', { name: 'Buchen' }))
    await waitFor(() => {
      expect(sent()).toMatchObject([
        ['POST', `/bank/transactions/t-1/${path}`, { openCents: cents, ...body }],
      ])
    })
  })
})

describe('the open invoices to choose from', () => {
  const chosen = async () => {
    answers.set('/bank?show=open&page=0', view([row({ proposals: [] })]))
    shown()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))

    const dialog = within(screen.getByRole('dialog'))

    await user.selectOptions(dialog.getByLabelText('Buchen auf'), 'eine offene Rechnung')

    return { user, dialog }
  }

  it('are not said to be none where they could not be read, and are read once more', async () => {
    answers.set('/payments/open-items', { invoices: [], credits: [] })

    const { user, dialog } = await chosen()

    // Those of the suppliers answered with an error.
    expect(await dialog.findByRole('option', { name: 'Nicht geladen' })).toBeTruthy()
    await user.click(await dialog.findByRole('button', { name: 'Noch einmal laden' }))
    expect(dialog.queryByRole('option', { name: 'Keine offen' })).toBeNull()
    answers.set('/incoming-invoices/proposal', [])
    await user.click(await dialog.findByRole('button', { name: 'Noch einmal laden' }))
    expect(await dialog.findByRole('option', { name: 'Keine offen' })).toBeTruthy()
    expect(dialog.queryByRole('status')).toBeNull()
  })

  it('of customers that could not be read are no trouble for money that went out', async () => {
    answers.set('/incoming-invoices/proposal', [])
    answers.set(
      '/bank?show=open&page=0',
      view([
        row({ proposals: [] }),
        row({ id: 't-2', amountCents: -20_000, openCents: -20_000, proposals: [] }),
      ]),
    )
    shown()

    const user = userEvent.setup()
    const opened = async (at: number, what: string) => {
      const buttons = await screen.findAllByRole('button', { name: 'Von Hand buchen' })

      await user.click(buttons[at]!)

      const dialog = within(screen.getByRole('dialog'))

      await user.selectOptions(dialog.getByLabelText('Buchen auf'), what)

      return dialog
    }
    const cameIn = await opened(0, 'eine offene Rechnung')

    await cameIn.findByRole('button', { name: 'Noch einmal laden' })
    await user.click(cameIn.getByRole('button', { name: 'Abbrechen' }))

    const wentOut = await opened(1, 'eine Eingangsrechnung')

    expect(await wentOut.findByRole('option', { name: 'Keine offen' })).toBeTruthy()
    expect(wentOut.queryByRole('button', { name: 'Noch einmal laden' })).toBeNull()
  })

  it('promise a credit only for what a customer paid', async () => {
    answers.set('/payments/open-items', {
      invoices: [
        {
          documentId: 'd-1',
          number: 'RE-1',
          customerId: 'c-1',
          customerName: 'Berg',
          openCents: 5,
        },
      ],
      credits: [],
    })
    answers.set('/incoming-invoices/proposal', [
      { id: 'i-2', number: 'GS-1', supplierName: 'Müller', creditNote: true, openCents: 5_000 },
    ])

    const { user, dialog } = await chosen()

    await dialog.findByRole('option', { name: /GS-1/ })
    await user.selectOptions(dialog.getByLabelText(/^Rechnung/), 's i-2')
    expect(dialog.queryByText(/Guthaben des Kunden/)).toBeNull()
    expect(dialog.getByText(/bleibt offen/)).toBeTruthy()
    await user.selectOptions(dialog.getByLabelText(/^Rechnung/), 'c d-1')
    expect(dialog.getByText(/Guthaben des Kunden/)).toBeTruthy()
  })
})

describe('what is done', () => {
  it('offers no booking, and lets only go of what was booked before', async () => {
    answers.set(
      '/bank?show=open&page=0',
      view([
        row({
          openCents: 0,
          proposals: [],
          links: [
            {
              id: 'l-1',
              kind: 'payment',
              amountCents: 100,
              label: 'Berg',
              made: true,
              hidden: false,
            },
            {
              id: 'l-2',
              kind: 'entry',
              amountCents: 100,
              label: 'Miete',
              made: false,
              hidden: false,
            },
            {
              id: 'l-3',
              kind: 'refund',
              amountCents: 100,
              label: 'gesperrter oder gelöschter Kunde',
              made: false,
              hidden: true,
            },
          ],
        }),
      ]),
    )
    shown()
    await screen.findByText(/Zahlung von Berg/)
    expect(screen.queryByRole('button', { name: 'Buchen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Von Hand buchen' })).toBeNull()
    // Nor what belongs to a customer nobody is to be told of.
    expect(screen.getByText(/Rückzahlung an gesperrter oder gelöschter Kunde/)).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /lösen$/ })).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Zuordnung zu Miete lösen' }))
    await waitFor(() => {
      expect(sent()).toEqual([['DELETE', '/bank/transactions/t-1/links/l-2', {}]])
    })
  })

  it('says what a statement brought, and what was refused', async () => {
    answers.set('POST /bank/statements', { added: 12, known: 3 })
    shown()
    await screen.findByRole('button', { name: 'Kontoauszug einlesen' })
    await userEvent.upload(
      screen.getByLabelText('Kontoauszüge auswählen'),
      new File(['<Document/>'], 'auszug.xml', { type: 'application/xml' }),
    )
    expect((await screen.findByRole('status')).textContent).toBe(
      '„auszug.xml“: 12 neue Umsätze, 3 waren schon da.',
    )
    // One refused stops nothing: the next one is read in all the same.
    refused.add('kaputt.xml')
    await userEvent.upload(screen.getByLabelText('Kontoauszüge auswählen'), [
      new File(['x'], 'kaputt.xml', { type: 'application/xml' }),
      new File(['<Document/>'], 'gut.xml', { type: 'application/xml' }),
    ])
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        '„kaputt.xml“: Das ist kein Kontoauszug. „gut.xml“: 12 neue Umsätze, 3 waren schon da.',
      )
    })
  })

  it('reads no file into the tenant somebody changed to meanwhile', async () => {
    answers.set('POST /bank/statements', { added: 12, known: 3 })
    shown()
    await screen.findByRole('button', { name: 'Kontoauszug einlesen' })

    const send = globalThis.fetch

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const answer = await send(path, init)

      if (init?.method === 'POST') {
        page.turn += 1
      }

      return answer
    })
    await userEvent.upload(screen.getByLabelText('Kontoauszüge auswählen'), [
      new File(['<Document/>'], 'erster.xml', { type: 'application/xml' }),
      new File(['<Document/>'], 'zweiter.xml', { type: 'application/xml' }),
    ])
    await waitFor(() => {
      expect(sent()).toHaveLength(1)
    })
    // Long enough for a second one to have gone out.
    await act(() => new Promise((done) => setTimeout(done, 50)))
    expect(sent()).toHaveLength(1)
  })

  it('leaves no empty page behind once its last transaction is booked', async () => {
    const page = (number: number) => `/bank?show=open&page=${String(number)}`

    answers.set(page(0), view([row()], { total: 51, openTotal: 51 }))
    answers.set(page(1), view([row({ id: 't-51', partnerName: 'Letzter' })], { openTotal: 51 }))

    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    shown(queries)
    await userEvent.click(await screen.findByRole('button', { name: 'Ältere' }))
    await screen.findByText('Letzter')
    answers.set(page(0), view([row()], { total: 51, openTotal: 50 }))
    answers.set(page(1), view([], { total: 51, openTotal: 50 }))
    await userEvent.click(screen.getByRole('button', { name: 'Buchen' }))
    await screen.findByText('Thomas Berg')
    expect(screen.queryByText(/Alles gebucht/)).toBeNull()

    // Another statement brings one onto that page again: it is not empty any more.
    answers.set(page(0), view([row()], { total: 52, openTotal: 51 }))
    answers.set(
      page(1),
      view([row({ id: 't-52', partnerName: 'Neuer' })], { total: 52, openTotal: 51 }),
    )
    await act(() => queries.invalidateQueries())
    await userEvent.click(await screen.findByRole('button', { name: 'Ältere' }))
    await screen.findByText('Neuer')
  })
})

describe('read anew and not answered', () => {
  const again = 'Noch einmal laden'

  it.each([
    ['with transactions', () => view([row()])],
    ['without any', () => view([], { total: 0 })],
  ])('leaves what was read before, says so and asks again, %s', async (_, before) => {
    const user = userEvent.setup()
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    answers.set('/bank?show=open&page=0', before())
    shown(queries)

    const kept = await screen.findByText(before().total === 0 ? /^Noch kein Umsatz/ : 'Thomas Berg')

    expect(screen.queryByRole('button', { name: again })).toBeNull()
    failing = 500
    await act(() => queries.invalidateQueries())
    expect(kept.isConnected).toBe(true)

    failing = null
    await user.click(await screen.findByRole('button', { name: again }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: again })).toBeNull()
    })
    expect(kept.isConnected).toBe(true)
  })

  it('leaves nothing where the server says no to it now', async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    shown(queries)
    await screen.findByText('Thomas Berg')
    failing = 403
    await act(() => queries.invalidateQueries())
    expect(await screen.findByText('Das geht gerade nicht.')).toBeTruthy()
    expect(screen.queryByText('Thomas Berg')).toBeNull()
    expect(screen.queryByRole('button', { name: again })).toBeNull()
  })
})

describe('booked by somebody else meanwhile', () => {
  it('a transaction loses the form for it, and gets none back once it is open again', async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const now = async (change: Partial<BankTransactionRow>) => {
      answers.set('/bank?show=open&page=0', view([row(change)]))
      await act(() => queries.invalidateQueries())
    }

    shown(queries)
    await userEvent.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))
    expect(within(screen.getByRole('dialog')).queryByText(/Teil ist schon gebucht/)).toBeNull()
    // A part of it is booked: the rest still is, and that is what the form books now.
    await now({ openCents: 100 })
    expect(
      await within(screen.getByRole('dialog')).findByText(/schon gebucht. Offen sind noch 1,00/),
    ).toBeTruthy()
    await now({ openCents: 0 })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    await now({})
    expect(await screen.findByRole('button', { name: 'Von Hand buchen' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('refused, because somebody else booked it', () => {
  const done = 'Dieser Umsatz ist schon erledigt.'

  it.each([
    ['is told where it is gone from the list', view([row({ id: 't-2' })]), 'Thomas Berg, '],
    ['is told at the transaction where it stands there still', view([row({ openCents: 0 })]), ''],
  ])('%s, from the form and from a proposal', async (_, after, who) => {
    const user = userEvent.setup()
    const refusal = () => screen.getAllByRole('alert').map((each) => each.textContent)

    declined = done

    for (const byHand of [true, false]) {
      answers.set('/bank?show=open&page=0', view([row()]))
      shown()

      if (byHand) {
        await user.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))

        const dialog = within(screen.getByRole('dialog'))

        await user.type(dialog.getByLabelText(/^Konto/), '4970')
        await user.type(dialog.getByLabelText(/^Text/), 'Gebühr')
      } else {
        await screen.findByRole('button', { name: 'Buchen' })
      }

      answers.set('/bank?show=open&page=0', after)
      await user.click(
        byHand
          ? within(screen.getByRole('dialog')).getByRole('button', { name: 'Buchen' })
          : screen.getByRole('button', { name: 'Buchen' }),
      )
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(refusal()).toEqual([expect.stringMatching(new RegExp(`^${who}.*${done}$`))])
      })
      expect(refusal()[0]?.startsWith(done)).toBe(who === '')

      // Of another list it says nothing.
      if (who !== '') {
        await user.click(screen.getByRole('button', { name: /^Offen/ }))
        expect(screen.queryByRole('alert')).toBeNull()
      }

      cleanup()
    }
  })
})

describe('a refusal that leaves the transaction open', () => {
  it('is said once, where it was asked for, and goes with the form', async () => {
    declined = 'Das passt nicht mehr zu diesem Umsatz.'
    shown()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Buchen' }))
    expect((await screen.findByRole('alert')).textContent).toBe(declined)
    await user.click(screen.getByRole('button', { name: 'Von Hand buchen' }))
    expect(screen.queryByRole('alert')).toBeNull()

    const form = within(screen.getByRole('dialog'))

    await user.type(form.getByLabelText(/^Konto/), '4970')
    await user.type(form.getByLabelText(/^Text/), 'Gebühr')
    await user.click(form.getByRole('button', { name: 'Buchen' }))
    expect((await form.findByRole('alert')).textContent).toBe(declined)
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    await user.click(form.getByRole('button', { name: 'Abbrechen' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('without a connection', () => {
  afterEach(() => {
    onlineManager.setOnline(true)
  })

  it('no invoice is said to be open where none could be asked for', async () => {
    shown()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))
    onlineManager.setOnline(false)

    const form = within(screen.getByRole('dialog'))

    await user.selectOptions(form.getByLabelText('Buchen auf'), 'eine offene Rechnung')
    expect(await form.findByRole('option', { name: 'Wird geladen' })).toBeTruthy()
    expect(form.queryByRole('option', { name: 'Keine offen' })).toBeNull()
  })
})

describe('who may', () => {
  it('read a statement in is told where nothing checks it for viruses', async () => {
    const said = () => screen.queryByText(/läuft kein Virenscanner/)
    const seen = async (scanned: boolean, rights: readonly string[] = mayAll) => {
      cleanup()
      signedInAs(rights)
      // Also before the first statement, and that is the one it is said for.
      answers.set('/bank?show=open&page=0', view([], { total: 0, scanned }))
      shown()
      await screen.findByText(/^Noch kein Umsatz/)
    }

    await seen(false)
    expect(await screen.findByRole('button', { name: 'Kontoauszug einlesen' })).toBeTruthy()
    expect(said()).toBeTruthy()
    await seen(true)
    expect(said()).toBeNull()
    await seen(false, ['journal.read'])
    expect(said()).toBeNull()
  })

  it('book no more loses the form for it, too', async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    shown(queries)
    await userEvent.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    signedInAs(['journal.read', 'payment.read', 'incoming_invoice.read'])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(screen.getByText('Thomas Berg')).toBeTruthy()
  })

  it('names an account as somebody else did meanwhile, until a name is typed here', async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const named = async (name: string) => {
      const now = view([row()])

      answers.set('/bank?show=open&page=0', {
        ...now,
        accounts: now.accounts.map((account) => ({ ...account, name })),
      })
      await act(() => queries.invalidateQueries())
      // The form is called what the server says, whatever stands in its field.
      await screen.findByRole('form', { name })
    }
    const field = () =>
      within(screen.getByRole('region', { name: 'Konten' })).getByLabelText('Name')
    const rename = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Umbenennen' })

    shown(queries)
    await screen.findByText('Thomas Berg')
    await named('Geschäftskonto')
    expect(field()).toHaveProperty('value', 'Geschäftskonto')
    expect(rename().disabled).toBe(true)

    const user = userEvent.setup()

    await user.clear(field())
    await user.type(field(), 'Hauptkonto')
    await named('Konto Nord')
    expect(field()).toHaveProperty('value', 'Hauptkonto')
    expect(rename().disabled).toBe(false)
    // Named so by then, there is nothing left to do here, and the next name comes in again.
    await named('Hauptkonto')
    expect(rename().disabled).toBe(true)
    await named('Konto Süd')
    expect(field()).toHaveProperty('value', 'Konto Süd')
    // The server keeps no space at its ends, so neither does what is typed here.
    await user.type(field(), ' 2 ')
    await user.click(rename())
    expect(sent()).toEqual([['PATCH', '/bank/accounts/a-1', { name: 'Konto Süd 2' }]])
    await named('Konto Süd 2')
    await named('Konto West')
    expect(field()).toHaveProperty('value', 'Konto West')
    // And only a space more is the name it has already.
    await user.type(field(), ' ')
    await user.click(rename())
    await named('Konto Ost')
    expect(field()).toHaveProperty('value', 'Konto Ost')
  })

  it.each([
    ['saved', null],
    ['refused', 'Diesen Namen gibt es schon.'],
  ])(
    'keeps the name of an account typed while the one before is on its way, which is then %s',
    async (_, refusal) => {
      const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const field = () =>
        within(screen.getByRole('region', { name: 'Konten' })).getByLabelText<HTMLInputElement>(
          'Name',
        )
      const rename = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Umbenennen' })
      const user = userEvent.setup()
      const typed = async (name: string) => {
        await user.clear(field())
        await user.type(field(), name)
      }
      const named = (name: string) => {
        answers.set('/bank?show=open&page=0', {
          ...view([row()]),
          accounts: view([row()]).accounts.map((account) => ({ ...account, name })),
        })
      }
      let answered = () => undefined as void

      held = new Promise((resolve) => {
        answered = resolve
      })
      declined = refusal
      shown(queries)
      await screen.findByText('Thomas Berg')
      await typed('Hauptkonto')
      await user.click(rename())
      // Back to the name the account still has, which another one is about to replace.
      await typed('Girokonto')

      if (refusal === null) {
        named('Hauptkonto')
      }

      answered()
      await screen.findByRole('form', { name: refusal === null ? 'Hauptkonto' : 'Girokonto' })
      await waitFor(() => {
        expect(rename().disabled).toBe(refusal !== null)
      })
      expect(field().value).toBe('Girokonto')

      // Called so by then, it is no draft any more, and the next name comes in by itself.
      named('Girokonto')
      await act(() => queries.invalidateQueries())
      await screen.findByRole('form', { name: 'Girokonto' })
      named('Konto Nord')
      await act(() => queries.invalidateQueries())
      await screen.findByRole('form', { name: 'Konto Nord' })
      expect(field().value).toBe('Konto Nord')
    },
  )

  it('is read afresh with each visit, whatever was reversed elsewhere meanwhile', async () => {
    const queries = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
    })
    const asked = () => calls.filter((call) => call.path.startsWith('/bank?')).length

    shown(queries)
    await screen.findByText('Thomas Berg')
    expect(asked()).toBe(1)
    cleanup()
    shown(queries)
    await waitFor(() => {
      expect(asked()).toBe(2)
    })
  })

  it('not pay or not read invoices is offered none by hand, and asks for none', async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const asked = () =>
      calls
        .map((call) => call.path)
        .filter((path) => path === '/payments/open-items' || path === '/incoming-invoices/proposal')
    const having = async (...rights: readonly string[]) => {
      signedInAs(['journal.read', 'journal.write', ...rights])
      await act(() => queries.invalidateQueries())
    }
    const askedAfresh = async () => {
      calls = []
      await act(() => queries.invalidateQueries())

      return asked()
    }

    answers.set('/payments/open-items', {
      invoices: [
        {
          documentId: 'd-1',
          number: 'RE-1',
          customerId: 'c-1',
          customerName: 'Berg',
          openCents: 5_000,
        },
      ],
      credits: [],
    })
    answers.set('/incoming-invoices/proposal', [
      { id: 'i-2', number: 'GS-1', supplierName: 'Müller', creditNote: true, openCents: 5_000 },
    ])
    signedInAs(['journal.read', 'journal.write', 'payment.write', 'payment.read'])
    shown(queries)

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Von Hand buchen' }))

    const dialog = within(screen.getByRole('dialog'))
    const offered = () => dialog.queryAllByRole('option').map((each) => each.textContent)

    await user.selectOptions(dialog.getByLabelText('Buchen auf'), 'eine offene Rechnung')
    await dialog.findByRole('option', { name: /RE-1/ })
    expect(asked()).toEqual(['/payments/open-items'])

    // Those of customers are not shown any more, although they were read before.
    await having('payment.write', 'incoming_invoice.read')
    await dialog.findByRole('option', { name: /GS-1/ })
    expect(offered().filter((each) => each.includes('RE-1'))).toEqual([])
    expect(await askedAfresh()).toEqual(['/incoming-invoices/proposal'])
    await having('payment.write', 'payment.read')
    await dialog.findByRole('option', { name: /RE-1/ })
    expect(offered().filter((each) => each.includes('GS-1'))).toEqual([])

    // Without the right to pay there is only an account left, also in the form that is open.
    await having('payment.read', 'incoming_invoice.read')
    await waitFor(() => {
      expect(dialog.queryByLabelText('Buchen auf')).toBeNull()
    })
    expect(dialog.getByLabelText(/^Konto/)).toBeTruthy()
    expect(offered()).toEqual([])
    expect(await askedAfresh()).toEqual([])
  })

  it('only read books nothing, and who may not read sees nothing and asks for nothing', async () => {
    answers.set(
      '/bank?show=open&page=0',
      view(
        [
          row(),
          row({ id: 't-2', partnerName: 'Ohne Beleg', ignored: true, openCents: 0 }),
          row({
            id: 't-3',
            partnerName: 'Zugeordnet',
            openCents: 0,
            links: [
              {
                id: 'l-1',
                kind: 'entry',
                label: 'Miete',
                amountCents: 116_620,
                made: false,
                hidden: false,
              },
            ],
          }),
        ],
        {
          rules: [
            { id: 'r-1', contains: 'Miete', direction: 'out', account: '4210', text: 'Miete' },
          ],
        },
      ),
    )

    const changing = [
      'Kontoauszug einlesen',
      'Buchen',
      'Von Hand buchen',
      'Ohne Buchung',
      'Wieder öffnen',
      /lösen$/,
      'Umbenennen',
      /entfernen$/,
    ]

    // Who may book sees each of them, so that none is missing below for want of data.
    shown()
    await screen.findByText('Thomas Berg')

    for (const name of changing) {
      expect(screen.queryAllByRole('button', { name }), String(name)).not.toEqual([])
    }

    cleanup()
    signedInAs(['journal.read'])
    shown()
    await screen.findByText('Thomas Berg')

    for (const name of changing) {
      expect(screen.queryAllByRole('button', { name }), String(name)).toEqual([])
    }

    cleanup()
    calls = []
    signedInAs(['payment.read'])

    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    shown(queries)
    // Until the rights are known nobody has any, and the screen says the same.
    await waitFor(() => {
      const known = queries
        .getQueryCache()
        .getAll()
        .filter((each) => each.state.data !== undefined)

      expect(known).toHaveLength(2)
    })
    await act(() => new Promise((done) => setTimeout(done, 20)))
    expect(screen.getByText(/wer das Journal ansehen darf/)).toBeTruthy()
    expect(calls.filter((call) => call.path.startsWith('/bank'))).toEqual([])
  })
})

describe('fetching from the bank', () => {
  const path = '/bank?show=open&page=0'
  const button = { name: 'Jetzt abrufen' }
  const running = { name: 'Wird abgerufen …' }
  const never: BankFetching = {
    running: false,
    locked: false,
    last: null,
    failure: null,
    lastTry: false,
    balanceDiffers: false,
    missing: null,
  }
  /** Around noon in Germany today, whatever today is there. */
  const at = `${today()}T11:00:00.000Z`
  const stands = (change: Partial<BankFetching> = {}) => {
    answers.set(path, view([row()], { fetching: { ...never, ...change } }))
  }
  const said = () => document.body.textContent ?? ''

  it('has no button and no word where the business has no access', async () => {
    shown()

    const read = await screen.findByRole('button', { name: 'Kontoauszug einlesen' })

    await screen.findByText('Umsätze')
    expect(read).toBeTruthy()
    expect(screen.queryByRole('button', button)).toBeNull()
    expect(said()).not.toMatch(/abgerufen/)
    expect(said()).toContain('Umsätze aus dem Kontoauszug, jeder mit einem Vorschlag zum Buchen')
  })

  it('starts with a click, waits until it is through and shows what came', async () => {
    stands()
    shown()
    await screen.findByText('Noch nie abgerufen')
    expect(said()).toContain('Umsätze vom Konto, jeder mit einem Vorschlag zum Buchen')
    stands({ running: true })
    await userEvent.click(screen.getByRole('button', button))

    const waiting = await screen.findByRole('button', { name: 'Wird abgerufen …' })

    // Locked while it is in focus: it says so, and lets no press through.
    expect(waiting.getAttribute('aria-disabled')).toBe('true')
    await userEvent.click(waiting)
    expect(sent()).toEqual([['POST', '/bank/fetch', {}]])
    answers.set(
      path,
      view([row(), row({ id: 't-2', partnerName: 'Neu Dabei' })], {
        fetching: { ...never, last: { at, added: 5 } },
      }),
    )
    // Asked again by itself, every two seconds.
    await screen.findByText('Neu Dabei', {}, { timeout: 4000 })
    expect(said()).toMatch(/Zuletzt abgerufen: heute, \d\d?:\d\d Uhr, 5 neue Umsätze/)
    expect(screen.getByRole('button', button)).toBeTruthy()
    expect(sent()).toHaveLength(1)
  })

  it.each([
    [0, '0 neue Umsätze'],
    [1, '1 neuer Umsatz'],
    [5, '5 neue Umsätze'],
  ])('says of %i that they are new', async (added, text) => {
    stands({ last: { at, added } })
    shown()
    expect((await screen.findByText(text)).tagName).toBe('STRONG')
  })

  it('names the day and the hour as in Germany', () => {
    const now = '2026-12-29' as never

    expect(fetchedAt('2026-12-29T13:32:00Z', now)).toBe('heute, 14:32 Uhr')
    expect(fetchedAt('2026-12-28T23:30:00Z', now)).toMatch(/^heute, 0?0:30 Uhr$/)
    expect(fetchedAt('2026-12-28T13:32:00Z', now)).toBe('gestern, 14:32 Uhr')
    expect(fetchedAt('2026-07-01T12:32:00Z', now)).toBe('01.07.2026, 14:32 Uhr')
  })

  const unchanged = 'Deine Umsätze sind unverändert.'
  const notAgain = 'Zur Sicherheit versucht OpenGewerk es mit dieser PIN nicht noch einmal.'
  const readInstead = 'Bitte lies solange einen Kontoauszug ein.'
  const later = 'Bitte versuche es später noch einmal.'
  const laterOrReadIn =
    'Bitte versuche es später noch einmal oder lies solange einen Kontoauszug ein.'
  const lastTry =
    'Achtung: Kommt nach der nächsten Anmeldung keine klare Antwort, sperrt OpenGewerk den Abruf zur Sicherheit.'
  const balance =
    'Der Saldo der Bank passt nicht zu den Umsätzen. Vielleicht fehlt einer. Bitte vergleiche mit deinem Kontoauszug.'
  const somebody =
    'Es läuft schon ein Abruf. Jemand aus deinem Betrieb hat ihn gestartet. Bitte warte, bis er fertig ist. Danach siehst du hier die neuen Umsätze.'
  /** The place that is read out when it changes, with what stands in it beside the last success. */
  const told = () => {
    const place = document.querySelector('[aria-live="polite"]')

    return [...(place?.children ?? [])].slice(1).map((each) => each.textContent)
  }
  const refusal = `Die Bank hat die Anmeldung abgelehnt. ${notAgain} ${unchanged}`
  const unclear = `Es ist unklar, ob die Bank deine PIN angenommen hat. ${notAgain} ${unchanged}`
  const cache = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  /** What stands, the sentence, what to do now, and whether there is a click to make. */
  const outcomes: readonly [string, Partial<BankFetching>, string, string, boolean][] = [
    [
      'nobody there',
      { failure: 'unreachable' },
      `Die Bank ist gerade nicht erreichbar. ${unchanged}`,
      later,
      true,
    ],
    [
      'no answer',
      { failure: 'no_answer', lastTry: true },
      `Die Bank hat nicht geantwortet. ${unchanged}`,
      `${laterOrReadIn} ${lastTry}`,
      true,
    ],
    [
      'nobody there, with one try left',
      { failure: 'unreachable', lastTry: true },
      `Die Bank ist gerade nicht erreichbar. ${unchanged}`,
      `${laterOrReadIn} ${lastTry}`,
      true,
    ],
    [
      'an approval, with one try left',
      { failure: 'approval', lastTry: true },
      'Die Bank verlangt eine Freigabe. Das kann OpenGewerk noch nicht. Der Abruf ist beendet, deine Umsätze sind unverändert.',
      `${readInstead} ${lastTry}`,
      true,
    ],
    [
      'any other fault, with one try left',
      { failure: 'failed', lastTry: true },
      `Der Abruf hat nicht geklappt. ${unchanged}`,
      `${laterOrReadIn} ${lastTry}`,
      true,
    ],
    [
      'no answer once more',
      { locked: true, failure: 'no_answer' },
      `Es ist unklar, ob die Bank deine PIN angenommen hat. ${notAgain} ${unchanged}`,
      readInstead,
      false,
    ],
    [
      'no CAMT',
      { failure: 'no_camt' },
      'Deine Bank bietet für dieses Konto kein CAMT an. Ein Abruf ist deshalb nicht möglich. „Kontoauszug einlesen“ geht weiter, wenn deine Bank im Online-Banking eine CAMT-Datei anbietet.',
      '',
      false,
    ],
    [
      'an approval',
      { failure: 'approval' },
      'Die Bank verlangt eine Freigabe. Das kann OpenGewerk noch nicht. Der Abruf ist beendet, deine Umsätze sind unverändert.',
      readInstead,
      true,
    ],
    [
      'the question refused',
      { failure: 'refused' },
      `Die Bank hat den Abruf abgelehnt. ${unchanged}`,
      readInstead,
      true,
    ],
    ['the login refused', { locked: true, failure: 'refused' }, refusal, readInstead, false],
    [
      'a login nobody knows of',
      { locked: true, failure: 'unreadable' },
      unclear,
      readInstead,
      false,
    ],
    ['a lock after a fault', { locked: true, failure: 'failed' }, unclear, readInstead, false],
    ['a lock and nothing more', { locked: true }, unclear, readInstead, false],
    [
      'nonsense',
      { failure: 'unreadable' },
      `Die Antwort der Bank lässt sich nicht lesen. ${unchanged}`,
      readInstead,
      true,
    ],
    [
      'another account',
      { failure: 'no_account' },
      `Die Bank kennt das Konto zu diesem Zugang nicht. ${unchanged}`,
      readInstead,
      true,
    ],
    [
      'any other fault',
      { failure: 'failed' },
      `Der Abruf hat nicht geklappt. ${unchanged}`,
      later,
      true,
    ],
  ]

  it.each(outcomes)(
    'says after %s what it was and what to do, and that alone',
    async (_, change, sentence, advice, open) => {
      stands(change)
      shown()

      const click = await screen.findByRole('button', button)
      const whole = [sentence, advice].filter(Boolean).join(' ')

      expect(told()).toEqual([whole])
      expect((click as HTMLButtonElement).disabled).toBe(!open)
      // A button that is off says why to whoever hears the page.
      expect(
        document.getElementById(click.getAttribute('aria-describedby') ?? '')?.textContent,
      ).toBe(open ? undefined : whole)
      await userEvent.click(click)
      expect(sent()).toEqual(open ? [['POST', '/bank/fetch', {}]] : [])
      // Whatever the bank does, a statement can be read in.
      expect(
        (screen.getByRole('button', { name: 'Kontoauszug einlesen' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false)
    },
  )

  it.each(outcomes)(
    'tells who only reads after %s what it was, and nothing to do',
    async (_, change, sentence) => {
      signedInAs(['journal.read'])
      stands(change)
      shown()
      await screen.findByText(sentence)
      expect(told()).toEqual([sentence])
      expect(screen.queryByRole('button', button)).toBeNull()
      expect(screen.queryByRole('button', { name: 'Kontoauszug einlesen' })).toBeNull()
    },
  )

  it('warns of the balance, behind what went wrong and not while a fetch runs', async () => {
    const last = { at, added: 5 }

    stands({ last, balanceDiffers: true })
    shown()
    await screen.findByText(balance)
    expect(told()).toEqual([balance])
    cleanup()

    stands({ last, balanceDiffers: true, failure: 'unreachable' })
    shown()
    await screen.findByText(balance)
    expect(told()).toEqual([`Die Bank ist gerade nicht erreichbar. ${unchanged} ${later}`, balance])
    // The last success stays where it is.
    expect(said()).toContain('5 neue Umsätze')
    cleanup()

    stands({ last, balanceDiffers: true, running: true })
    shown()
    await screen.findByText(somebody)
    expect(told()).toEqual([somebody])
  })

  it('names the days that are missing until somebody says that they are read in', async () => {
    const last = { at, added: 5 }
    const missing = { from: '2026-01-01' as never, until: '2026-11-28' as never }
    const sentence =
      'Vom 01.01.2026 bis 28.11.2026 hat die Bank nicht für alle Tage Umsätze geliefert.'
    const advice = 'Bitte lies für diese Zeit einen Kontoauszug ein.'
    const readIn = { name: 'Ist eingelesen' }

    // Also while another fetch runs, which does not bring them.
    stands({ last, missing, running: true })
    shown()
    await screen.findByText(`${sentence} ${advice}`)
    cleanup()

    stands({ last, missing })
    shown()

    const click = await screen.findByRole('button', readIn)

    declined = 'Das ging nicht.'
    await userEvent.click(click)
    expect((await screen.findByRole('alert')).textContent).toBe(declined)
    expect(said()).toContain(sentence)

    declined = null
    stands({ last })
    await userEvent.click(screen.getByRole('button', readIn))
    await waitFor(() => {
      expect(said()).not.toContain(sentence)
    })
    expect(sent().at(-1)).toEqual(['POST', '/bank/missing-days/read-in', missing])
    cleanup()

    signedInAs(['journal.read'])
    stands({ last, missing: { from: missing.until, until: missing.until } })
    shown()
    await screen.findByText('Für den 28.11.2026 hat die Bank keine Umsätze mehr geliefert.')
    expect(said()).not.toContain(advice)
    expect(screen.queryByRole('button', readIn)).toBeNull()
  })

  it('says that somebody else fetches, until that is through', async () => {
    stands({ running: true, failure: 'failed' })
    shown()
    await screen.findByText(somebody)
    expect(told()).toEqual([somebody])
    expect(screen.getByRole('button', { name: 'Wird abgerufen …' })).toBeTruthy()
    stands({ last: { at, added: 5 } })
    await screen.findByText('5 neue Umsätze', {}, { timeout: 4000 })
    expect(told()).toEqual([])
  })

  it('says it to whoever clicked too late, and not to whoever began it', async () => {
    stands()
    shown()
    await screen.findByText('Noch nie abgerufen')
    refusedWith = 409
    declined = 'Es läuft schon ein Abruf.'
    stands({ running: true })
    await userEvent.click(screen.getByRole('button', button))
    await screen.findByText(somebody)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not tell whoever clicked that somebody did, before the answer or after', async () => {
    const queries = cache()
    let answer = () => {}

    held = new Promise((resolve) => {
      answer = resolve
    })
    stands()
    shown(queries)
    await screen.findByText('Noch nie abgerufen')
    stands({ running: true })
    await userEvent.click(screen.getByRole('button', button))
    await screen.findByRole('button', { name: 'Wird abgerufen …' })
    expect(told()).toEqual([])
    await act(async () => {
      answer()
      await new Promise((done) => setTimeout(done, 50))
    })
    expect(screen.getByRole('button', { name: 'Wird abgerufen …' })).toBeTruthy()
    expect(told()).toEqual([])

    // Through, and the next one is not of this page.
    stands({ failure: 'unreachable' })
    await waitFor(
      () => {
        expect(told()).toEqual([`Die Bank ist gerade nicht erreichbar. ${unchanged} ${later}`])
      },
      { timeout: 4000 },
    )
    stands({ running: true })
    await act(() => queries.invalidateQueries({ queryKey: bankKey }))
    await screen.findByText(somebody)
  })

  it('still knows its own fetch where the page could not be read again at first', async () => {
    const queries = cache()

    stands()
    shown(queries)
    await screen.findByText('Noch nie abgerufen')

    failing = 500
    await userEvent.click(screen.getByRole('button', button))
    await waitFor(() => {
      expect(queries.getQueryState([...bankKey, 'open', 0])?.status).toBe('error')
    })
    expect(screen.getByRole('button', running)).toBeTruthy()
    failing = null
    stands({ running: true })
    await act(() => queries.invalidateQueries({ queryKey: bankKey }))
    await screen.findByRole('button', running)
    expect(told()).toEqual([])
  })

  it('goes on with its own fetch where the page cannot be read, and ends it by itself', async () => {
    const queries = cache()

    stands({ failure: 'unreachable', balanceDiffers: true })
    shown(queries)
    await screen.findByText(balance)

    failing = 500
    await userEvent.click(screen.getByRole('button', button))
    await waitFor(() => {
      expect(queries.getQueryState([...bankKey, 'open', 0])?.status).toBe('error')
    })
    // What stood there is about the one before.
    expect(screen.getByRole('button', running).getAttribute('aria-disabled')).toBe('true')
    expect(told()).toEqual([])
    await userEvent.click(screen.getByRole('button', running))
    expect(sent()).toHaveLength(1)

    // Nobody asks but the page itself.
    failing = null
    stands({ last: { at, added: 5 } })
    await screen.findByText('5 neue Umsätze', {}, { timeout: 4000 })
    expect((screen.getByRole('button', button) as HTMLButtonElement).disabled).toBe(false)
    expect(told()).toEqual([])

    // And no longer than it has to.
    const asked = calls.length

    await act(() => new Promise((done) => setTimeout(done, 2300)))
    expect(calls).toHaveLength(asked)
  }, 15_000)

  it('takes no answer for the end of its fetch that was asked for before the click', async () => {
    const all = '/bank?show=all&page=0'
    const others = { name: /^Alle/ }
    let answerAll = () => {}
    let answerClick = () => {}

    stands()
    answers.set(all, view([row()], { fetching: never }))
    shown(cache())
    await screen.findByText('Noch nie abgerufen')
    held = new Promise((resolve) => {
      answerClick = resolve
    })
    slow.set(
      all,
      new Promise((resolve) => {
        answerAll = resolve
      }),
    )
    await userEvent.click(screen.getByRole('button', button))
    // The others for the first time, before the server has taken the click.
    await userEvent.click(screen.getByRole('button', others))
    await waitFor(() => {
      expect(calls.some((call) => call.path === all)).toBe(true)
    })
    stands({ running: true })
    await act(async () => {
      answerClick()
      await new Promise((done) => setTimeout(done, 50))
    })
    // Back at them while that answer is under way, which says that none runs.
    await userEvent.click(screen.getByRole('button', others))
    await act(async () => {
      answerAll()
      await new Promise((done) => setTimeout(done, 50))
    })
    expect(screen.getByRole('button', running)).toBeTruthy()

    // One asked for since says the same, and is right.
    await screen.findByRole('button', button, { timeout: 4000 })
  }, 15_000)

  it('has its button back in the end where the page is never answered again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      stands()
      shown(cache())

      const click = await screen.findByRole('button', button)

      slow.set(path, new Promise(() => {}))
      fireEvent.click(click)
      await act(() => vi.advanceTimersByTimeAsync(17.5 * 60_000))
      expect(screen.getByRole('button', running)).toBeTruthy()
      await act(() => vi.advanceTimersByTimeAsync(3 * 60_000))
      expect((screen.getByRole('button', button) as HTMLButtonElement).disabled).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('goes on with its own fetch where somebody looks at the others meanwhile', async () => {
    const all = '/bank?show=all&page=0'
    const before = { ...never, failure: 'unreachable' as const }

    stands(before)
    answers.set(all, view([row()], { fetching: before }))
    shown(cache())
    await screen.findByText('Umsätze')
    // Read once, so that it is known from before the click.
    await userEvent.click(screen.getByRole('button', { name: /^Alle/ }))
    await waitFor(() => {
      expect(calls.some((call) => call.path === all)).toBe(true)
    })
    await userEvent.click(await screen.findByRole('button', { name: /^Offen/ }))
    stands({ running: true })
    await userEvent.click(screen.getByRole('button', button))
    await screen.findByRole('button', running)

    failing = 500
    await userEvent.click(screen.getByRole('button', { name: /^Alle/ }))
    await act(() => new Promise((done) => setTimeout(done, 50)))
    expect(screen.getByRole('button', running)).toBeTruthy()
    expect(told()).toEqual([])

    failing = null
    answers.set(all, view([row()], { fetching: { ...never, last: { at, added: 5 } } }))
    await screen.findByText('5 neue Umsätze', {}, { timeout: 4000 })
    expect(screen.getByRole('button', button)).toBeTruthy()
  }, 15_000)

  it('gives its own fetch up in the end, whatever keeps the page from being read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      stands({ failure: 'unreachable' })
      shown(cache())

      const click = await screen.findByRole('button', button)

      failing = 500
      fireEvent.click(click)
      // Two and a half minutes at the bank, ten for the documents and nearly five for the last.
      await act(() => vi.advanceTimersByTimeAsync(17.5 * 60_000))
      expect(screen.getByRole('button', running)).toBeTruthy()
      await act(() => vi.advanceTimersByTimeAsync(3 * 60_000))
      expect((screen.getByRole('button', button) as HTMLButtonElement).disabled).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    [401, 'nobody is signed in any more'],
    [403, 'the right is gone'],
  ])(
    'asks no more after a %i, where %s, and goes on once it is answered',
    async (status) => {
      const queries = cache()
      const asked = () => calls.filter((call) => call.path === path).length

      stands()
      shown(queries)
      await screen.findByText('Noch nie abgerufen')
      stands({ running: true })
      await userEvent.click(screen.getByRole('button', button))
      await screen.findByRole('button', running)

      failing = status
      await waitFor(
        () => {
          expect(queries.getQueryState([...bankKey, 'open', 0])?.status).toBe('error')
        },
        { timeout: 4000 },
      )

      const before = asked()

      await act(() => new Promise((done) => setTimeout(done, 4500)))
      expect(asked()).toBe(before)

      // Asked anew, as a look at the page does, it follows its fetch again.
      failing = null
      await act(() => queries.invalidateQueries({ queryKey: bankKey }))
      stands({ last: { at, added: 5 } })
      await screen.findByText('5 neue Umsätze', {}, { timeout: 4000 })
      expect((screen.getByRole('button', button) as HTMLButtonElement).disabled).toBe(false)
    },
    20_000,
  )

  it('lets its own fetch go where somebody changes the tenant while it runs', async () => {
    const queries = cache()

    stands()
    shown(queries)
    await screen.findByText('Noch nie abgerufen')
    stands({ running: true })
    await userEvent.click(screen.getByRole('button', button))
    await screen.findByRole('button', running)
    expect(told()).toEqual([])
    page.turn += 1
    // Something of the new one arrives.
    stands({ running: true, last: { at, added: 1 } })
    await act(() => queries.invalidateQueries({ queryKey: bankKey }))
    await screen.findByText('1 neuer Umsatz')
    expect(told()).toEqual([somebody])
  })

  it('keeps no fetch as its own that began for the tenant before', async () => {
    let answer = () => {}

    held = new Promise((resolve) => {
      answer = resolve
    })
    stands()
    shown(cache())
    await screen.findByText('Noch nie abgerufen')
    await userEvent.click(screen.getByRole('button', button))
    await screen.findByRole('button', running)
    page.turn += 1
    await act(async () => {
      answer()
      await new Promise((done) => setTimeout(done, 50))
    })
    // None of this tenant runs, and its button is there for a click.
    expect((screen.getByRole('button', button) as HTMLButtonElement).disabled).toBe(false)
  })

  it('says why it did not start', async () => {
    stands()
    shown()
    declined = 'Der Tag, ab dem abgerufen wird, kommt erst noch.'
    await userEvent.click(await screen.findByRole('button', button))
    expect((await screen.findByRole('alert')).textContent).toBe(declined)
    expect(screen.getByRole('button', button)).toBeTruthy()
  })

  it('tells who only reads how it went, without a button', async () => {
    signedInAs(['journal.read'])
    stands({ last: { at, added: 5 } })
    shown()
    await screen.findByText('5 neue Umsätze')
    expect(screen.queryByRole('button', button)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Kontoauszug einlesen' })).toBeNull()
  })

  it('lets an answer go that comes after somebody changed the tenant', async () => {
    let answer = () => {}

    held = new Promise((resolve) => {
      answer = resolve
    })
    declined = 'Das war im anderen Betrieb.'
    stands()
    shown()
    await userEvent.click(await screen.findByRole('button', button))
    await screen.findByRole('button', { name: 'Wird abgerufen …' })

    const asked = calls.length

    page.turn += 1
    await act(async () => {
      answer()
      await new Promise((done) => setTimeout(done, 50))
    })
    expect(said()).not.toContain('anderen Betrieb')
    expect(calls).toHaveLength(asked)
  })
})
