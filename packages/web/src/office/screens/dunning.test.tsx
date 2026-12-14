import type { RoleKey } from '@opengewerk/domain'
import { SyncProvider } from '@opengewerk/platform-web/sync'
import type { SyncClient } from '@opengewerk/platform-web/sync'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import type { DunningLevel, Proposals } from '../../session/dunning.js'
import type { OpenInvoice } from '../../session/open-items.js'
import { CustomerDunningCard, DunningScreen } from './dunning.js'
import { DunningLevelsScreen } from './dunning-levels.js'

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

let calls: Call[]
let answers: Map<string, { status: number; body: unknown }>
let synchronised: number

function serverSays(method: string, path: string, body: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body })
}

function inQueries(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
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

  it('refuses a level without a name before anything is sent', async () => {
    signedInAs(['owner'])
    render(inQueries(<DunningLevelsScreen />))

    const user = userEvent.setup()
    await user.clear(await screen.findByLabelText('Stufe 2'))
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Stufe 2 braucht einen Namen.')
    expect(calls.some((call) => call.method === 'PUT')).toBe(false)
  })

  it('is only shown to the office, which may not change it', async () => {
    signedInAs(['office'])
    render(inQueries(<DunningLevelsScreen />))

    expect(((await screen.findByLabelText('Stufe 2')) as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stufe hinzufügen' })).toBeNull()
  })
})
