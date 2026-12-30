import type { RoleKey } from '@opengewerk/domain'
import { SyncProvider } from '@opengewerk/platform-web/sync'
import type { SyncClient } from '@opengewerk/platform-web/sync'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import type { DunningLevel, Proposals } from '../../session/dunning.js'
import type { OpenInvoice } from '../../session/open-items.js'
import { CustomerDunningCard, DunningScreen } from './dunning.js'
import { DunningLevelsScreen } from './dunning-levels.js'
import { ReminderCard } from './dunning-notice.js'

/**
 * The Mahnwesen of the office (#328): the proposals with what may be done with
 * them, the hold of an invoice, the choice in a customer's file and the levels
 * in the settings, each only for the right that allows it.
 */

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
}

let queries: QueryClient
let calls: Call[]
let answers: Map<string, { status: number; body: unknown }>
let synchronised: number

function serverSays(method: string, path: string, body: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body })
}

function inQueries(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  queries = client
  const sync = {
    synchronise: () => {
      synchronised += 1

      return Promise.resolve()
    },
  } as unknown as SyncClient

  return (
    <QueryClientProvider client={client}>
      <SyncProvider client={sync}>
        <InRouter>{node}</InRouter>
      </SyncProvider>
    </QueryClientProvider>
  )
}

/** Signed in with the rights of these roles, less the ones named. */
function signedInAs(roles: RoleKey[], without: readonly string[] = []) {
  const choice = aTenantChoice(roles)

  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'buero@nord.example.de', name: 'Berta Büro' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [
    { ...choice, rights: choice.rights.filter((right) => !without.includes(right)) },
  ])
}

function anInvoice(over: Partial<OpenInvoice>): OpenInvoice {
  return {
    documentId: 'inv-1',
    number: 'RE-2026-0005',
    kind: 'final_invoice',
    customerId: 'c-1',
    customerName: 'Bäckerei Hoffmann e.K.',
    documentDate: '2026-11-06',
    dueOn: '2026-11-20',
    billedCents: 114_200,
    receivedCents: 0,
    openCents: 114_200,
    state: 'open',
    overdueDays: 20,
    cashDiscount: null,
    ...over,
  }
}

const reminder: DunningLevel = {
  position: 1,
  name: 'Zahlungserinnerung',
  afterDays: 5,
  termDays: 7,
  feeConsumerCents: 0,
}

const proposals: Proposals = {
  proposed: [
    {
      invoice: anInvoice({}),
      level: reminder,
      reachedLevel: 0,
      reachedName: null,
      lastRemindedOn: null,
      claimCents: 0,
      draftId: null,
      lastUnsent: false,
    },
  ],
  held: [
    {
      invoice: anInvoice({
        documentId: 'inv-3',
        number: 'RE-2026-0007',
        customerId: 'c-3',
        customerName: 'Autohaus Brenner OHG',
        openCents: 95_200,
      }),
      reason: 'Reklamation an der Wallbox',
    },
  ],
}

beforeEach(() => {
  calls = []
  answers = new Map()
  synchronised = 0

  serverSays('GET', '/dunning/proposals', proposals)
  serverSays('POST', '/dunning/notices', { id: 'notice-1' }, 201)
  serverSays('GET', '/dunning/customers/c-1', { mode: 'proposed' })
  serverSays('GET', '/dunning/levels', [
    reminder,
    { ...reminder, position: 2, name: '1. Mahnung', afterDays: 14, feeConsumerCents: 250 },
  ])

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
  vi.unstubAllGlobals()
})

describe('the proposals of the Mahnwesen', () => {
  it('writes the reminder of a proposed invoice and fetches it before opening it', async () => {
    signedInAs(['office'])
    render(inQueries(<DunningScreen />))

    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: 'Mahnung zur Rechnung RE-2026-0005 anlegen' }),
    )

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')).toEqual({
        path: '/dunning/notices',
        method: 'POST',
        body: { invoiceIds: ['inv-1'] },
      })
    })
    await waitFor(() => {
      expect(synchronised).toBe(1)
    })
  })

  it('opens the draft the office is at work on instead of writing a second one', async () => {
    signedInAs(['office'])
    serverSays('GET', '/dunning/proposals', {
      ...proposals,
      proposed: proposals.proposed.map((each) => ({ ...each, draftId: 'notice-0' })),
    })
    render(inQueries(<DunningScreen />))

    expect(
      await screen.findByRole('button', {
        name: 'Entwurf der Mahnung zur Rechnung RE-2026-0005 öffnen',
      }),
    ).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: 'Mahnung zur Rechnung RE-2026-0005 anlegen' }),
    ).toBeNull()
  })

  it('offers the draft and the levels to nobody who may not see them (#326)', async () => {
    serverSays('GET', '/dunning/proposals', {
      ...proposals,
      proposed: proposals.proposed.map((each) => ({ ...each, draftId: 'notice-0' })),
    })
    const draft = { name: 'Entwurf der Mahnung zur Rechnung RE-2026-0005 öffnen' }

    signedInAs(['tax_adviser'])

    const { unmount } = render(inQueries(<DunningScreen />))

    expect(await screen.findAllByText('noch nicht gemahnt, Entwurf liegt vor')).not.toHaveLength(0)
    expect(screen.queryByRole('button', draft)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Mahnstufen' })).toBeNull()
    unmount()
    signedInAs(['bookkeeping'])
    render(inQueries(<DunningScreen />))
    expect(await screen.findByRole('button', draft)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Mahnstufen' })).toBeTruthy()
  })

  it('names a reminder written by itself that never went out', async () => {
    signedInAs(['office'])
    serverSays('GET', '/dunning/proposals', {
      ...proposals,
      proposed: proposals.proposed.map((each) => ({
        ...each,
        reachedLevel: 1,
        reachedName: 'Zahlungserinnerung',
        lastRemindedOn: null,
        lastUnsent: true,
      })),
    })
    render(inQueries(<DunningScreen />))

    expect(await screen.findAllByText('Zahlungserinnerung, nicht verschickt')).not.toHaveLength(0)
    expect(screen.queryByText('noch nicht gemahnt')).toBeNull()
  })

  it('offers no hold and no release without the right to change payments', async () => {
    signedInAs(['office'], ['payment.write'])
    render(inQueries(<DunningScreen />))

    expect(
      await screen.findByRole('button', { name: 'Mahnung zur Rechnung RE-2026-0005 anlegen' }),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Rechnung RE-2026-0005 sperren' })).toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Mahnsperre der Rechnung RE-2026-0007 aufheben' }),
    ).toBeNull()
  })

  it('offers no reminder without the right to write documents', async () => {
    signedInAs(['office'], ['document.write'])
    render(inQueries(<DunningScreen />))

    expect(
      await screen.findByRole('button', { name: 'Rechnung RE-2026-0005 sperren' }),
    ).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: 'Mahnung zur Rechnung RE-2026-0005 anlegen' }),
    ).toBeNull()
  })

  it('asks nothing of the server without the right to read payments', async () => {
    signedInAs(['technician'])
    render(inQueries(<DunningScreen />))

    expect(await screen.findByRole('heading', { name: 'Mahnwesen' })).toBeTruthy()
    await waitFor(() => {
      expect(calls.some((call) => call.path === '/auth/tenants')).toBe(true)
    })
    expect(calls.some((call) => call.path.startsWith('/dunning/'))).toBe(false)
    expect(screen.queryByText('RE-2026-0005')).toBeNull()
  })

  it('holds an invoice only with a reason', async () => {
    signedInAs(['office'])
    render(inQueries(<DunningScreen />))

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Rechnung RE-2026-0005 sperren' }))
    await user.click(screen.getByRole('button', { name: 'Sperren' }))

    expect(screen.getByText('Eine Mahnsperre braucht einen Grund.')).toBeTruthy()
    expect(calls.some((call) => call.method === 'PUT')).toBe(false)

    await user.type(screen.getByLabelText('Grund'), 'Reklamation am Zähler')
    await user.click(screen.getByRole('button', { name: 'Sperren' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')).toEqual({
        path: '/dunning/holds/inv-1',
        method: 'PUT',
        body: { reason: 'Reklamation am Zähler' },
      })
    })
  })

  it('lets a held invoice go', async () => {
    signedInAs(['office'])
    render(inQueries(<DunningScreen />))

    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: 'Mahnsperre der Rechnung RE-2026-0007 aufheben' }),
    )

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'DELETE')?.path).toBe('/dunning/holds/inv-3')
    })
  })
})

describe('the Mahnwesen in the file of a customer', () => {
  it('saves that his invoices are not dunned', async () => {
    signedInAs(['office'])
    render(inQueries(<CustomerDunningCard customerId="c-1" />))

    const user = userEvent.setup()
    await user.selectOptions(await screen.findByLabelText('Mahnen'), 'none')

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')).toEqual({
        path: '/dunning/customers/c-1',
        method: 'PUT',
        body: { mode: 'none' },
      })
    })
  })

  it('offers the choice before it no more where the connection goes before the new one is read (#1365)', async () => {
    signedInAs(['office'])
    render(inQueries(<CustomerDunningCard customerId="c-1" />))

    const choice = () => screen.getByLabelText<HTMLSelectElement>('Mahnen')

    await screen.findByLabelText('Mahnen')

    try {
      onlineManager.setOnline(false)
      await userEvent.selectOptions(choice(), 'none')
      await waitFor(() => {
        expect(calls.some((call) => call.method === 'PUT')).toBe(true)
      })
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
      expect(choice().disabled).toBe(true)
      serverSays('GET', '/dunning/customers/c-1', { mode: 'none' })
    } finally {
      onlineManager.setOnline(true)
    }

    await waitFor(() => {
      expect(choice().disabled).toBe(false)
    })
    expect(choice().value).toBe('none')
  })

  it('saves that his reminders are written and sent by themselves', async () => {
    signedInAs(['office'])
    render(inQueries(<CustomerDunningCard customerId="c-1" />))

    const user = userEvent.setup()
    await user.selectOptions(await screen.findByLabelText('Mahnen'), 'automatic')

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ mode: 'automatic' })
    })
  })

  it('offers dunning by itself only to whoever may issue', async () => {
    signedInAs(['office'], ['document.issue'])
    render(inQueries(<CustomerDunningCard customerId="c-1" />))

    const choice = (await screen.findByLabelText('Mahnen')) as HTMLSelectElement

    expect([...choice.options].map((option) => option.value)).toEqual(['proposed', 'none'])
  })

  it('is only shown without the right to change payments', async () => {
    signedInAs(['office'], ['payment.write'])
    render(inQueries(<CustomerDunningCard customerId="c-1" />))

    expect(((await screen.findByLabelText('Mahnen')) as HTMLSelectElement).disabled).toBe(true)
  })

  it('says so when the choice cannot be read, instead of leaving the card out (#1262)', async () => {
    signedInAs(['office'])
    serverSays('GET', '/dunning/customers/c-1', { message: 'Gerade nicht erreichbar.' }, 500)
    render(inQueries(<CustomerDunningCard customerId="c-1" />))

    expect((await screen.findByRole('alert')).textContent).toBe('Gerade nicht erreichbar.')
    expect(screen.getByText('Mahnwesen')).toBeTruthy()
  })

  it('stays where it could not be read anew, held until it is (#1365)', async () => {
    signedInAs(['office'])
    serverSays('PUT', '/dunning/customers/c-1', {})
    render(inQueries(<CustomerDunningCard customerId="c-1" />))

    const user = userEvent.setup()
    const choice = () => screen.getByLabelText<HTMLSelectElement>('Mahnen')

    await screen.findByLabelText('Mahnen')
    serverSays('GET', '/dunning/customers/c-1', { message: 'Gerade nicht.' }, 503)
    await user.selectOptions(choice(), 'none')
    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()
    expect(choice().disabled).toBe(true)
    serverSays('GET', '/dunning/customers/c-1', { mode: 'none' })
    await user.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect([choice().value, choice().disabled]).toEqual(['none', false])
    })

    // Also where nobody here has changed anything: it may be another one by now.
    serverSays('GET', '/dunning/customers/c-1', { message: 'Gerade nicht.' }, 503)
    await act(() => queries.invalidateQueries())
    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()
    expect([choice().value, choice().disabled]).toEqual(['none', true])
  })

  it('is not there without the right to read payments', async () => {
    signedInAs(['technician'])
    render(inQueries(<CustomerDunningCard customerId="c-1" />))

    await waitFor(() => {
      expect(calls.some((call) => call.path === '/auth/tenants')).toBe(true)
    })
    expect(calls.some((call) => call.path.startsWith('/dunning/'))).toBe(false)
    expect(screen.queryByLabelText('Mahnen')).toBeNull()
  })
})

describe('the levels of the Mahnwesen in the settings', () => {
  it('saves the levels as the owner typed them, fees in cents', async () => {
    signedInAs(['owner'])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const fee = (await screen.findAllByLabelText('Gebühr Verbraucher'))[1]

    if (!fee) {
      throw new Error('the second level is missing')
    }

    await user.clear(fee)
    await user.type(fee, '3,00')
    // The levels read anew after the save are the new ones.
    serverSays('GET', '/dunning/levels', [
      reminder,
      { ...reminder, position: 2, name: '1. Mahnung', afterDays: 14, feeConsumerCents: 300 },
    ])
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')).toEqual({
        path: '/dunning/levels',
        method: 'PUT',
        body: {
          levels: [
            {
              name: 'Zahlungserinnerung',
              afterDays: 5,
              termDays: 7,
              feeConsumerCents: 0,
            },
            {
              name: '1. Mahnung',
              afterDays: 14,
              termDays: 7,
              feeConsumerCents: 300,
            },
          ],
        },
      })
    })
    // Drawn anew from them, the form still says it was saved.
    expect(await screen.findByText('Gespeichert.')).toBeTruthy()
    expect(
      ((await screen.findAllByLabelText('Gebühr Verbraucher'))[1] as HTMLInputElement).value,
    ).toBe('3,00')
  })

  it('keeps what is typed while somebody else changes the levels, and sends theirs along (#1460)', async () => {
    signedInAs(['owner'])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const [firstDays] = await screen.findAllByLabelText('Tage nach Fälligkeit')
    const second = { ...reminder, position: 2, name: '1. Mahnung', afterDays: 21 }

    if (!firstDays) {
      throw new Error('the first level is missing')
    }

    await user.clear(firstDays)
    await user.type(firstDays, '9')
    serverSays('GET', '/dunning/levels', [
      reminder,
      second,
      { ...reminder, position: 3, name: 'Letzte Mahnung', afterDays: 30 },
    ])
    await act(() => queries.invalidateQueries())
    expect(await screen.findByDisplayValue('Letzte Mahnung')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({
        levels: [
          { name: 'Zahlungserinnerung', afterDays: 9 },
          { name: '1. Mahnung', afterDays: 21 },
          { name: 'Letzte Mahnung', afterDays: 30 },
        ],
      })
    })
  })

  it('takes a level off and adds one, also while somebody else changes another (#1460)', async () => {
    signedInAs(['owner'])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Stufe 1 entfernen' }))
    serverSays('GET', '/dunning/levels', [
      reminder,
      { ...reminder, position: 2, name: '1. Mahnung', afterDays: 21 },
    ])
    await act(() => queries.invalidateQueries())
    expect(await screen.findByDisplayValue('21')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Stufe hinzufügen' }))
    await user.type(screen.getByLabelText('Stufe 2'), 'Neu')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({
        levels: [
          { name: '1. Mahnung', afterDays: 21 },
          { name: 'Neu', afterDays: 14, termDays: 7, feeConsumerCents: 0 },
        ],
      })
    })
  })

  it('leaves what is typed at its level where somebody else takes the one before it off (#1460)', async () => {
    const second = { ...reminder, position: 2, name: '1. Mahnung', afterDays: 14 }
    const third = { ...reminder, position: 3, name: '2. Mahnung', afterDays: 21 }

    signedInAs(['owner'])
    serverSays('GET', '/dunning/levels', [reminder, second, third])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const [days] = await screen.findAllByLabelText('Tage nach der vorigen')

    if (!days) {
      throw new Error('the second level is missing')
    }

    await user.clear(days)
    await user.type(days, '16')
    serverSays('GET', '/dunning/levels', [
      { ...second, position: 1 },
      { ...third, position: 2 },
    ])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(screen.queryByDisplayValue('Zahlungserinnerung')).toBeNull()
    })
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({
        levels: [
          { name: '1. Mahnung', afterDays: 16 },
          { name: '2. Mahnung', afterDays: 21 },
        ],
      })
    })
  })

  it('drops what is typed in a level that somebody else takes off (#1460)', async () => {
    signedInAs(['owner'])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const terms = await screen.findAllByLabelText('Neue Frist in Tagen')

    await user.type(terms[1] as HTMLElement, '0')
    serverSays('GET', '/dunning/levels', [reminder])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(screen.getAllByLabelText('Neue Frist in Tagen')).toHaveLength(1)
    })
    expect(screen.getByRole('status').textContent).toContain('Diese Änderung ist weg.')
  })

  it('does not guess which of two levels just the same somebody else took off (#1460)', async () => {
    const twin = { ...reminder, name: '1. Mahnung', afterDays: 14 }

    signedInAs(['owner'])
    serverSays('GET', '/dunning/levels', [
      reminder,
      { ...twin, position: 2 },
      { ...twin, position: 3 },
    ])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const terms = await screen.findAllByLabelText('Neue Frist in Tagen')

    await user.type(terms[1] as HTMLElement, '0')
    serverSays('GET', '/dunning/levels', [reminder, { ...twin, position: 2 }])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(screen.getAllByLabelText('Neue Frist in Tagen')).toHaveLength(2)
    })
    expect(
      screen.getAllByLabelText<HTMLInputElement>('Neue Frist in Tagen').map(({ value }) => value),
    ).toEqual(['7', '7'])
    expect(screen.getByRole('status').textContent).toContain('Diese Änderung ist weg.')
  })

  it('keeps what is typed at the one left of two just the same after an answer got lost (#1460)', async () => {
    const twin = { ...reminder, name: '1. Mahnung', afterDays: 14 }

    signedInAs(['owner'])
    serverSays('GET', '/dunning/levels', [
      { ...twin, position: 1 },
      { ...twin, position: 2 },
    ])
    serverSays('PUT', '/dunning/levels', null, 502)
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Stufe 2 entfernen' }))
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('alert')

    const term = () => screen.getByLabelText<HTMLInputElement>('Neue Frist in Tagen')

    await user.clear(term())
    await user.type(term(), '20')
    serverSays('GET', '/dunning/levels', [{ ...twin, position: 1 }])
    await act(() => queries.invalidateQueries())
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(2)
    })
    expect(calls.filter((call) => call.method === 'PUT')[1]?.body).toMatchObject({
      levels: [{ name: '1. Mahnung', termDays: 20 }],
    })
    expect(screen.queryByText(/Diese Änderung ist weg/)).toBeNull()
  })

  it('puts nothing typed for a level at another of the same name (#1460)', async () => {
    const twin = { ...reminder, name: 'Mahnung', position: 1, afterDays: 5 }

    signedInAs(['owner'])
    serverSays('GET', '/dunning/levels', [twin, { ...twin, position: 2, afterDays: 14 }])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const days = await screen.findByLabelText('Tage nach Fälligkeit')

    await user.clear(days)
    await user.type(days, '9')
    serverSays('GET', '/dunning/levels', [{ ...twin, afterDays: 14 }])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(screen.getAllByLabelText('Neue Frist in Tagen')).toHaveLength(1)
    })
    expect(screen.getByLabelText<HTMLInputElement>('Tage nach Fälligkeit').value).toBe('14')
  })

  it.each([
    ['stored', true],
    ['not stored', false],
  ])(
    'sends a new and a renamed level once after an answer got lost: %s (#1460)',
    async (_, stored) => {
      signedInAs(['owner'])
      serverSays('GET', '/dunning/levels', [reminder])
      serverSays('PUT', '/dunning/levels', null, 502)
      render(inQueries(<DunningLevelsScreen />))

      const user = userEvent.setup()
      const name = await screen.findByLabelText('Stufe')

      // The new one takes the name the first one had.
      await user.clear(name)
      await user.type(name, 'Erinnerung')
      await user.click(screen.getByRole('button', { name: 'Stufe hinzufügen' }))
      await user.type(screen.getByLabelText('Stufe 2'), reminder.name)
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await screen.findByRole('alert')

      const wanted = [
        { ...reminder, name: 'Erinnerung' },
        { ...reminder, position: 2, afterDays: 14 },
      ]

      serverSays('GET', '/dunning/levels', stored ? wanted : [{ ...reminder, termDays: 8 }])
      await act(() => queries.invalidateQueries())
      expect(screen.getAllByLabelText('Neue Frist in Tagen')).toHaveLength(2)

      calls.length = 0
      serverSays('PUT', '/dunning/levels', wanted)
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await waitFor(() => {
        const sent = calls.find((call) => call.method === 'PUT')?.body as
          { readonly levels: readonly DunningLevel[] } | undefined

        expect(sent?.levels.map((level) => level.name)).toEqual(['Erinnerung', reminder.name])
        // The term somebody else set is that of the level renamed here, not of the new one.
        expect(sent?.levels.map((level) => level.termDays)).toEqual([
          stored ? reminder.termDays : 8,
          7,
        ])
      })
    },
  )

  it.each([
    ['term', 'Neue Frist in Tagen', '20', { name: 'Mahnung', termDays: 20 }],
    ['name', 'Stufe 2', 'Zweite Mahnung', { name: 'Zweite Mahnung', termDays: 7 }],
  ])(
    'sends a new level once where the first of two answers that got lost was to a save that came through: another %s (#1460)',
    async (_, label, value, wanted) => {
      signedInAs(['owner'])
      serverSays('GET', '/dunning/levels', [reminder])
      serverSays('PUT', '/dunning/levels', null, 502)
      render(inQueries(<DunningLevelsScreen />))

      const user = userEvent.setup()
      const save = () => user.click(screen.getByRole('button', { name: 'Speichern' }))
      const sent = () => calls.filter((call) => call.method === 'PUT')

      await screen.findByLabelText('Stufe')
      await user.click(screen.getByRole('button', { name: 'Stufe hinzufügen' }))
      await user.type(screen.getByLabelText('Stufe 2'), 'Mahnung')
      await save()
      await screen.findByRole('alert')

      const field = screen.getAllByLabelText(label).at(-1) as HTMLElement

      await user.clear(field)
      await user.type(field, value)
      await save()
      await waitFor(() => {
        expect(sent()).toHaveLength(2)
      })
      await screen.findByRole('alert')

      serverSays('GET', '/dunning/levels', [
        reminder,
        { ...reminder, name: 'Mahnung', position: 2, afterDays: 14, termDays: 7 },
      ])
      await act(() => queries.invalidateQueries())
      await save()
      await waitFor(() => {
        expect(sent()).toHaveLength(3)
      })
      expect((sent().at(-1)?.body as { readonly levels: unknown }).levels).toMatchObject([
        { name: reminder.name },
        wanted,
      ])
    },
  )

  it.each([
    ['typed', ['20', null], [null, '25'], [20, 7], [20, 25]],
    ['set back', ['20', '25'], [null, '7'], [20, 25], [20, 7]],
  ] as const)(
    'keeps what was %s for the second of two saves without an answer, where only the first came through (#1460)',
    async (_, first, second, stored, wanted) => {
      const levels = [reminder, { ...reminder, name: 'Mahnung', position: 2, afterDays: 14 }].map(
        (level) => ({ ...level, termDays: 7 }),
      )

      signedInAs(['owner'])
      serverSays('GET', '/dunning/levels', levels)
      serverSays('PUT', '/dunning/levels', null, 502)
      render(inQueries(<DunningLevelsScreen />))

      const user = userEvent.setup()
      const sent = () => calls.filter((call) => call.method === 'PUT')
      const save = async (times: number) => {
        await user.click(screen.getByRole('button', { name: 'Speichern' }))
        await waitFor(() => {
          expect(sent()).toHaveLength(times)
        })
      }
      const type = async (terms: readonly (string | null)[]) => {
        for (const [index, term] of terms.entries()) {
          if (term !== null) {
            const field = screen.getAllByLabelText('Neue Frist in Tagen')[index] as HTMLElement

            await user.clear(field)
            await user.type(field, term)
          }
        }
      }

      await screen.findByLabelText('Stufe')
      await type(first)
      await save(1)
      await screen.findByRole('alert')
      await type(second)
      await save(2)
      await screen.findByRole('alert')

      serverSays(
        'GET',
        '/dunning/levels',
        levels.map((level, index) => ({ ...level, termDays: stored[index] })),
      )
      await act(() => queries.invalidateQueries())
      await save(3)
      expect((sent().at(-1)?.body as { readonly levels: unknown }).levels).toMatchObject(
        wanted.map((termDays) => ({ termDays })),
      )
    },
  )

  it('keeps the second of two new levels alike where only the save with the first came through (#1460)', async () => {
    signedInAs(['owner'])
    serverSays('GET', '/dunning/levels', [reminder])
    serverSays('PUT', '/dunning/levels', null, 502)
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const sent = () =>
      calls
        .filter((call) => call.method === 'PUT')
        .map((call) => (call.body as { readonly levels: readonly unknown[] }).levels)
    const save = async (times: number) => {
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await waitFor(() => {
        expect(sent()).toHaveLength(times)
      })
    }

    await screen.findByLabelText('Stufe')

    for (const count of [2, 3]) {
      await user.click(screen.getByRole('button', { name: 'Stufe hinzufügen' }))
      await user.type(screen.getByLabelText(`Stufe ${String(count)}`), 'Mahnung')
      await save(count - 1)
      await screen.findByRole('alert')
    }

    serverSays('GET', '/dunning/levels', sent()[0])
    await act(() => queries.invalidateQueries())
    await save(3)
    expect(sent()[2]).toMatchObject([
      { name: reminder.name },
      { name: 'Mahnung' },
      { name: 'Mahnung' },
    ])
  })

  it('knows a second level just like the first again after an answer got lost (#1460)', async () => {
    signedInAs(['owner'])
    serverSays('GET', '/dunning/levels', [{ ...reminder, afterDays: 14 }])
    serverSays('PUT', '/dunning/levels', null, 502)
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const sent = () =>
      calls
        .filter((call) => call.method === 'PUT')
        .map((call) => (call.body as { readonly levels: readonly unknown[] }).levels)

    // A new one starts with 14 days, and has the rest of it as well.
    await screen.findByLabelText('Stufe')
    await user.click(screen.getByRole('button', { name: 'Stufe hinzufügen' }))
    await user.type(screen.getByLabelText('Stufe 2'), reminder.name)
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('alert')
    expect(sent()[0]).toHaveLength(2)
    expect(sent()[0]?.[1]).toEqual(sent()[0]?.[0])

    serverSays('GET', '/dunning/levels', sent()[0])
    await act(() => queries.invalidateQueries())
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(sent()).toHaveLength(2)
    })
    expect(sent()[1]).toEqual(sent()[0])
  })

  it('takes a level somebody else gave the same name for no sign that the own save came through (#1460)', async () => {
    const other = { ...reminder, name: 'Mahnung', position: 2, afterDays: 14 }

    signedInAs(['owner'])
    serverSays('GET', '/dunning/levels', [reminder, other])
    serverSays('PUT', '/dunning/levels', null, 502)
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const name = await screen.findByLabelText('Stufe')

    await user.clear(name)
    await user.type(name, 'Hinweis')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('alert')

    // Nothing was stored, and somebody else has called the second one so.
    serverSays('GET', '/dunning/levels', [reminder, { ...other, name: 'Hinweis' }])
    await act(() => queries.invalidateQueries())

    // Both stand there, each with its own days.
    await waitFor(() => {
      expect(
        ['Tage nach Fälligkeit', 'Tage nach der vorigen'].map(
          (label) => screen.getByLabelText<HTMLInputElement>(label).value,
        ),
      ).toEqual([String(reminder.afterDays), '14'])
    })
    expect(screen.getAllByDisplayValue('Hinweis')).toHaveLength(2)
  })

  it('keeps what is typed for a level where somebody else adds another of its name (#1460)', async () => {
    signedInAs(['owner'])
    serverSays('GET', '/dunning/levels', [reminder])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const term = await screen.findByLabelText<HTMLInputElement>('Neue Frist in Tagen')

    await user.clear(term)
    await user.type(term, '20')
    serverSays('GET', '/dunning/levels', [reminder, { ...reminder, position: 2, afterDays: 14 }])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(
        screen
          .getAllByLabelText<HTMLInputElement>('Neue Frist in Tagen')
          .map((field) => field.value),
      ).toEqual(['20', String(reminder.termDays)])
    })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each([
    ['renamed', 9, 7],
    ['added', reminder.termDays, 9],
  ])(
    'follows what somebody else has set in a level %s here, though the answer to that got lost (#1460)',
    async (_, first, second) => {
      signedInAs(['owner'])
      serverSays('GET', '/dunning/levels', [reminder])
      serverSays('PUT', '/dunning/levels', null, 502)
      render(inQueries(<DunningLevelsScreen />))

      const user = userEvent.setup()
      const name = await screen.findByLabelText('Stufe')

      await user.clear(name)
      await user.type(name, 'Erinnerung')
      await user.click(screen.getByRole('button', { name: 'Stufe hinzufügen' }))
      await user.type(screen.getByLabelText('Stufe 2'), 'Mahnung')
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await screen.findByRole('alert')

      // Stored, and the term of one of them is another by the time it is read.
      serverSays('GET', '/dunning/levels', [
        { ...reminder, name: 'Erinnerung', termDays: first },
        { ...reminder, name: 'Mahnung', position: 2, afterDays: 14, termDays: second },
      ])
      await act(() => queries.invalidateQueries())
      await waitFor(() => {
        expect(
          screen
            .getAllByLabelText<HTMLInputElement>('Neue Frist in Tagen')
            .map((field) => field.value),
        ).toEqual([String(first), String(second)])
      })
      expect(screen.queryByRole('status')).toBeNull()
    },
  )

  it('does not guess which of two levels of one name is left where that one was changed as well (#1460)', async () => {
    const twin = { ...reminder, name: 'Mahnung', afterDays: 5 }

    signedInAs(['owner'])
    serverSays('GET', '/dunning/levels', [twin, { ...twin, position: 2, afterDays: 14 }])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const days = await screen.findByLabelText('Tage nach Fälligkeit')

    await user.clear(days)
    await user.type(days, '9')
    serverSays('GET', '/dunning/levels', [{ ...twin, afterDays: 15 }])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Tage nach Fälligkeit').value).toBe('15')
    })
    expect(screen.getByRole('status').textContent).toContain('Diese Änderung ist weg.')
  })

  it('keeps what is typed where a save without an answer did not come through, and follows the rest (#1460)', async () => {
    signedInAs(['owner'])
    serverSays('GET', '/dunning/levels', [reminder])
    serverSays('PUT', '/dunning/levels', null, 502)
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const term = await screen.findByLabelText<HTMLInputElement>('Neue Frist in Tagen')

    await user.clear(term)
    await user.type(term, '20')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('alert')
    serverSays('GET', '/dunning/levels', [{ ...reminder, afterDays: 33 }])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Tage nach Fälligkeit').value).toBe('33')
    })
    expect(screen.getByLabelText<HTMLInputElement>('Neue Frist in Tagen').value).toBe('20')
  })

  it('does not bring back a new level taken off again after an answer got lost (#1460)', async () => {
    signedInAs(['owner'])
    serverSays('GET', '/dunning/levels', [reminder])
    serverSays('PUT', '/dunning/levels', null, 502)
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()

    await screen.findByLabelText('Stufe')
    await user.click(screen.getByRole('button', { name: 'Stufe hinzufügen' }))
    await user.type(screen.getByLabelText('Stufe 2'), 'Mahnung')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Stufe 2 entfernen' }))

    // Stored all the same, and somebody else has set the term of the first one since.
    serverSays('GET', '/dunning/levels', [
      { ...reminder, termDays: 9 },
      { ...reminder, name: 'Mahnung', position: 2, afterDays: 14 },
    ])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(
        screen
          .getAllByLabelText<HTMLInputElement>('Neue Frist in Tagen')
          .map((field) => field.value),
      ).toEqual(['9'])
    })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('refuses a level without a name before anything is sent', async () => {
    signedInAs(['owner'])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    await user.clear(await screen.findByLabelText('Stufe 2'))
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Stufe 2 braucht einen Namen.')
    expect(calls.some((call) => call.method === 'PUT')).toBe(false)
  })

  it('refuses a fee above 1.000 € before anything is sent, as the server would (#1262)', async () => {
    signedInAs(['owner'])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    const fees = await screen.findAllByLabelText('Gebühr Verbraucher')
    const second = fees[1] as HTMLElement

    await user.clear(second)
    await user.type(second, '1000,01')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Stufe 2: Eine Gebühr ist ein Betrag in Euro und Cent, von null bis 1.000 €.',
    )
    expect(calls.some((call) => call.method === 'PUT')).toBe(false)

    // 1.000 € itself is allowed.
    await user.clear(second)
    await user.type(second, '1000,00')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(calls.some((call) => call.method === 'PUT')).toBe(true)
    })
  })

  it('is only shown to the office, which may not change it', async () => {
    signedInAs(['office'])
    render(inQueries(<DunningLevelsScreen />))

    expect(((await screen.findByLabelText('Stufe 2')) as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stufe hinzufügen' })).toBeNull()
  })
})

describe('a reminder in its document', () => {
  const cancellation = {
    levelPosition: 2,
    levelName: '1. Mahnung',
    payUntil: '2026-10-16',
    text: '',
    invoiceIds: ['i-1'],
    cancels: { number: 'MA-2026-0007', documentDate: '2026-10-09' },
    figures: {
      levelPosition: 2,
      levelName: '1. Mahnung',
      payUntil: '2026-10-16',
      invoices: [
        {
          number: 'RE-2026-0219',
          documentDate: '2026-09-05',
          dueOn: '2026-09-19',
          openCents: 114_200,
          defaultSince: '2026-09-25',
          defaultBy: 'MA-2026-0004',
          interestDays: 14,
          basisPoints: 1_052,
          interestCents: -461,
          flatSumCents: -4_000,
        },
      ],
      feeCents: 0,
      interestCents: -461,
      flatSumCents: -4_000,
      openCents: -4_461,
    },
  }

  it('shows the cancellation of a reminder with the reminder it takes back (#1261)', async () => {
    signedInAs(['office'])
    serverSays('GET', '/dunning/notices/d-9', cancellation)
    render(inQueries(<ReminderCard documentId="d-9" editable={false} issued cancelsId="d-7" />))

    const link = await screen.findByRole('link', { name: 'Mahnung MA-2026-0007' })

    expect(link.getAttribute('href')).toBe('/belege/d-7')
    expect(screen.getAllByText('Zurückgenommen').length).toBeGreaterThan(0)
    expect(screen.queryByText('Zu zahlen')).toBeNull()
    expect(screen.queryByText('Offen aus der Rechnung')).toBeNull()
  })

  it('says of the cancellation of a reminder too that it could not be read anew (#1365)', async () => {
    signedInAs(['office'])
    serverSays('GET', '/dunning/notices/d-9', cancellation)
    render(inQueries(<ReminderCard documentId="d-9" editable={false} issued cancelsId="d-7" />))
    await screen.findByRole('link', { name: 'Mahnung MA-2026-0007' })
    serverSays('GET', '/dunning/notices/d-9', { message: 'Gerade nicht.' }, 503)
    await act(() => queries.invalidateQueries())

    expect((await screen.findByText(/ließ sich nicht laden/)).textContent).not.toContain('Ändern')
    expect(screen.getByRole('link', { name: 'Mahnung MA-2026-0007' })).toBeTruthy()
  })

  it('says of a cancelled reminder that its claim is taken back (#1261)', async () => {
    signedInAs(['office'])
    serverSays('GET', '/dunning/notices/d-7', {
      ...cancellation,
      cancels: null,
      figures: {
        ...cancellation.figures,
        interestCents: 461,
        flatSumCents: 4_000,
        openCents: 118_661,
      },
    })
    render(inQueries(<ReminderCard documentId="d-7" editable={false} issued cancelled />))

    expect(
      await screen.findByText(
        /hat ihr Storno zurückgenommen: Es steht nicht mehr in den offenen Posten/,
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/Sie steht in den offenen Posten/)).toBeNull()
  })

  it('keeps the words typed where the reminder could not be read anew, held until it is (#1365)', async () => {
    const draft = { ...cancellation, cancels: null, figures: null, text: 'Bitte zahlen.' }

    signedInAs(['office'])
    serverSays('GET', '/dunning/notices/d-7', draft)
    render(inQueries(<ReminderCard documentId="d-7" editable issued={false} />))

    const user = userEvent.setup()
    const words = () => screen.getByLabelText<HTMLTextAreaElement>(/^Text/)

    await user.type(await screen.findByLabelText(/^Text/), ' Danke.')
    serverSays('GET', '/dunning/notices/d-7', { message: 'Gerade nicht.' }, 503)
    await act(() => queries.invalidateQueries())
    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()
    expect(words().value).toBe('Bitte zahlen. Danke.')
    expect(words().closest('fieldset[disabled]')).not.toBeNull()

    serverSays('GET', '/dunning/notices/d-7', draft)
    await user.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(words().closest('fieldset[disabled]')).toBeNull()
    })
    expect(words().value).toBe('Bitte zahlen. Danke.')
  })

  it('keeps the words typed while somebody else moves the day, and sends theirs along (#1460)', async () => {
    const draft = { ...cancellation, cancels: null, figures: null, text: 'Bitte zahlen.' }

    signedInAs(['office'])
    serverSays('GET', '/dunning/notices/d-7', draft)
    render(inQueries(<ReminderCard documentId="d-7" editable issued={false} />))

    const user = userEvent.setup()

    await user.type(await screen.findByLabelText(/^Text/), ' Danke.')
    serverSays('GET', '/dunning/notices/d-7', { ...draft, payUntil: '2027-03-31' })
    await act(() => queries.invalidateQueries())
    expect(await screen.findByDisplayValue('2027-03-31')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(
        calls.find((call) => call.path === '/dunning/notices/d-7' && call.method !== 'GET')?.body,
      ).toMatchObject({ text: 'Bitte zahlen. Danke.', payUntil: '2027-03-31' })
    })
  })

  it('says a reminder is gone rather than out of reach (#1262)', async () => {
    signedInAs(['office'])
    serverSays('GET', '/dunning/notices/d-8', { message: 'Not Found' }, 404)
    render(inQueries(<ReminderCard documentId="d-8" editable={false} issued />))

    expect(
      await screen.findByText(
        'Die Mahnung gibt es auf dem Server nicht mehr, etwa weil ihr Kunde gelöscht wurde.',
      ),
    ).toBeTruthy()
  })
})
