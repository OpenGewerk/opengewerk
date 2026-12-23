import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import type { ReceivedInvoiceRow, ReceivedInvoiceView } from '../../session/received-invoices.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { ReceivedInvoiceScreen, termsInWords, writtenNumber } from './received-invoice.js'
import { ReceivedInvoiceList } from './received-invoices.js'

/**
 * The e-invoices a business received (#337) on their screens: the list with
 * what the rules found, taking files in with what became of each, and an
 * invoice read from its original.
 */

/** How often the page changed its account or its tenant. */
const page = vi.hoisted(() => ({ turn: 0 }))

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  accountTurn: () => page.turn,
  stillTurn: (turn: number) => turn === page.turn,
  useRecord: () => undefined,
  useRecords: () => [],
}))

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useParams: () => ({ invoiceId: 'r-2' }),
}))

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
  readonly headers: Headers
}

interface Answer {
  readonly status: number
  readonly body: unknown
}

/** Holds back the answer to a file until it is released, where a test looks at what waits for it. */
let held: Promise<void>
let release: () => void
let calls: Call[]
let answers: Map<string, Answer | ((call: Call) => Answer)>

const row: ReceivedInvoiceRow = {
  id: 'r-1',
  fileName: 'Rechnung.xml',
  container: 'xml',
  syntax: 'ubl',
  type: '380',
  number: 'RG-88123',
  sellerName: 'Elektro-Großhandel Müller',
  issuedOn: '2026-12-01',
  dueOn: '2026-12-31',
  currency: 'EUR',
  grossCents: 15_245,
  payableCents: 10_245,
  findingCount: 0,
  receivedAt: '2026-12-02T07:12:00.000Z',
  createdBy: 'u-1',
}

const nobody = {
  tradingName: null,
  vatId: null,
  taxNumber: null,
  registration: null,
  identifier: null,
  street: null,
  addition: null,
  postalCode: null,
  city: null,
  country: 'DE',
  contactName: null,
  phone: null,
  email: null,
  electronicAddress: null,
} as const

const view: ReceivedInvoiceView = {
  incomingInvoiceId: null,
  ...row,
  id: 'r-2',
  findingCount: 1,
  findings: [
    {
      rule: 'BR-CO-16',
      text: 'Der Zahlbetrag ist mit 102,54 Euro angegeben, rechnerisch sind es 102,45 Euro.',
    },
  ],
  fileSha256: 'ab'.repeat(32),
  sameNumber: [
    {
      id: 'r-1',
      issuedOn: '2026-12-01',
      grossCents: 15_245,
      currency: 'EUR',
      receivedAt: '2026-12-02T07:12:00.000Z',
    },
  ],
  invoice: {
    syntax: 'ubl',
    specification: 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
    number: 'RG-88123',
    type: '380',
    issuedOn: '2026-12-01',
    dueOn: '2026-12-31',
    deliveredOn: null,
    periodFrom: '2026-11-01',
    periodUntil: '2026-11-30',
    currency: 'EUR',
    buyerReference: 'Auftrag 2026-0042',
    orderReference: 'B-17',
    notes: ['Es gelten unsere Lieferbedingungen.'],
    precedes: [],
    seller: {
      ...nobody,
      name: 'Elektro-Großhandel Müller',
      vatId: 'DE123456789',
      postalCode: '68169',
      city: 'Mannheim',
    },
    representativeVatId: null,
    buyer: { ...nobody, name: 'Nordwind Elektro' },
    lines: [
      {
        number: '1',
        name: 'NYM-J 3x1,5',
        description: 'Mantelleitung, grau',
        sellerArticle: 'K-315',
        standardArticle: null,
        note: null,
        quantity: '250.00',
        unit: 'MTR',
        unitPrice: '40.0000',
        priceBase: '100',
        netCents: 10_000,
        category: 'S',
        rate: '19.00',
      },
      {
        number: '2',
        name: 'Schulung',
        description: null,
        sellerArticle: null,
        standardArticle: null,
        note: null,
        quantity: '1',
        unit: 'XYZ',
        unitPrice: '25.7',
        priceBase: null,
        netCents: 2_570,
        category: 'E',
        rate: '0',
      },
    ],
    allowances: [
      { charge: false, amountCents: 1_000, reason: 'Jahresrabatt', category: 'S', rate: '19' },
    ],
    taxes: [
      { category: 'S', rate: '19', taxableCents: 9_000, taxCents: 1_710, exemption: null },
      { category: 'E', rate: '0', taxableCents: 2_570, taxCents: 0, exemption: '§ 4 Nr. 21 UStG' },
    ],
    totals: {
      linesCents: 12_570,
      allowancesCents: 1_000,
      chargesCents: null,
      netCents: 11_570,
      taxCents: 1_710,
      grossCents: 13_280,
      prepaidCents: 5_000,
      roundingCents: null,
      payableCents: 8_280,
    },
    payments: [
      {
        means: '58',
        iban: 'DE02120300000000202051',
        accountName: null,
        bic: null,
        reference: 'RG-88123',
      },
    ],
    paymentTerms: 'Zahlbar bis 31.12.2026.\n#SKONTO#TAGE=10#PROZENT=2.00#\n',
    attachments: [
      { name: 'lieferschein-5512.pdf', mediaType: 'application/pdf', sizeBytes: 9 },
      { name: null, mediaType: null, sizeBytes: 3 },
    ],
    unread: [],
  },
}

function serverSays(method: string, path: string, answer: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body: answer })
}

function signedInAs(rights: readonly string[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'buero@nord.example.de', name: 'Britta Büro' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(['office'], { rights: [...rights] })])
}

function shown(screenOf: React.ReactNode) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <InRouter>{screenOf}</InRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  held = Promise.resolve()
  calls = []
  answers = new Map()
  signedInAs(['incoming_invoice.read', 'incoming_invoice.write'])
  serverSays('GET', '/received-invoices?page=0', { invoices: [row], more: false, scanned: true })
  serverSays('GET', '/received-invoices/r-2', view)

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const call = { path: input, method, body: init?.body, headers: new Headers(init?.headers) }

      calls.push(call)

      if (method === 'POST') {
        await held
      }

      const found = answers.get(`${method} ${input}`)
      const answer = typeof found === 'function' ? found(call) : found

      if (answer === undefined) {
        return new Response('{}', { status: 404 })
      }

      return new Response(answer.body instanceof Blob ? answer.body : JSON.stringify(answer.body), {
        status: answer.status,
      })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** What an element says, with every space of a figure an ordinary one. */
const said = (element: Element | undefined) => (element?.textContent ?? '').replace(/\s+/g, ' ')

const file = (name: string) => new File(['<Invoice/>'], name, { type: 'text/xml' })

describe('the list of received invoices', () => {
  it('says where files come in that nothing checks them for viruses', async () => {
    const said = /läuft kein Virenscanner/

    serverSays('GET', '/received-invoices?page=0', { invoices: [row], more: false, scanned: false })
    shown(<ReceivedInvoiceList />)
    expect(await screen.findByText(said)).toBeTruthy()
    cleanup()
    serverSays('GET', '/received-invoices?page=0', { invoices: [row], more: false, scanned: true })
    shown(<ReceivedInvoiceList />)
    await screen.findByRole('table', { name: 'Empfangene E-Rechnungen' })
    expect(screen.queryByText(said)).toBeNull()
  })

  it('shows each with its seller, what it asks for and what the rules found', async () => {
    serverSays('GET', '/received-invoices?page=0', {
      invoices: [
        { ...row, findingCount: 1 },
        { ...row, id: 'r-3', type: '381', number: 'GS-210', grossCents: 11_900, dueOn: null },
        { ...row, id: 'r-4', currency: 'CHF', number: null, sellerName: null, issuedOn: null },
      ],
      more: false,
      scanned: true,
    })
    shown(<ReceivedInvoiceList />)

    const table = await screen.findByRole('table', { name: 'Empfangene E-Rechnungen' })
    const rows = within(table).getAllByRole('row')

    expect(said(rows[1])).toContain('02.12.2026')
    expect(said(rows[1])).toContain('RG-88123Rechnung, XML')
    expect(said(rows[1])).toContain('152,45 €')
    expect(said(rows[1])).toContain('1 Befund')
    // A credit note gives money back, though the file writes it without a sign.
    expect(said(rows[2])).toContain('Gutschrift, XML')
    expect(said(rows[2])).toContain('-119,00 €')
    expect(said(rows[2])).toContain('Ohne Befund')
    expect(said(rows[3])).toContain('Ohne Namen')
    expect(said(rows[3])).toContain('152,45 CHF')
  })

  it('takes files in one after the other, as they are, and says what became of each', async () => {
    const user = userEvent.setup()

    answers.set('POST /received-invoices', (call) => {
      const name = decodeURIComponent(call.headers.get('X-File-Name') ?? '')

      return name === 'Müller.xml'
        ? { status: 201, body: { id: 'r-5', already: false } }
        : name === 'schon da.xml'
          ? { status: 201, body: { id: 'r-1', already: true } }
          : { status: 422, body: { message: 'In diesem PDF steckt keine E-Rechnung.' } }
    })
    shown(<ReceivedInvoiceList />)

    // The one that is refused first: the others are taken in all the same.
    const files = [file('Lieferschein.pdf'), file('Müller.xml'), file('schon da.xml')]
    const asked = () => calls.filter((call) => call.method === 'POST').length

    held = new Promise((resolve) => {
      release = resolve
    })
    await user.upload(await screen.findByLabelText('E-Rechnungen auswählen'), files)
    await waitFor(() => {
      expect(asked()).toBe(1)
    })
    // The next one waits for the answer to this one.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(asked()).toBe(1)
    release()

    const told = await screen.findByText(/Lieferschein\.pdf.*ist nicht aufgenommen/)

    expect(said(told)).toContain(
      '„Lieferschein.pdf“ ist nicht aufgenommen: In diesem PDF steckt keine E-Rechnung.',
    )
    expect(await screen.findByText('„schon da.xml“ liegt schon vor.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Ansehen' }).getAttribute('href')).toBe(
      '/e-rechnungen/r-1',
    )
    expect(screen.queryByText(/„Müller\.xml“/)).toBeNull()

    const sent = calls.filter((call) => call.method === 'POST')

    expect(sent.map((call) => call.body)).toEqual(files)
    expect(sent[0]?.headers.get('Content-Type')).toBe('application/octet-stream')
    // The list is read again, with what came in.
    await waitFor(() => {
      expect(calls.filter((call) => call.path === '/received-invoices?page=0')).toHaveLength(2)
    })
  })

  it('takes no file into the tenant somebody changed to meanwhile', async () => {
    const posted = () => calls.filter((call) => call.method === 'POST')

    // The first one is refused as any may be, and the change comes with the second.
    answers.set('POST /received-invoices', () => {
      page.turn += posted().length > 1 ? 1 : 0

      return { status: 422, body: { message: 'Keine E-Rechnung.' } }
    })
    shown(<ReceivedInvoiceList />)
    await userEvent.upload(await screen.findByLabelText('E-Rechnungen auswählen'), [
      file('erste.xml'),
      file('zweite.xml'),
      file('dritte.xml'),
    ])
    await waitFor(() => {
      expect(posted()).toHaveLength(2)
    })
    // Nothing is said about files of the one before, and nothing goes on.
    await waitFor(() => {
      expect(screen.queryByText(/wird geprüft/)).toBeNull()
    })
    expect(posted()).toHaveLength(2)
    expect(screen.queryByText(/(erste|zweite|dritte)\.xml/)).toBeNull()
  })

  it('offers nothing to take in without the right, and nothing to read without the other', async () => {
    signedInAs(['incoming_invoice.read'])

    const { unmount } = shown(<ReceivedInvoiceList />)

    expect(await screen.findByRole('table')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'E-Rechnung aufnehmen' })).toBeNull()
    expect(screen.queryByLabelText('E-Rechnungen auswählen')).toBeNull()
    unmount()

    calls = []
    signedInAs(['customer.read'])
    shown(<ReceivedInvoiceList />)

    expect(await screen.findByText(/sieht, wer sie ansehen darf/)).toBeTruthy()
    expect(calls.some((call) => call.path.startsWith('/received-invoices'))).toBe(false)
  })

  it('turns the pages only where there are more', async () => {
    const user = userEvent.setup()

    serverSays('GET', '/received-invoices?page=0', { invoices: [row], more: true, scanned: true })
    serverSays('GET', '/received-invoices?page=1', {
      invoices: [{ ...row, id: 'r-9', number: 'RG-1' }],
      more: false,
      scanned: true,
    })
    shown(<ReceivedInvoiceList />)

    await user.click(await screen.findByRole('button', { name: 'Ältere' }))

    expect(await screen.findByText('RG-1')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ältere' }).getAttribute('disabled')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Neuere' }).getAttribute('disabled')).toBeNull()
  })
})

describe('a received invoice', () => {
  it('names what breaks a rule, and another invoice with its number', async () => {
    shown(<ReceivedInvoiceScreen />)

    const found = await screen.findByRole('list', { name: 'Befunde' })

    expect(said(found)).toContain(
      'BR-CO-16Der Zahlbetrag ist mit 102,54 Euro angegeben, rechnerisch sind es 102,45 Euro.',
    )
    expect(said(screen.getByText(/Dieselbe Nummer vom selben Rechnungssteller/))).toContain(
      'vom 01.12.2026 über 152,45 €, empfangen am 02.12.2026, 08:12.',
    )
    expect(screen.getByRole('link', { name: 'Ansehen' }).getAttribute('href')).toBe(
      '/e-rechnungen/r-1',
    )
  })

  it('reads its lines, sums and terms in the words of an office', async () => {
    shown(<ReceivedInvoiceScreen />)

    const lines = within(
      await screen.findByRole('table', { name: 'Positionen der Rechnung' }),
    ).getAllByRole('row')

    expect(said(lines[1])).toContain(
      '1NYM-J 3x1,5Mantelleitung, grau, Artikel K-315250 m40,00 € je 10019 %100,00 €',
    )
    // A unit without a word of ours stays the code of the file.
    expect(said(lines[2])).toContain('2Schulung1 XYZ25,70 €steuerfrei25,70 €')

    const sums = screen.getByRole('region', { name: 'Summen' })

    expect(said(sums)).toContain('Nachlass: Jahresrabatt-10,00 €')
    expect(said(sums)).toContain('Umsatzsteuer 19 % auf 90,00 €17,10 €')
    expect(said(sums)).toContain(
      'Ohne Umsatzsteuer, steuerfrei, auf 25,70 €: § 4 Nr. 21 UStG0,00 €',
    )
    expect(said(sums)).toContain('Schon bezahlt-50,00 €')
    expect(said(sums)).toContain('Zu zahlen82,80 €')
    expect(said(screen.getByRole('region', { name: 'Zahlung' }))).toContain(
      'IBANDE02 1203 0000 0000 2020 51',
    )
    expect(screen.getByText(/2 % Skonto bei Zahlung binnen 10 Tagen/)).toBeTruthy()
    expect(screen.getByText('01.11.2026 bis 30.11.2026')).toBeTruthy()
  })

  it('opens also where a code of the file is a name every object has', async () => {
    const [line] = view.invoice.lines
    const [payment] = view.invoice.payments

    serverSays('GET', '/received-invoices/r-2', {
      ...view,
      invoice: {
        ...view.invoice,
        lines: [{ ...line, unit: '__proto__', category: '__proto__' }],
        payments: [{ ...payment, means: '__proto__' }],
      },
    })
    shown(<ReceivedInvoiceScreen />)

    const lines = await screen.findByRole('table', { name: 'Positionen der Rechnung' })

    expect(said(lines)).toContain('250 __proto__')
    // A category without a word of ours stands as its rate.
    expect(said(lines)).toContain('19 %')
    expect(said(screen.getByRole('region', { name: 'Zahlung' }))).toContain('__proto__')
  })

  it('hands out the original and the papers inside it', async () => {
    const user = userEvent.setup()
    const saved: string[] = []
    const contents: Blob[] = []

    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: (content: Blob) => {
          contents.push(content)

          return 'blob:x'
        },
        revokeObjectURL: () => undefined,
      }),
    )
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(this.download)
    })
    serverSays('GET', '/received-invoices/r-2/original', new Blob(['x']))
    serverSays('GET', '/received-invoices/r-2/attachments/1', new Blob(['y']))
    shown(<ReceivedInvoiceScreen />)

    await user.click(await screen.findByRole('button', { name: 'Original herunterladen' }))
    await user.click(screen.getByRole('button', { name: 'Anhang 2' }))

    await waitFor(() => {
      expect(saved).toEqual(['Rechnung.xml', 'Anhang'])
    })
    expect(await Promise.all(contents.map((content) => content.text()))).toEqual(['x', 'y'])
    vi.restoreAllMocks()
  })

  it('says why it cannot be shown', async () => {
    serverSays('GET', '/received-invoices/r-2', { message: 'Diese E-Rechnung gibt es nicht.' }, 404)
    shown(<ReceivedInvoiceScreen />)

    expect(await screen.findByText('Diese E-Rechnung gibt es nicht.')).toBeTruthy()
  })
})

describe('what a file writes for a program', () => {
  it('reads as a number and as a sentence', () => {
    expect(['19.00', '2.50', '100', '0.4000'].map(writtenNumber)).toEqual([
      '19',
      '2,5',
      '100',
      '0,4',
    ])
    const discount = '#SKONTO#TAGE=14#PROZENT=2.25#BASISBETRAG=357.93#'

    expect(termsInWords(discount, 'EUR')).toBe(
      '2,25 % Skonto bei Zahlung binnen 14 Tagen, gerechnet auf 357,93 €',
    )
    expect(termsInWords(discount, 'CHF').replace(/\s/g, ' ')).toContain('357,93 CHF')
    expect(termsInWords('Sofort ohne Abzug', 'EUR')).toBe('Sofort ohne Abzug')
  })
})
