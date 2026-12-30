import { roles } from '@opengewerk/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import type {
  IncomingInvoiceForm,
  IncomingInvoiceRow,
  IncomingInvoiceView,
  ProposedPayment,
} from '../../session/incoming-invoices.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { EditIncomingInvoiceScreen, NewIncomingInvoiceScreen } from './incoming-invoice-form.js'
import { IncomingInvoiceScreen } from './incoming-invoice.js'
import { IncomingInvoicesScreen } from './incoming-invoices.js'

/**
 * What the business owes its suppliers (#338) on the screen: the lists, the
 * form with the values of an e-invoice, the approval and the payment.
 */

const address = vi.hoisted(() => ({
  search: {} as Record<string, string>,
  went: [] as string[],
}))

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useRecord: () => undefined,
  useRecords: (entity: string) =>
    // The suppliers are no matter of the device: the bookkeeping has none there.
    entity === 'jobs'
      ? [{ id: 'j-1', number: 'A-2026-0042', designation: 'Zählerschrank', deletedAt: null }]
      : [],
}))

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useParams: () => ({ invoiceId: 'i-1' }),
  useSearch: () => address.search,
  useNavigate:
    () =>
    ({ to }: { readonly to: string }) => {
      address.went.push(to)

      return Promise.resolve()
    },
}))

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
  readonly name: string | null
}

let calls: Call[]
let answers: Map<string, { readonly status: number; readonly body: unknown }>

const row: IncomingInvoiceRow = {
  id: 'i-1',
  supplierId: 's-1',
  supplierName: 'Elektro-Großhandel Müller',
  number: 'RG-88123',
  creditNote: false,
  issuedOn: '2026-10-08',
  receivedOn: '2026-10-09',
  dueOn: '2026-11-07',
  discounts: [{ until: '2026-10-19', hundredths: 200, baseCents: null }],
  grossCents: 15_245,
  state: 'entered',
  version: 3,
  openCents: null,
  overdue: false,
}

const view: IncomingInvoiceView = {
  ...row,
  suppliedOn: '2026-09-30',
  receivedInvoiceId: null,
  fileName: null,
  particulars: ['seller', 'number'],
  netCents: 13_070,
  taxCents: 2_175,
  reason: null,
  createdBy: 'u-1',
  createdAt: '2026-10-09T06:31:00.000Z',
  decidedBy: null,
  decidedAt: null,
  positions: [
    {
      account: '3400',
      tax: 'standard',
      netCents: 10_500,
      taxCents: 1_995,
      jobId: 'j-1',
      jobNumber: 'A-2026-0042',
      jobDesignation: 'Zählerschrank',
    },
    {
      account: '4940',
      tax: 'reduced',
      netCents: 2_570,
      taxCents: 180,
      jobId: null,
      jobNumber: null,
      jobDesignation: null,
    },
  ],
  payments: [],
  discountSteps: [
    { until: '2026-10-19', hundredths: 200, baseCents: null, lastDay: '2026-10-19', cents: 305 },
  ],
  missing: ['supplied_on'],
  taxWithheld: true,
  scanned: true,
}

const form: IncomingInvoiceForm = {
  chart: 'skr03',
  rates: { standard: 1900, reduced: 700 },
  suppliers: [
    { id: 's-1', name: 'Elektro-Großhandel Müller' },
    { id: 's-2', name: 'Gerüstbau Krämer GmbH' },
  ],
  accounts: [
    { number: '3120', name: 'Bauleistungen § 13b', taxes: ['reverse_charge'] },
    { number: '3425', name: 'Innergemeinschaftlicher Erwerb 19 %', taxes: ['eu_standard'] },
    { number: '3300', name: 'Wareneingang 7 %', taxes: ['reduced'] },
    { number: '3400', name: 'Wareneingang 19 %', taxes: ['standard'] },
    {
      number: '4940',
      name: 'Zeitschriften, Bücher',
      taxes: ['standard', 'reduced', 'import', 'none'],
    },
  ],
  proposed: {
    standard: '3400',
    reduced: '3300',
    reverse_charge: '3120',
    eu_standard: '3425',
    eu_reduced: '3420',
    eu_zero: '3100',
    eu_service: '3123',
    import: '4940',
    none: '4940',
  },
  mailed: null,
  suggestion: null,
}

const proposed: ProposedPayment = {
  ...row,
  state: 'approved',
  openCents: 15_245,
  discountCents: 305,
  discountUntil: '2026-10-19',
  payBy: '2026-10-19',
  overdue: false,
}

function serverSays(method: string, path: string, answer: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body: answer })
}

const everything = [
  'incoming_invoice.read',
  'incoming_invoice.write',
  'incoming_invoice.approve',
  'payment.write',
]

function signedInAs(rights: readonly string[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'buero@nord.example.de', name: 'Britta Büro' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(['office'], { rights: [...rights] })])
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

beforeEach(() => {
  calls = []
  answers = new Map()
  address.search = {}
  address.went = []
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-09T10:00:00Z') })
  signedInAs(everything)
  serverSays('GET', '/incoming-invoices?page=0&state=entered', { invoices: [row], more: false })
  serverSays('GET', '/incoming-invoices/i-1', view)
  serverSays('GET', '/incoming-invoices/form', form)
  serverSays('GET', '/incoming-invoices/proposal', [proposed])
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : init?.body,
      name: new Headers(init?.headers).get('X-File-Name'),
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

const said = (element: Element | undefined) => (element?.textContent ?? '').replace(/\s+/g, ' ')
const sent = (method: string, path: string) =>
  calls.filter((call) => call.method === method && call.path === path).map((call) => call.body)

describe('the invoices of suppliers', () => {
  it('are listed by where they stand, a credit note below nothing', async () => {
    address.search = { stand: 'alle' }
    serverSays('GET', '/incoming-invoices?page=0', {
      invoices: [
        row,
        { ...row, id: 'i-2', state: 'approved', openCents: 15_245, overdue: true },
        // Due on a day off before today: the server says whether the day after it is over.
        { ...row, id: 'i-6', state: 'approved', openCents: 15_245, dueOn: '2026-10-08' },
        { ...row, id: 'i-3', state: 'approved', openCents: 0 },
        { ...row, id: 'i-4', state: 'approved', openCents: 15_245, creditNote: true, dueOn: null },
        { ...row, id: 'i-5', state: 'rejected' },
      ],
      more: false,
    })
    shown(<IncomingInvoicesScreen />)

    const rows = within(
      await screen.findByRole('table', { name: 'Eingangsrechnungen' }),
    ).getAllByRole('row')

    expect(rows.slice(1).map(said)).toEqual([
      expect.stringMatching(/RG-88123.*152,45 €Zu prüfen$/),
      expect.stringMatching(/152,45 €152,45 €Überfällig$/),
      expect.stringMatching(/152,45 €152,45 €Freigegeben$/),
      expect.stringMatching(/152,45 €0,00 €Bezahlt$/),
      expect.stringMatching(/Gutschrift.*ohne-152,45 €-152,45 €Freigegeben$/),
      expect.stringMatching(/Abgelehnt$/),
    ])
    expect(screen.getByRole('button', { name: 'Alle' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('are proposed for payment by the day, with the discount taken off', async () => {
    address.search = { stand: 'zu-zahlen' }
    serverSays('GET', '/incoming-invoices/proposal', [
      {
        ...proposed,
        id: 'i-6',
        discountCents: 0,
        discountUntil: null,
        payBy: '2026-10-06',
        dueOn: '2026-10-06',
        overdue: true,
      },
      proposed,
      { ...proposed, id: 'i-7', creditNote: true, discountCents: 0, discountUntil: null },
      // Due before its discount ends: overdue, and the discount is there still.
      { ...proposed, id: 'i-8', payBy: '2026-10-07', dueOn: '2026-10-07', overdue: true },
    ])
    shown(<IncomingInvoicesScreen />)

    const table = await screen.findByRole('table', { name: 'Zu zahlen' })
    const rows = within(table).getAllByRole('row').slice(1).map(said)

    expect(rows[0]).toContain('06.10.2026überfällig')
    expect(rows[1]).toContain('19.10.2026mit Skonto, sonst 07.11.2026')
    expect(rows[1]).toContain('152,45 €-3,05 €149,40 €')
    expect(rows[3]).toContain('07.10.2026überfälligSkonto noch bis 19.10.2026')
    // The money of a credit note comes in: 152,45 + 149,40 - 152,45 + 149,40.
    expect(said(table.closest('section') ?? undefined)).toContain('Zu zahlen, mit Skonto298,80 €')
  })

  it('are nothing to whoever may not see them', async () => {
    signedInAs(['customer.read'])
    shown(<IncomingInvoicesScreen />)

    expect(await screen.findByText(/sieht, wer sie ansehen darf/)).toBeTruthy()
    expect(calls.some((call) => call.path.startsWith('/incoming-invoices'))).toBe(false)
  })
})

describe('entering an invoice', () => {
  it('takes no tax to type for goods from the EU, also where the amounts are left open', async () => {
    address.search = { 'e-rechnung': 'r-2' }
    serverSays('GET', '/incoming-invoices/form?received=r-2', {
      ...form,
      suggestion: {
        receivedInvoiceId: 'r-2',
        supplierId: 's-1',
        sellerName: 'Zonnepanelen BV',
        number: 'NL-77',
        creditNote: false,
        issuedOn: '2026-10-08',
        suppliedOn: '2026-09-30',
        receivedOn: '2026-10-09',
        dueOn: '2026-11-07',
        discounts: [],
        particulars: ['seller', 'number'],
        positions: [{ tax: 'eu_standard', netCents: null, taxCents: null }],
        notes: ['Die Rechnung lautet auf PLN.'],
      },
    })
    shown(<NewIncomingInvoiceScreen />)

    const tax = await screen.findByLabelText<HTMLInputElement>('Steuer')

    expect([tax.value, tax.disabled]).toEqual(['0,00', true])
  })

  it('hands over the file of a mail it is entered from, with the day it came (#339)', async () => {
    address.search = { postfach: 'f-1' }
    serverSays('GET', '/incoming-invoices/form?mailed=f-1', {
      ...form,
      mailed: { id: 'f-1', name: 'Rechnung 4711.pdf', receivedOn: '2026-10-07' },
    })
    serverSays('POST', '/incoming-invoices', { id: 'i-9' }, 201)
    shown(<NewIncomingInvoiceScreen />)

    const person = userEvent.setup()

    expect(await screen.findByText(/„Rechnung 4711.pdf“ aus dem Postfach/)).toBeTruthy()
    await person.selectOptions(screen.getByLabelText('Lieferant'), 's-1')
    await person.type(screen.getByRole('textbox', { name: 'Rechnungsnummer' }), 'GH-4711')
    await person.type(
      screen.getByLabelText('Rechnungsdatum', { selector: 'input[type="date"]' }),
      '2026-10-06',
    )
    await person.type(screen.getByRole('textbox', { name: 'Netto' }), '100')
    await person.click(screen.getByRole('button', { name: 'Erfassen' }))
    await waitFor(() => {
      expect(sent('POST', '/incoming-invoices')).toMatchObject([
        { mailboxFileId: 'f-1', receivedInvoiceId: null, receivedOn: '2026-10-07' },
      ])
    })
  })

  it('takes the values of the e-invoice, and an account for each tax', async () => {
    address.search = { 'e-rechnung': 'r-1' }
    serverSays('GET', '/incoming-invoices/form?received=r-1', {
      ...form,
      suggestion: {
        receivedInvoiceId: 'r-1',
        supplierId: 's-1',
        sellerName: 'Elektro-Großhandel Müller',
        number: 'RG-88123',
        creditNote: false,
        issuedOn: '2026-10-08',
        suppliedOn: '2026-09-30',
        receivedOn: '2026-10-09',
        dueOn: '2026-11-07',
        discounts: [{ until: '2026-10-19', hundredths: 225, baseCents: 10_000 }],
        particulars: ['seller', 'number'],
        positions: [
          { tax: 'standard', netCents: 10_500, taxCents: 1_995 },
          { tax: 'reduced', netCents: 2_570, taxCents: 180 },
        ],
        notes: ['Zu zahlen sind laut Rechnung noch 69,00 €.', 'Die Rechnung lautet auf CHF.'],
      },
    })
    serverSays('POST', '/incoming-invoices', { id: 'i-9' }, 201)
    shown(<NewIncomingInvoiceScreen />)

    const person = userEvent.setup()

    // Without typing a single value (the acceptance of #338).
    const save = await screen.findByRole('button', { name: 'Erfassen' })

    // Everything there is to look at first, and not only the first of it.
    expect(screen.getByText('Zu zahlen sind laut Rechnung noch 69,00 €.')).toBeTruthy()
    expect(screen.getByText('Die Rechnung lautet auf CHF.')).toBeTruthy()
    await person.click(save)
    await waitFor(() => {
      expect(address.went).toEqual(['/eingangsrechnungen/i-9'])
    })
    expect(sent('POST', '/incoming-invoices')).toEqual([
      {
        supplierId: 's-1',
        receivedInvoiceId: 'r-1',
        number: 'RG-88123',
        creditNote: false,
        issuedOn: '2026-10-08',
        suppliedOn: '2026-09-30',
        receivedOn: '2026-10-09',
        dueOn: '2026-11-07',
        discounts: [{ until: '2026-10-19', hundredths: 225, baseCents: 10_000 }],
        particulars: ['seller', 'number'],
        positions: [
          { account: '3400', tax: 'standard', netCents: 10_500, taxCents: 1_995, jobId: null },
          { account: '3300', tax: 'reduced', netCents: 2_570, taxCents: 180, jobId: null },
        ],
      },
    ])
  })

  it('takes the tax of an e-invoice in another currency, and leaves its amounts open', async () => {
    address.search = { 'e-rechnung': 'r-1' }
    serverSays('GET', '/incoming-invoices/form?received=r-1', {
      ...form,
      suggestion: {
        receivedInvoiceId: 'r-1',
        supplierId: 's-1',
        sellerName: 'Elektro-Großhandel Müller',
        number: 'RG-88123',
        creditNote: false,
        issuedOn: '2026-10-08',
        suppliedOn: '2026-09-30',
        receivedOn: '2026-10-09',
        dueOn: '2026-11-07',
        discounts: [],
        particulars: [],
        positions: [
          { tax: 'standard', netCents: null, taxCents: null },
          { tax: 'reverse_charge', netCents: null, taxCents: null },
        ],
        notes: ['Die Rechnung lautet auf CHF.'],
      },
    })
    shown(<NewIncomingInvoiceScreen />)

    const nets = await screen.findAllByLabelText<HTMLInputElement>(/^Netto/, {
      selector: 'input:not([type=checkbox])',
    })

    expect(nets.map((each) => each.value)).toEqual(['', ''])
    expect(screen.getAllByLabelText<HTMLInputElement>('Steuer')[0]?.value).toBe('')
    expect(
      screen.getAllByLabelText<HTMLSelectElement>('Umsatzsteuer').map((each) => each.value),
    ).toEqual(['standard', 'reverse_charge'])
  })

  it('works the tax out, and offers only the accounts that take it', async () => {
    serverSays('POST', '/incoming-invoices', { message: 'Diese Nummer ist schon erfasst.' }, 422)
    shown(<NewIncomingInvoiceScreen />)

    const person = userEvent.setup()
    const save = await screen.findByRole('button', { name: 'Erfassen' })
    const supplier = screen.getByLabelText(/^Lieferant/)

    await person.click(save)
    expect(screen.getByRole('alert').textContent).toBe('Bitte den Lieferanten wählen.')
    await person.selectOptions(supplier, 's-2')
    await person.type(
      screen.getByLabelText(/^Rechnungsnummer/, { selector: 'input:not([type=checkbox])' }),
      '2026/774',
    )
    await person.type(
      screen.getByLabelText(/^Rechnungsdatum/, { selector: 'input:not([type=checkbox])' }),
      '2026-09-22',
    )
    await person.type(
      screen.getByLabelText(/^Netto/, { selector: 'input:not([type=checkbox])' }),
      '100,10',
    )
    expect(screen.getByLabelText<HTMLInputElement>('Steuer').value).toBe('19,02')

    // Goods from the EU (#1325) come without a tax, on the account for them.
    await person.selectOptions(screen.getByLabelText('Umsatzsteuer'), 'eu_standard')
    expect(screen.getByLabelText<HTMLInputElement>('Steuer').value).toBe('0,00')
    expect(screen.getByLabelText<HTMLInputElement>('Steuer').disabled).toBe(true)
    expect(screen.getByLabelText<HTMLSelectElement>(/^Konto/).value).toBe('3425')

    // Under section 13b the invoice shows no tax, and another account takes it.
    await person.selectOptions(screen.getByLabelText('Umsatzsteuer'), 'reverse_charge')
    expect(screen.getByLabelText<HTMLInputElement>('Steuer').value).toBe('0,00')
    expect(screen.getByLabelText<HTMLInputElement>('Steuer').disabled).toBe(true)
    expect(
      within(screen.getByLabelText(/^Konto/))
        .getAllByRole('option')
        .map((option) => (option as HTMLOptionElement).value),
    ).toEqual(['', '3120'])
    await person.selectOptions(screen.getByLabelText('Auftrag'), 'j-1')
    await person.click(save)
    expect((await screen.findByRole('alert')).textContent).toBe('Diese Nummer ist schon erfasst.')
    expect(sent('POST', '/incoming-invoices')).toMatchObject([
      {
        positions: [
          { account: '3120', tax: 'reverse_charge', netCents: 10_010, taxCents: 0, jobId: 'j-1' },
        ],
        receivedOn: '2026-10-09',
        receivedInvoiceId: null,
      },
    ])
    expect(address.went).toEqual([])
  })

  it('takes the tax on imports alone, and a net amount again with another tax (#1473)', async () => {
    serverSays('POST', '/incoming-invoices', { id: 'i-9' }, 201)
    shown(<NewIncomingInvoiceScreen />)

    const person = userEvent.setup()
    const save = await screen.findByRole('button', { name: 'Erfassen' })
    const input = (label: RegExp) =>
      screen.getByLabelText<HTMLInputElement>(label, { selector: 'input:not([type=checkbox])' })
    const tax = () => screen.getByLabelText<HTMLInputElement>('Steuer')
    const choose = (value: string) =>
      person.selectOptions(screen.getByLabelText('Umsatzsteuer'), value)

    await person.selectOptions(screen.getByLabelText(/^Lieferant/), 's-2')
    await person.type(input(/^Rechnungsnummer/), 'Z-1')
    await person.type(input(/^Netto/), '100,00')
    await choose('import')
    expect([input(/^Netto/).value, input(/^Netto/).disabled]).toEqual(['0,00', true])
    expect([tax().value, tax().disabled]).toEqual(['', false])
    expect(screen.getByText(/genügt der Bescheid des Zolls/)).toBeTruthy()
    await choose('standard')
    expect([input(/^Netto/).value, input(/^Netto/).disabled, tax().value]).toEqual(['', false, ''])
    await choose('import')
    await person.type(tax(), '123,45')
    // Another day proposes no other tax for it.
    await person.type(input(/^Rechnungsdatum/), '2026-09-22')
    expect(tax().value).toBe('123,45')
    await person.click(save)
    await waitFor(() =>
      expect(sent('POST', '/incoming-invoices')).toMatchObject([
        { positions: [{ account: '4940', tax: 'import', netCents: 0, taxCents: 12_345 }] },
      ]),
    )
  })

  it.each([
    ['2020-12-31', '2021-01-05'],
    [null, '2020-12-31'],
  ])('uses the tax rate of supply %s or invoice %s', async (suppliedOn, issuedOn) => {
    serverSays('POST', '/incoming-invoices', { id: 'i-9' }, 201)
    shown(<NewIncomingInvoiceScreen />)
    const person = userEvent.setup()
    const save = await screen.findByRole('button', { name: 'Erfassen' })
    const input = (label: RegExp) =>
      screen.getByLabelText(label, { selector: 'input:not([type=checkbox])' })

    await person.selectOptions(screen.getByLabelText(/^Lieferant/), 's-2')
    await person.type(input(/^Rechnungsnummer/), '2020/774')
    await person.type(input(/^Rechnungsdatum/), issuedOn)
    if (suppliedOn !== null) {
      await person.type(input(/^Leistung am/), suppliedOn)
    }
    await person.type(input(/^Netto/), '100,00')
    expect(screen.getByLabelText<HTMLInputElement>('Steuer').value).toBe('16,00')
    await person.click(save)
    await waitFor(() =>
      expect(sent('POST', '/incoming-invoices')).toMatchObject([
        { positions: [{ netCents: 10_000, taxCents: 1_600 }] },
      ]),
    )
  })

  it('takes its own proposal of the tax along to another day, and leaves what was typed', async () => {
    shown(<NewIncomingInvoiceScreen />)

    const person = userEvent.setup()
    const input = async (label: RegExp) =>
      screen.findByLabelText<HTMLInputElement>(label, {
        selector: 'input:not([type=checkbox])',
      })
    const tax = () => screen.getByLabelText<HTMLInputElement>('Steuer')

    await person.type(await input(/^Rechnungsdatum/), '2020-12-31')
    await person.type(await input(/^Netto/), '100,00')
    expect(tax().value).toBe('16,00')
    expect(screen.getByRole('option', { name: '16 %' })).toBeDefined()
    await person.clear(await input(/^Rechnungsdatum/))
    await person.type(await input(/^Rechnungsdatum/), '2021-01-05')
    expect(tax().value).toBe('19,00')
    // Supplied before, at the rate of then.
    await person.type(await input(/^Leistung am/), '2020-12-31')
    expect(tax().value).toBe('16,00')

    // Typed, though it says what the form proposed.
    await person.clear(tax())
    await person.type(tax(), '16,00')
    await person.clear(await input(/^Leistung am/))
    expect(tax().value).toBe('16,00')
    await person.type(await input(/^Netto/), '{Backspace}1')
    expect(tax().value).toBe('19,00')
  })

  it('changes one with the count its form was opened with', async () => {
    serverSays('PUT', '/incoming-invoices/i-1', { id: 'i-1' })
    shown(<EditIncomingInvoiceScreen />)

    const person = userEvent.setup()
    const number = await screen.findByLabelText(/^Rechnungsnummer/, {
      selector: 'input:not([type=checkbox])',
    })

    await person.clear(number)
    await person.type(number, 'RG-88124')
    // Somebody else changed it meanwhile: the form still says which one it was opened with.
    serverSays('GET', '/incoming-invoices/i-1', { ...view, version: 4 })
    await act(() => client.invalidateQueries())
    await person.click(screen.getByRole('button', { name: 'Betrag 2 entfernen' }))
    await person.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(address.went).toEqual(['/eingangsrechnungen/i-1'])
    })
    expect(sent('PUT', '/incoming-invoices/i-1')).toMatchObject([
      {
        version: 3,
        number: 'RG-88124',
        positions: [{ account: '3400', netCents: 10_500, taxCents: 1_995, jobId: 'j-1' }],
      },
    ])
  })
})

describe('an invoice of a supplier', () => {
  it('names the job of a position to everybody, and leads there whoever has the jobs (#326)', async () => {
    const job = 'A-2026-0042 Zählerschrank'

    signedInAs(roles.tax_adviser.permissions)

    const { unmount } = shown(<IncomingInvoiceScreen />)

    expect(await screen.findAllByText(job)).not.toHaveLength(0)
    expect(screen.queryByRole('link', { name: job })).toBeNull()
    unmount()
    signedInAs(roles.bookkeeping.permissions)
    shown(<IncomingInvoiceScreen />)
    expect((await screen.findByRole('link', { name: job })).getAttribute('href')).toBe(
      '/auftraege/j-1',
    )
  })

  it('leads to a job the server neither numbers nor names by the word alone (#326)', async () => {
    serverSays('GET', '/incoming-invoices/i-1', {
      ...view,
      positions: view.positions.map((each) => ({
        ...each,
        jobNumber: null,
        jobDesignation: null,
      })),
    })
    shown(<IncomingInvoiceScreen />)

    expect((await screen.findByRole('link', { name: 'Auftrag' })).getAttribute('href')).toBe(
      '/auftraege/j-1',
    )
  })

  it('says what is missing on it, and is approved as it was shown', async () => {
    serverSays('POST', '/incoming-invoices/i-1/approval', { id: 'i-1' })
    shown(<IncomingInvoiceScreen />)

    const person = userEvent.setup()

    const lacking = (await screen.findByText(/Auf der Rechnung fehlt/)).textContent

    expect(lacking).toContain('Tag oder Monat der Lieferung oder Leistung')
    expect(lacking).toContain('deshalb bucht die Freigabe sie nicht')
    await person.click(screen.getByRole('button', { name: 'Freigeben und buchen' }))

    const question = await screen.findByRole('alertdialog')

    expect(sent('POST', '/incoming-invoices/i-1/approval')).toEqual([])
    await person.click(within(question).getByRole('button', { name: 'Freigeben und buchen' }))
    await waitFor(() => {
      expect(sent('POST', '/incoming-invoices/i-1/approval')).toEqual([{ version: 3 }])
    })
    // Read afresh, whatever came of it.
    await waitFor(() => {
      expect(sent('GET', '/incoming-invoices/i-1').length).toBeGreaterThan(1)
    })
  })

  it.each([
    { state: 'approved' as const, taxWithheld: true, says: 'diese stornieren und neu erfassen' },
    { state: 'cancelled' as const, taxWithheld: true, says: 'Der Lieferant kann die Rechnung' },
    // A small business deducts no tax, whatever the invoice shows.
    { state: 'approved' as const, taxWithheld: false, says: 'Der Lieferant kann die Rechnung' },
  ])('says what follows from a lack while it is $state ($taxWithheld)', async ({ says, ...is }) => {
    serverSays('GET', '/incoming-invoices/i-1', { ...view, ...is, openCents: 15_245 })
    shown(<IncomingInvoiceScreen />)
    expect((await screen.findByText(/Auf der Rechnung fehlt/)).textContent).toContain(says)
  })

  it('names the tax on imports on a phone, which has no net amount (#1473)', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    const [first] = view.positions

    serverSays('GET', '/incoming-invoices/i-1', {
      ...view,
      positions: [
        { ...first, account: '3400', netCents: 4_000, taxCents: 760 },
        { ...first, account: '3100', tax: 'import', netCents: 0, taxCents: 20_000 },
      ],
    })
    shown(<IncomingInvoiceScreen />)

    const amount = async (account: string) =>
      said((await screen.findByText(`Konto ${account}`)).closest('li') ?? undefined)

    expect(await amount('3400')).toContain('40,00 €')
    expect(await amount('3100')).toMatch(/Einfuhrumsatzsteuer.*200,00 €/)
    // What the carrier's own invoice lacks does not touch it.
    expect(screen.getByText(/Die Einfuhrumsatzsteuer zählt trotzdem/)).toBeTruthy()
  })

  it('is turned down only with a reason', async () => {
    serverSays('POST', '/incoming-invoices/i-1/rejection', { message: 'Schon entschieden.' }, 422)
    shown(<IncomingInvoiceScreen />)

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Ablehnen' }))

    const dialog = await screen.findByRole('dialog')

    await person.click(within(dialog).getByRole('button', { name: 'Ablehnen' }))
    expect(within(dialog).getByText('Bitte einen Grund nennen.')).toBeTruthy()
    await person.type(within(dialog).getByLabelText(/^Grund/), ' Summe falsch ')
    await person.click(within(dialog).getByRole('button', { name: 'Ablehnen' }))
    await waitFor(() => {
      expect(sent('POST', '/incoming-invoices/i-1/rejection')).toEqual([
        { version: 3, reason: 'Summe falsch' },
      ])
    })
    expect((await screen.findByRole('alert')).textContent).toBe('Schon entschieden.')
  })

  /** Opens the payment of the approved invoice on a day. */
  async function paying(now: string, change: Partial<IncomingInvoiceView> = {}) {
    serverSays('GET', '/incoming-invoices/i-1', {
      ...view,
      state: 'approved',
      openCents: 15_245,
      ...change,
    })
    serverSays('POST', '/incoming-invoices/i-1/payments', { id: 'z-1' }, 201)
    vi.setSystemTime(new Date(`${now}T10:00:00Z`))
    shown(<IncomingInvoiceScreen />)

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Zahlung erfassen' }))

    const dialog = within(await screen.findByRole('dialog'))
    const amount = dialog.getByLabelText<HTMLInputElement>(/^Betrag in Euro/)
    const on = dialog.getByLabelText(/^Gezahlt am/)

    return {
      person,
      dialog,
      amount,
      paidOn: async (day: string) => {
        await person.clear(on)
        await person.type(on, day)
      },
      book: async () => {
        await person.click(dialog.getByRole('button', { name: 'Zahlung buchen' }))
        await waitFor(() => {
          expect(sent('POST', '/incoming-invoices/i-1/payments')).toHaveLength(1)
        })

        return sent('POST', '/incoming-invoices/i-1/payments')[0]
      },
    }
  }

  it('is paid with the discount of the day it was paid on, whenever it is recorded', async () => {
    const { person, dialog, amount, paidOn, book } = await paying('2026-10-20')

    // Today is the day after: nothing comes off.
    expect(amount.value).toBe('152,45')
    expect(dialog.queryByRole('checkbox')).toBeNull()
    await paidOn('2026-10-19')
    expect(amount.value).toBe('149,40')
    await person.click(dialog.getByRole('checkbox'))
    expect(amount.value).toBe('152,45')
    await person.click(dialog.getByRole('checkbox'))
    expect(await book()).toEqual({
      from: 'bank',
      version: 3,
      paidOn: '2026-10-19',
      amountCents: 14_940,
      discountCents: 305,
    })
  })

  it('takes the discount of the step the day falls into', async () => {
    const { amount, paidOn } = await paying('2026-11-02', {
      discountSteps: [
        {
          until: '2026-10-19',
          hundredths: 300,
          baseCents: null,
          lastDay: '2026-10-19',
          cents: 457,
        },
        {
          until: '2026-10-30',
          hundredths: 200,
          baseCents: null,
          lastDay: '2026-10-30',
          cents: 305,
        },
      ],
    })

    await paidOn('2026-10-30')
    expect(amount.value).toBe('149,40')
    await paidOn('2026-10-19')
    expect(amount.value).toBe('147,88')
  })

  it('takes a part of the discount with a part of the invoice, and the rest with the rest', async () => {
    const { person, dialog, amount, book } = await paying('2026-10-12')

    await person.clear(amount)
    await person.type(amount, '100')
    expect(dialog.getByText(/Skonto 2,04\s€ abgezogen/)).toBeTruthy()
    // More than is left with the discount leaves less of it.
    await person.clear(amount)
    await person.type(amount, '151,45')
    expect(dialog.getByText(/Skonto 1,00\s€ abgezogen/)).toBeTruthy()
    await person.clear(amount)
    await person.type(amount, '100')
    expect(await book()).toEqual({
      from: 'bank',
      version: 3,
      paidOn: '2026-10-12',
      amountCents: 10_000,
      discountCents: 204,
    })
  })

  it('keeps what was typed with the discount unticked and where the server refuses it', async () => {
    const { person, dialog, amount } = await paying('2026-10-12')

    await person.clear(amount)
    await person.type(amount, '100')
    await person.click(dialog.getByRole('checkbox'))
    expect(amount.value).toBe('100')
    serverSays('POST', '/incoming-invoices/i-1/payments', { message: 'Der Monat ist zu.' }, 422)
    await person.click(dialog.getByRole('button', { name: 'Zahlung buchen' }))
    expect((await dialog.findByRole('alert')).textContent).toBe('Der Monat ist zu.')
    expect(amount.value).toBe('100')
    expect(sent('POST', '/incoming-invoices/i-1/payments')).toMatchObject([
      { amountCents: 10_000, discountCents: 0 },
    ])

    // Somebody else paid on it meanwhile: what was asked is about an invoice that is no more.
    serverSays('GET', '/incoming-invoices/i-1', {
      ...view,
      state: 'approved',
      openCents: 5_245,
      version: 4,
    })
    await person.click(dialog.getByRole('button', { name: 'Zahlung buchen' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('says how the discount is booked, where it is all that is left', async () => {
    const { dialog, amount } = await paying('2026-10-12', {
      openCents: 305,
      payments: [
        {
          id: 'z-0',
          paidOn: '2026-10-10',
          amountCents: 14_940,
          discountCents: 0,
          cancelledAt: null,
          cashNumber: null,
        },
      ],
    })

    expect(dialog.getByText(/stornieren und mit Skonto neu erfassen/)).toBeTruthy()
    expect(dialog.queryByRole('checkbox')).toBeNull()
    expect(amount.value).toBe('3,05')
  })

  it('takes off what the payment before left out of the discount', async () => {
    const payment = (discountCents: number, cancelledAt: string | null = null) => ({
      id: `z-${String(discountCents)}`,
      paidOn: '2026-10-11' as const,
      amountCents: 10_000,
      discountCents,
      cancelledAt,
      cashNumber: null,
    })
    const { amount } = await paying('2026-10-12', {
      openCents: 5_245,
      // One that was cancelled says nothing about what is left.
      payments: [payment(305, '2026-10-11T08:00:00.000Z'), payment(0)],
    })

    expect(amount.value).toBe('49,40')
  })

  it('says that a paper is not checked for viruses where nothing checks it', async () => {
    serverSays('GET', '/incoming-invoices/i-1', { ...view, scanned: false })
    shown(<IncomingInvoiceScreen />)
    expect(await screen.findByText(/nicht auf Viren/)).toBeDefined()
  })

  it('is paid out of the cash, where its line is then cancelled (#1324)', async () => {
    const { person, dialog, book } = await paying('2026-10-20')

    await person.selectOptions(dialog.getByLabelText('Bezahlt'), 'cash')
    expect(dialog.getByText(/Das Kassenbuch bekommt ihre Zeile/)).toBeTruthy()
    serverSays('GET', '/incoming-invoices/i-1', {
      ...view,
      state: 'approved',
      openCents: 0,
      version: 4,
      payments: [
        {
          id: 'z-1',
          paidOn: '2026-10-20',
          amountCents: 15_245,
          discountCents: 0,
          cancelledAt: null,
          cashNumber: 12,
        },
      ],
    })
    expect(await book()).toEqual({
      from: 'cash',
      version: 3,
      paidOn: '2026-10-20',
      amountCents: 15_245,
      discountCents: 0,
    })

    const payments = within(await screen.findByRole('list', { name: 'Zahlungen' }))

    expect(payments.getByText(/Nr\. 12/)).toBeTruthy()
    expect(payments.getByRole('link', { name: 'Kassenbuch' }).getAttribute('href')).toBe(
      '/kassenbuch',
    )
    expect(payments.queryByRole('button')).toBeNull()
  })

  it('is let through and paid at a counter in one step, by whoever may do both (#1324)', async () => {
    serverSays('POST', '/incoming-invoices/i-1/payments', { id: 'z-1' }, 201)
    shown(<IncomingInvoiceScreen />)

    const person = userEvent.setup()
    const buy = 'Freigeben und bar bezahlen'

    await person.click(await screen.findByRole('button', { name: buy }))

    const dialog = within(await screen.findByRole('dialog', { name: buy }))

    expect(dialog.queryByLabelText('Bezahlt')).toBeNull()
    // Nothing is paid on it yet, so all of it is open, less the discount of today.
    expect(dialog.getByLabelText<HTMLInputElement>(/^Betrag in Euro/).value).toBe('149,40')
    await person.click(dialog.getByRole('button', { name: 'Freigeben und buchen' }))
    await waitFor(() => {
      expect(sent('POST', '/incoming-invoices/i-1/payments')).toEqual([
        {
          from: 'cash',
          approve: true,
          version: 3,
          paidOn: '2026-10-09',
          amountCents: 14_940,
          discountCents: 305,
        },
      ])
    })
    cleanup()
    signedInAs(['incoming_invoice.read', 'incoming_invoice.approve'])
    shown(<IncomingInvoiceScreen />)
    await screen.findByRole('button', { name: 'Ablehnen' })
    expect(screen.queryByRole('button', { name: buy })).toBeNull()
  })

  it('takes a paper while it waits, and names it', async () => {
    serverSays('POST', '/incoming-invoices/i-1/file?version=3', { id: 'i-1' }, 201)
    shown(<IncomingInvoiceScreen />)

    const person = userEvent.setup()
    const paper = new File(['%PDF-'], 'Rechnung.pdf', { type: 'application/pdf' })

    await person.upload(await screen.findByLabelText('Datei der Rechnung auswählen'), paper)
    await waitFor(() => {
      expect(sent('POST', '/incoming-invoices/i-1/file?version=3')).toEqual([paper])
      expect(calls.find((call) => call.body === paper)?.name).toBe('Rechnung.pdf')
    })
  })

  it.each([
    { rights: ['incoming_invoice.read'], state: 'entered' as const, offers: [] },
    {
      rights: ['incoming_invoice.read', 'incoming_invoice.write'],
      state: 'entered' as const,
      offers: ['Ändern', 'Datei hinzufügen'],
    },
    {
      rights: everything,
      state: 'entered' as const,
      offers: [
        'Ändern',
        'Ablehnen',
        'Freigeben und bar bezahlen',
        'Freigeben und buchen',
        'Datei hinzufügen',
      ],
    },
    {
      rights: ['incoming_invoice.read', 'payment.write'],
      state: 'approved' as const,
      offers: ['Zahlung erfassen'],
    },
    { rights: everything, state: 'rejected' as const, offers: [] },
  ])('offers $offers with $rights while it is $state', async ({ rights, state, offers }) => {
    signedInAs(rights)
    serverSays('GET', '/incoming-invoices/i-1', {
      ...view,
      state,
      openCents: state === 'approved' ? 15_245 : null,
      reason: state === 'rejected' ? 'Doppelt' : null,
    })
    shown(<IncomingInvoiceScreen />)
    await screen.findByRole('heading', { name: 'Rechnung RG-88123' })

    expect(
      screen
        .queryAllByRole('button')
        .map((button) => button.textContent)
        .filter((name) => name !== 'Eingangsrechnungen'),
    ).toEqual(offers)
  })
})
