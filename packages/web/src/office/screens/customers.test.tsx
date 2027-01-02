import 'fake-indexeddb/auto'

import { berlinClock } from '@opengewerk/domain'
import { SyncProvider, openLocalStore, RequestRefused } from '@opengewerk/platform-web/sync'
import { TestServer } from '@opengewerk/platform-web/testing'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SyncClient } from '../../sync/client.js'
import { CustomerList, CustomerScreen, EditCustomerScreen, NewCustomerScreen } from './customers.js'
import { aTenantChoice } from '../../session/test-tenants.js'

/**
 * The customers as the canvas draws them (#219): the list at every width of
 * the board "Breiten und Auflösungen" (#218), the record, and a new customer
 * on a screen of its own. And the country of a customer (#144): the form
 * wrote Germany into every customer and had no field for anything else, while
 * the country decides whether the customer gets an e-invoice.
 */

let server: TestServer
/** The client of the screen mounted last, to hear of a change of another device. */
let lastClient: SyncClient | undefined
let counter = 0

/** A window of this width, as far as `matchMedia` is asked about it. */
function windowOf(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const least = /min-width:\s*([\d.]+)rem/.exec(query)

    return {
      matches: least ? width >= Number(least[1]) * 16 : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }
  })
}

function customer(id: string, name: string, kind: string, city: string) {
  return {
    id,
    name,
    kind,
    postalCode: '22301',
    city,
    country: 'DE',
    isBusiness: kind !== 'private',
    isConstructionServiceRecipient: false,
    createdAt: '2024-03-12T09:00:00.000Z',
    version: 1,
    deletedAt: null,
  }
}

async function mount(path: string) {
  const client = await SyncClient.start({
    store: await openLocalStore(`kunden${String((counter += 1))}`),
    transport: server,
    writer: server,
    deviceId: 'office-computer',
    entities: ['customers', 'sites', 'jobs'],
    onSignedOut: () => {},
  })

  lastClient = client
  await client.synchronise()

  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/', component: CustomerList }),
      createRoute({
        getParentRoute: () => root,
        path: '/kunden/neu',
        component: NewCustomerScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/kunden/$customerId',
        component: CustomerScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/kunden/$customerId/bearbeiten',
        component: EditCustomerScreen,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  render(
    <QueryClientProvider client={queries}>
      <SyncProvider client={client}>
        <RouterProvider router={router} />
      </SyncProvider>
    </QueryClientProvider>,
  )

  return router
}

beforeEach(() => {
  server = new TestServer()
  windowOf(1280)
  vi.stubGlobal('fetch', (path: string) => {
    const answers = new Map<string, unknown>([
      [
        '/api/auth/get-session',
        {
          user: { id: 'u-1', email: 'u-1@nord.example.de', name: 'u-1' },
          session: { activeTenantId: 't-1' },
        },
      ],
      ['/auth/tenants', [aTenantChoice(['office'])]],
      // The lead a customer came from (#312).
      [
        '/prospects',
        [
          {
            id: 'l-1',
            name: 'Klaus Lehmann',
            customerId: 'c-1',
            source: 'referral',
            stage: 'qualified',
            createdAt: '2026-10-28T09:00:00.000Z',
          },
        ],
      ],
    ])

    return Promise.resolve(
      new Response(JSON.stringify(answers.get(path) ?? {}), {
        status: answers.has(path) ? 200 : 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the list of customers', () => {
  it('shows every column from 1024 pixels on, and the one action leads to a new customer', async () => {
    server.put('customers', customer('c-1', 'Familie Berg', 'private', 'Hamburg'))
    server.put('sites', { id: 's-1', customerId: 'c-1', designation: 'Wohnhaus', version: 1 })
    server.put('jobs', {
      id: 'j-1',
      customerId: 'c-1',
      designation: 'Wallbox',
      kind: 'service',
      status: 'active',
      version: 1,
    })
    const router = await mount('/')
    const user = userEvent.setup()

    const table = await screen.findByRole('table', { name: 'Alle Kunden des Betriebs' })

    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Name', 'Art', 'Ort', 'Objekte', 'Offen'])
    expect(await within(table).findByRole('cell', { name: '22301 Hamburg' })).toBeDefined()
    // In the head, and read out once more whenever the search changes it.
    expect(screen.getAllByText('1 Eintrag')).toHaveLength(2)

    await user.click(screen.getByRole('button', { name: 'Neuer Kunde' }))
    expect(router.state.location.pathname).toBe('/kunden/neu')
  })

  it('says so when a search finds nothing, rather than that there is no customer (#223)', async () => {
    server.put('customers', customer('c-1', 'Familie Berg', 'private', 'Hamburg'))
    await mount('/')
    const user = userEvent.setup()

    await screen.findByRole('table', { name: 'Alle Kunden des Betriebs' })
    await user.type(screen.getByLabelText('Kunden durchsuchen'), 'Zwickau')

    expect(await screen.findByText('Für „Zwickau“ gibt es keinen Treffer.')).toBeDefined()
  })

  it('turns into one card per customer on a phone', async () => {
    windowOf(390)
    server.put('customers', customer('c-1', 'Familie Berg', 'private', 'Hamburg'))
    await mount('/')

    const card = await screen.findByRole('link', { name: /Familie Berg/ })

    expect(card.textContent).toContain('Privat · 22301 Hamburg')
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('shows the selected customer beside the list from 1600 pixels on', async () => {
    windowOf(1920)
    server.put('customers', customer('c-1', 'Familie Berg', 'private', 'Hamburg'))
    server.put(
      'customers',
      customer('c-2', 'Hausverwaltung Nordblick', 'property_management', 'Hamburg'),
    )
    const router = await mount('/')
    const user = userEvent.setup()

    // The first row is selected until another is.
    expect(
      await screen.findByRole('complementary', { name: 'Vorschau: Familie Berg' }),
    ).toBeDefined()

    await user.click(screen.getByRole('link', { name: 'Hausverwaltung Nordblick' }))

    expect(
      await screen.findByRole('complementary', { name: 'Vorschau: Hausverwaltung Nordblick' }),
    ).toBeDefined()
    expect(router.state.location.pathname).toBe('/')

    // One column fewer beside the preview.
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).not.toContain(
      'Objekte',
    )
  })

  it.each([2560, 3200])(
    'shows what is open and every payment in the record beside the list too, %i pixels wide (#1165)',
    async (width) => {
      windowOf(width)
      server.put('customers', customer('c-1', 'Familie Berg', 'private', 'Hamburg'))
      await mount('/')

      const record = await screen.findByRole('region', { name: 'Kundenakte' })

      // Asked of the server, which this test does not answer: each card says so.
      expect(await within(record).findByText('Offene Posten')).toBeDefined()
      expect(await within(record).findByText('Zahlungen')).toBeDefined()
    },
  )

  it('says how the first customer comes about while there is none', async () => {
    await mount('/')

    expect(await screen.findByRole('heading', { name: 'Noch kein Kunde angelegt' })).toBeDefined()
    expect(screen.getAllByText('0 Einträge')).not.toHaveLength(0)
  })
})

describe('the record of a customer', () => {
  it('carries the kind, the facts and the objects with what runs there', async () => {
    server.put(
      'customers',
      customer('c-1', 'Hausverwaltung Nordblick', 'property_management', 'Hamburg'),
    )
    server.put('sites', {
      id: 's-1',
      customerId: 'c-1',
      designation: 'Elbchaussee 140',
      version: 1,
    })
    server.put('jobs', {
      id: 'j-1',
      customerId: 'c-1',
      siteId: 's-1',
      designation: 'Klingelanlage',
      kind: 'service',
      status: 'active',
      version: 1,
    })
    await mount('/kunden/c-1')

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Hausverwaltung Nordblick' }),
    ).toBeDefined()
    expect(screen.getByText('Kunde seit 12.03.2024 · 1 Objekt · 1 Auftrag läuft')).toBeDefined()

    const facts = screen.getByRole('region', { name: 'Stammdaten' })

    expect(within(facts).getByText('Nein, § 13b UStG')).toBeDefined()
    expect(within(facts).getByText('Nur zu einem Wartungsvertrag')).toBeDefined()

    const sites = screen.getByRole('table', { name: 'Objekte des Kunden' })

    expect(within(sites).getByRole('link', { name: 'Elbchaussee 140' })).toBeDefined()
    expect(
      within(screen.getByRole('table', { name: 'Aufträge des Kunden' })).getByText('Laufend'),
    ).toBeDefined()
  })
})

describe('a new customer who is there already (#349)', () => {
  it('is told with the way to the one there is, and kept from nothing', async () => {
    server.put('customers', {
      ...customer('c-1', 'Familie Berg', 'private', 'Hamburg'),
      email: 'familie@berg.example',
    })
    await mount('/kunden/neu')
    await userEvent.type(await screen.findByLabelText('Name'), 'Jemand anders')
    expect(screen.queryByText(/Gibt es wohl schon/)).toBeNull()
    await userEvent.type(screen.getByLabelText('E-Mail'), 'FAMILIE@berg.example')

    const note = await screen.findByText(/Gibt es wohl schon/)

    expect(within(note).getByRole('link', { name: 'Familie Berg' }).getAttribute('href')).toBe(
      '/kunden/c-1',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Kunde anlegen' }))
    await waitFor(() => {
      expect(server.all('customers').map((each) => each['name'])).toEqual([
        'Familie Berg',
        'Jemand anders',
      ])
    })
  })
})

describe('the reminders of a customer (#316)', () => {
  it('show what they rest on among the facts', async () => {
    server.put('customers', {
      ...customer('c-1', 'Klaus Lehmann', 'private', 'Hamburg'),
      email: 'lehmann@example.com',
      reminderGround: 'existing_customer',
      reminderGroundOn: '2024-03-12',
      objectionNoticeAddress: 'lehmann@example.com',
    })
    await mount('/kunden/c-1')

    const facts = await screen.findByRole('region', { name: 'Stammdaten' })

    expect(
      within(facts).getByText('Bestandskunde nach § 7 Abs. 3 UWG, seit 12.03.2024'),
    ).toBeDefined()
  })

  /**
   * Not confirmed, and confirmed for an address the customer no longer has
   * (#1026): the record says the notice is not confirmed.
   */
  it.each([
    ['nobody confirmed', null],
    ['confirmed for another address', 'alt.lehmann@example.com'],
  ])(
    'say of a customer of the business whose notice %s that it is not confirmed',
    async (_how, confirmedFor) => {
      server.put('customers', {
        ...customer('c-1', 'Klaus Lehmann', 'private', 'Hamburg'),
        email: 'lehmann@example.com',
        reminderGround: 'existing_customer',
        reminderGroundOn: '2024-03-12',
        objectionNoticeAddress: confirmedFor,
      })
      await mount('/kunden/c-1')

      const facts = await screen.findByRole('region', { name: 'Stammdaten' })

      expect(
        within(facts).getByText(
          'Bestandskunde nach § 7 Abs. 3 UWG, seit 12.03.2024, Hinweis bei der Erhebung nicht bestätigt',
        ),
      ).toBeDefined()
    },
  )

  /**
   * The confirmation that the customer was told about the objection when the
   * address was collected (#1026): asked for with a customer of the business
   * and sent with it, and with another ground not at all.
   */
  it('send the confirmation of the notice with a customer of the business, and with no other ground', async () => {
    await mount('/kunden/neu')
    const user = userEvent.setup()
    const notice = /Bei der Erhebung der Adresse auf das Widerspruchsrecht hingewiesen/

    await user.type(await screen.findByLabelText('Name'), 'Familie Gruber')
    await user.type(screen.getByLabelText('E-Mail'), 'gruber@example.com')
    await user.selectOptions(screen.getByLabelText('Grundlage'), 'Einwilligung')
    expect(screen.queryByLabelText(notice)).toBeNull()
    await user.selectOptions(
      screen.getByLabelText('Grundlage'),
      'Bestandskunde nach § 7 Abs. 3 UWG',
    )
    await user.click(screen.getByLabelText(notice))
    await user.selectOptions(screen.getByLabelText('Grundlage'), 'Einwilligung')
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    await waitFor(() => {
      expect(server.all('customers')).toHaveLength(1)
    })
    expect(server.all('customers')[0]).toMatchObject({ reminderGround: 'consent' })
    expect(server.all('customers')[0]?.['objectionNoticeAddress'] ?? null).toBeNull()
  })

  /**
   * Confirmed for the address the form holds (#1026): without one there is
   * nothing to confirm, and the box waits for it.
   */
  it('send a customer of the business with the notice confirmed for its address', async () => {
    await mount('/kunden/neu')
    const user = userEvent.setup()
    const notice = () =>
      screen.getByLabelText(
        /Bei der Erhebung der Adresse auf das Widerspruchsrecht hingewiesen/,
      ) as HTMLInputElement

    await user.type(await screen.findByLabelText('Name'), 'Familie Gruber')
    await user.selectOptions(
      screen.getByLabelText('Grundlage'),
      'Bestandskunde nach § 7 Abs. 3 UWG',
    )
    expect(notice().disabled).toBe(true)

    await user.type(screen.getByLabelText('E-Mail'), 'gruber@example.com')
    await user.click(notice())
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    await waitFor(() => {
      expect(server.all('customers')).toHaveLength(1)
    })
    expect(server.all('customers')[0]).toMatchObject({
      reminderGround: 'existing_customer',
      objectionNoticeAddress: 'gruber@example.com',
    })
  })

  /**
   * The notice is confirmed for the address it was given for (#1026,
   * CodeRabbit): a new address leaves the box empty, the old one ticks it
   * again, and the form sends what is ticked for the address it holds.
   */
  it('empty the confirmation of the notice with a new address', async () => {
    await mount('/kunden/neu')
    const user = userEvent.setup()
    const notice = () =>
      screen.getByLabelText(
        /Bei der Erhebung der Adresse auf das Widerspruchsrecht hingewiesen/,
      ) as HTMLInputElement
    const email = () => screen.getByLabelText('E-Mail') as HTMLInputElement

    await user.type(await screen.findByLabelText('Name'), 'Familie Albers')
    await user.type(email(), 'albers@example.com')
    await user.selectOptions(
      screen.getByLabelText('Grundlage'),
      'Bestandskunde nach § 7 Abs. 3 UWG',
    )
    await user.click(notice())
    expect(notice().checked).toBe(true)

    await user.type(email(), 'x')
    expect(notice().checked).toBe(false)

    await user.type(email(), '{Backspace}')
    expect(notice().checked).toBe(true)

    await user.clear(email())
    await user.type(email(), 'neu.albers@example.com')
    expect(notice().checked).toBe(false)

    await user.click(notice())
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    await waitFor(() => {
      expect(server.all('customers')).toHaveLength(1)
    })
    expect(server.all('customers')[0]).toMatchObject({
      email: 'neu.albers@example.com',
      objectionNoticeAddress: 'neu.albers@example.com',
    })
  })

  /** A writer that takes a change of master data and keeps what it was sent. */
  function recording(): Record<string, unknown>[] {
    const sent: Record<string, unknown>[] = []

    server.patch = (entity, id, values) => {
      sent.push({ ...values })
      const current = server.all(entity).find((row) => row['id'] === id) ?? {}

      server.put(entity, { ...current, ...values, version: Number(current['version'] ?? 1) + 1 })

      return Promise.resolve()
    }

    return sent
  }

  /**
   * A customer of the business stored before the question: the office ticks
   * the box and saves, and only that goes to the route, as every change of
   * master data sends only what changed (#1026, the review).
   */
  it('send the confirmation alone for a customer of the business stored before', async () => {
    server.put('customers', {
      ...customer('c-1', 'Familie Gruber', 'private', 'Hamburg'),
      email: 'gruber@example.com',
      reminderGround: 'existing_customer',
      reminderGroundOn: '2024-03-12',
    })
    const sent = recording()

    await mount('/kunden/c-1/bearbeiten')
    const user = userEvent.setup()

    await user.click(
      await screen.findByLabelText(
        /Bei der Erhebung der Adresse auf das Widerspruchsrecht hingewiesen/,
      ),
    )
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(sent).toEqual([{ objectionNoticeAddress: 'gruber@example.com' }])
    })
  })

  /**
   * A confirmation nobody changed in the form stays out of the write (#1026,
   * the review): not when the stored address is typed again, not from a row
   * this device holds from before the question, and not with a new address,
   * for which the confirmation of the old one confirms nothing anyway.
   */
  it.each([
    ['the stored address typed again', 'gruber@example.com', 'gruber@example.com', {}],
    ['a row of the version before', undefined, 'gruber@example.com', {}],
    [
      'a new address',
      'gruber@example.com',
      'neu.gruber@example.com',
      { email: 'neu.gruber@example.com' },
    ],
  ])('send no confirmation nobody changed, with %s', async (_how, confirmedFor, typed, more) => {
    server.put('customers', {
      ...customer('c-1', 'Familie Gruber', 'private', 'Hamburg'),
      email: 'gruber@example.com',
      reminderGround: 'existing_customer',
      reminderGroundOn: '2024-03-12',
      ...(confirmedFor === undefined ? {} : { objectionNoticeAddress: confirmedFor }),
    })
    const sent = recording()

    await mount('/kunden/c-1/bearbeiten')
    const user = userEvent.setup()
    const email = (await screen.findByLabelText('E-Mail')) as HTMLInputElement

    await user.clear(email)
    await user.type(email, typed)
    await user.type(screen.getByLabelText('Telefon'), '040 123')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(sent).toEqual([{ ...more, phone: '040 123' }])
    })
  })

  /**
   * What changed in the form is measured against what it opened with (#1026,
   * the review): a confirmation another device gave or took away while the
   * form was open stays as that device left it, in both directions, also
   * when this device changes the address after it.
   */
  it.each([
    ['given', null, 'berg@example.com', '040 789', { phone: '040 789' }],
    ['taken away', 'berg@example.com', null, '040 789', { phone: '040 789' }],
    [
      'given, before a new address',
      null,
      'berg@example.com',
      null,
      { email: 'neu.berg@example.com' },
    ],
  ])(
    'leave a confirmation another device %s while the form was open',
    async (_how, before, after, phone, expected) => {
      server.put('customers', {
        ...customer('c-4', 'Familie Berg', 'private', 'Hamburg'),
        email: 'berg@example.com',
        reminderGround: 'existing_customer',
        reminderGroundOn: '2024-03-12',
        objectionNoticeAddress: before,
      })
      const sent = recording()

      await mount('/kunden/c-4/bearbeiten')
      const user = userEvent.setup()
      const email = (await screen.findByLabelText('E-Mail')) as HTMLInputElement

      server.put('customers', {
        ...(server.all('customers').find((row) => row['id'] === 'c-4') ?? {}),
        objectionNoticeAddress: after,
        version: 2,
      })
      await lastClient?.synchronise()

      if (phone === null) {
        await user.clear(email)
        await user.type(email, 'neu.berg@example.com')
      } else {
        await user.type(screen.getByLabelText('Telefon'), phone)
      }

      await user.click(screen.getByRole('button', { name: 'Speichern' }))

      await waitFor(() => {
        expect(sent).toEqual([expected])
      })
      expect(
        server.all('customers').find((row) => row['id'] === 'c-4')?.['objectionNoticeAddress'],
      ).toBe(after)
    },
  )

  /**
   * Only the box changes what is confirmed (#1026, the review): an address
   * spelled otherwise than the confirmation does not give again one another
   * device took away, and a new address typed here does not take away the one
   * another device gave for it.
   */
  it.each([
    [
      'take back a confirmation, with the address spelled otherwise',
      { email: 'Berg@example.com', objectionNoticeAddress: 'berg@example.com' },
      { objectionNoticeAddress: null },
      null,
      { phone: '040 789' },
    ],
    [
      'confirm the new address this device types too',
      { email: 'berg@example.com', objectionNoticeAddress: 'berg@example.com' },
      { email: 'neu.berg@example.com', objectionNoticeAddress: 'neu.berg@example.com' },
      'neu.berg@example.com',
      { phone: '040 789' },
    ],
    [
      // The address of before stays out of the write (CodeRabbit): it would
      // put back the old one, and the route would take the confirmation away.
      'change the address and confirm it, while this one changes the phone',
      { email: 'berg@example.com', objectionNoticeAddress: 'berg@example.com' },
      { email: 'neu.berg@example.com', objectionNoticeAddress: 'neu.berg@example.com' },
      null,
      { phone: '040 789' },
    ],
  ])(
    'leave it as it is when another device does %s',
    async (_how, opened, meanwhile, typed, expected) => {
      server.put('customers', {
        ...customer('c-4', 'Familie Berg', 'private', 'Hamburg'),
        reminderGround: 'existing_customer',
        reminderGroundOn: '2024-03-12',
        ...opened,
      })
      const sent = recording()

      await mount('/kunden/c-4/bearbeiten')
      const user = userEvent.setup()
      const email = (await screen.findByLabelText('E-Mail')) as HTMLInputElement

      server.put('customers', {
        ...(server.all('customers').find((row) => row['id'] === 'c-4') ?? {}),
        ...meanwhile,
        version: 2,
      })
      await lastClient?.synchronise()

      if (typed !== null) {
        await user.clear(email)
        await user.type(email, typed)
      }

      await user.type(screen.getByLabelText('Telefon'), '040 789')
      await user.click(screen.getByRole('button', { name: 'Speichern' }))

      await waitFor(() => {
        expect(sent).toEqual([expected])
      })
      expect(
        server.all('customers').find((row) => row['id'] === 'c-4')?.['objectionNoticeAddress'],
      ).toBe(meanwhile.objectionNoticeAddress)
    },
  )

  /**
   * Back at the address the form opened with, the box says what it says for
   * that address (#1026, the review): a box the office emptied stays empty
   * when the address is touched and ends up the same.
   */
  it('keep an emptied confirmation when the address is touched and stays the same', async () => {
    server.put('customers', {
      ...customer('c-5', 'Familie Kranz', 'private', 'Hamburg'),
      email: 'kranz@example.com',
      reminderGround: 'existing_customer',
      reminderGroundOn: '2024-03-12',
      objectionNoticeAddress: 'kranz@example.com',
    })
    const sent = recording()

    await mount('/kunden/c-5/bearbeiten')
    const user = userEvent.setup()
    const notice = () =>
      screen.getByLabelText(
        /Bei der Erhebung der Adresse auf das Widerspruchsrecht hingewiesen/,
      ) as HTMLInputElement

    await user.click(await screen.findByLabelText(/Widerspruchsrecht hingewiesen/))
    expect(notice().checked).toBe(false)

    await user.type(screen.getByLabelText('E-Mail'), 'x{Backspace}')
    expect(notice().checked).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(sent).toEqual([{ objectionNoticeAddress: null }])
    })
  })

  /**
   * The answer to a save got lost, and it may have come through (#1522): what
   * is set back goes out again, the confirmation as well as a field.
   */
  it('send a phone number and a confirmation set back after a lost answer', async () => {
    server.put('customers', {
      ...customer('c-6', 'Familie Lorenz', 'private', 'Hamburg'),
      email: 'lorenz@example.com',
      phone: '040 1',
      reminderGround: 'existing_customer',
      reminderGroundOn: '2024-03-12',
      objectionNoticeAddress: 'lorenz@example.com',
    })
    const sent = recording()
    const through = server.patch

    await mount('/kunden/c-6/bearbeiten')
    const user = userEvent.setup()
    const phone = await screen.findByLabelText('Telefon')
    const box = () => screen.getByLabelText(/Widerspruchsrecht hingewiesen/)
    const save = () => user.click(screen.getByRole('button', { name: 'Speichern' }))

    await user.type(phone, '2')
    await user.click(box())
    server.patch = () => Promise.reject(new TypeError('Failed to fetch'))
    await save()
    expect(await screen.findByRole('alert')).toBeTruthy()

    server.patch = through
    await user.type(phone, '{Backspace}')
    await user.click(box())
    await save()
    await waitFor(() => {
      expect(sent).toEqual([{ phone: '040 1', objectionNoticeAddress: 'lorenz@example.com' }])
    })
  })

  /**
   * The route takes the confirmation away with the address it was for (#1026).
   * Set back after a lost answer, the address alone would leave the customer
   * without one while the form still shows it.
   */
  it.each([
    ['as it is, empty', 0, false, null],
    ['as somebody ticked it again', 0, true, 'lorenz@example.com'],
    ['as it is, empty, also where the box was used for the address before', 2, false, null],
  ])(
    'send the confirmation %s, with an address set back after a lost answer',
    async (_, uses, again, notice) => {
      server.put('customers', {
        ...customer('c-6', 'Familie Lorenz', 'private', 'Hamburg'),
        email: 'lorenz@example.com',
        reminderGround: 'existing_customer',
        reminderGroundOn: '2024-03-12',
        objectionNoticeAddress: 'lorenz@example.com',
      })
      const sent = recording()
      const through = server.patch

      await mount('/kunden/c-6/bearbeiten')
      const user = userEvent.setup()
      const email = await screen.findByLabelText('E-Mail')
      const box = () => screen.getByLabelText<HTMLInputElement>(/Widerspruchsrecht hingewiesen/)
      const save = () => user.click(screen.getByRole('button', { name: 'Speichern' }))

      for (let use = 0; use < uses; use += 1) {
        await user.click(box())
      }

      expect(box().checked).toBe(true)
      await user.type(email, 'x')
      server.patch = () => Promise.reject(new TypeError('Failed to fetch'))
      await save()
      expect((await screen.findByRole('alert')).textContent).toContain(
        'Soll sie gelten, setze den Haken neu.',
      )

      server.patch = through
      await user.type(email, '{Backspace}')
      expect(box().checked).toBe(false)

      if (again) {
        await user.click(box())
      }

      await save()
      await waitFor(() => {
        expect(sent).toEqual([{ email: 'lorenz@example.com', objectionNoticeAddress: notice }])
      })
    },
  )

  it.each([
    ['alone', false],
    // Refused, another address took nothing away either.
    ['and another one the server refused', true],
  ])(
    'keep the confirmation where the answer to the same address written another way got lost, %s (#1522)',
    async (_, another) => {
      server.put('customers', {
        ...customer('c-6', 'Familie Lorenz', 'private', 'Hamburg'),
        email: 'lorenz@example.com',
        reminderGround: 'existing_customer',
        reminderGroundOn: '2024-03-12',
        objectionNoticeAddress: 'lorenz@example.com',
      })
      const sent = recording()
      const through = server.patch

      await mount('/kunden/c-6/bearbeiten')
      const user = userEvent.setup()
      const email = await screen.findByLabelText('E-Mail')
      const box = () => screen.getByLabelText<HTMLInputElement>(/Widerspruchsrecht hingewiesen/)
      const save = () => user.click(screen.getByRole('button', { name: 'Speichern' }))

      await user.clear(email)
      await user.type(email, 'Lorenz@example.com')
      server.patch = () => Promise.reject(new TypeError('Failed to fetch'))
      await save()
      expect(await screen.findByRole('alert')).toBeTruthy()

      if (another) {
        server.patch = () => Promise.reject(new RequestRefused(422, 'So nicht.'))
        await user.type(email, 'x')
        await save()
        expect(await screen.findByText('So nicht.')).toBeTruthy()
        await user.type(email, '{Backspace}')
      }

      server.patch = through
      expect(box().checked).toBe(true)
      await save()
      await waitFor(() => {
        expect(sent).toEqual([{ email: 'Lorenz@example.com' }])
      })
    },
  )

  it('send a ground with its day, today until somebody says otherwise', async () => {
    await mount('/kunden/neu')
    const user = userEvent.setup()

    await user.type(await screen.findByLabelText('Name'), 'Schreinerei Becker')
    expect(screen.queryByLabelText('Seit')).toBeNull()
    await user.selectOptions(screen.getByLabelText('Grundlage'), 'Einwilligung')
    expect(screen.getByText(/ausdrücklich eingewilligt/)).toBeDefined()
    expect((screen.getByLabelText('Seit') as HTMLInputElement).value).toBe(
      berlinClock(new Date()).day,
    )
    await user.clear(screen.getByLabelText('Seit'))
    await user.type(screen.getByLabelText('Seit'), '2025-05-02')
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    await waitFor(() => {
      expect(server.all('customers')).toHaveLength(1)
    })
    expect(server.all('customers')[0]).toMatchObject({
      reminderGround: 'consent',
      reminderGroundOn: '2025-05-02',
    })
  })

  it('send no day once the ground is none again', async () => {
    await mount('/kunden/neu')
    const user = userEvent.setup()

    await user.type(await screen.findByLabelText('Name'), 'Familie Gruber')
    await user.selectOptions(screen.getByLabelText('Grundlage'), 'Abbestellt')
    await user.selectOptions(screen.getByLabelText('Grundlage'), 'Nur zu einem Wartungsvertrag')
    expect(screen.queryByLabelText('Seit')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    await waitFor(() => {
      expect(server.all('customers')).toHaveLength(1)
    })
    // A new record leaves out what is empty; either way, no ground and no day.
    const sent = server.all('customers')[0] ?? {}

    expect(sent['reminderGround'] ?? null).toBeNull()
    expect(sent['reminderGroundOn'] ?? null).toBeNull()
  })
})

describe('the source of a customer (#312)', () => {
  it('stands among the facts, with the lead it came from', async () => {
    server.put('customers', {
      ...customer('c-1', 'Klaus Lehmann', 'private', 'Hamburg'),
      source: 'referral',
    })
    await mount('/kunden/c-1')

    const facts = await screen.findByRole('region', { name: 'Stammdaten' })
    const lead = await within(facts).findByRole('link', { name: 'Lead vom 28.10.2026' })

    expect(lead.getAttribute('href')).toBe('/leads/l-1')
    expect(within(facts).getByText(/Empfehlung, aus dem/)).toBeDefined()
  })

  it('is left out of the facts where nobody said', async () => {
    server.put('customers', customer('c-1', 'Klaus Lehmann', 'private', 'Hamburg'))
    await mount('/kunden/c-1')

    const facts = await screen.findByRole('region', { name: 'Stammdaten' })

    expect(within(facts).queryByText('Quelle')).toBeNull()
  })

  it('is chosen in the form and sent with the customer', async () => {
    await mount('/kunden/neu')
    const user = userEvent.setup()

    await user.type(await screen.findByLabelText('Name'), 'Café Rosengarten')
    await user.selectOptions(screen.getByLabelText('Quelle'), 'Website')
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    await waitFor(() => {
      expect(server.all('customers')).toHaveLength(1)
    })
    expect(server.all('customers')[0]).toMatchObject({ source: 'website' })
  })
})

describe('a new customer', () => {
  it('is in Germany unless the office picks another country', async () => {
    const router = await mount('/kunden/neu')
    const user = userEvent.setup()

    expect(await screen.findByRole('heading', { level: 1, name: 'Neuer Kunde' })).toBeDefined()
    expect((screen.getByLabelText('Land') as HTMLSelectElement).value).toBe('DE')

    await user.type(screen.getByLabelText('Name'), 'Familie Gruber')
    await user.selectOptions(screen.getByLabelText('Land'), 'Österreich')
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    await waitFor(() => {
      expect(server.all('customers')).toHaveLength(1)
    })
    expect(server.all('customers')[0]).toMatchObject({ name: 'Familie Gruber', country: 'AT' })
    await waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/kunden\/[0-9a-f-]+$/)
    })
  })
})

describe('the payment terms of a customer (#329)', () => {
  it('are sent with the customer, the rate read with a comma', async () => {
    await mount('/kunden/neu')
    const user = userEvent.setup()

    await user.type(await screen.findByLabelText('Name'), 'Autohaus Brenner OHG')
    await user.type(screen.getByLabelText('Zahlungsziel in Tagen'), '30')
    await user.type(screen.getByLabelText('Skonto in %'), '2,5')
    await user.type(screen.getByLabelText('Skontofrist in Tagen'), '10')
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    await waitFor(() => {
      expect(server.all('customers')).toHaveLength(1)
    })
    expect(server.all('customers')[0]).toMatchObject({
      paymentTermDays: 30,
      cashDiscountHundredths: 250,
      cashDiscountDays: 10,
    })
  })

  it('are none where the fields stay empty', async () => {
    await mount('/kunden/neu')
    const user = userEvent.setup()

    await user.type(await screen.findByLabelText('Name'), 'Familie Gruber')
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    await waitFor(() => {
      expect(server.all('customers')).toHaveLength(1)
    })
    const created = server.all('customers')[0] ?? {}

    // Sent as empty, or not at all: no terms of its own either way.
    for (const field of ['paymentTermDays', 'cashDiscountHundredths', 'cashDiscountDays']) {
      expect(created[field] ?? null).toBeNull()
    }
  })

  it('refuse half a discount and a rate that is none, before anything goes out', async () => {
    await mount('/kunden/neu')
    const user = userEvent.setup()

    await user.type(await screen.findByLabelText('Name'), 'Autohaus Brenner OHG')
    await user.type(screen.getByLabelText('Skonto in %'), '2')
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    expect(
      await screen.findByText('Zum Skonto gehören der Satz in Prozent und die Frist in Tagen.'),
    ).toBeDefined()

    await user.clear(screen.getByLabelText('Skonto in %'))
    await user.type(screen.getByLabelText('Skonto in %'), 'zwei')
    await user.type(screen.getByLabelText('Skontofrist in Tagen'), '10')
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    expect(await screen.findByText(/höchstens zwei Stellen nach dem Komma/)).toBeDefined()
    // The rate is what to mend, not the days beside it.
    expect(screen.getByLabelText('Skonto in %').className).toContain('border-conflict')
    expect(screen.getByLabelText('Skontofrist in Tagen').className).not.toContain('border-conflict')

    // Zero and zero is for a document; a customer without one leaves both empty.
    await user.clear(screen.getByLabelText('Skonto in %'))
    await user.type(screen.getByLabelText('Skonto in %'), '0')
    await user.clear(screen.getByLabelText('Skontofrist in Tagen'))
    await user.type(screen.getByLabelText('Skontofrist in Tagen'), '0')
    await user.click(screen.getByRole('button', { name: 'Kunde anlegen' }))

    expect(await screen.findByText('Ein Kunde ohne Skonto hat beide Felder leer.')).toBeDefined()
    expect(server.all('customers')).toHaveLength(0)
  })
})
