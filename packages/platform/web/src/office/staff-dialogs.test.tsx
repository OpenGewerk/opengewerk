import type { RoleDefinition } from '@opengewerk/platform-domain'
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Field } from '../components/field.js'
import { aTenant, signedIn, standInServer } from '../in-frame.js'
import type { StandIn } from '../in-frame.js'
import { InRouter } from '../in-router.js'
import { InProbe } from '../probe-application.js'
import { lastDayWords, StaffDialogsScreen } from './staff-dialogs.js'
import type { StaffEntry } from '../session/session.js'
import type { StaffAdditions } from './staff-dialogs.js'

/**
 * "Zugänge" where an access has one role and is made and changed in a dialog,
 * with what an application keeps beside a membership (ADR 0010).
 *
 * The application of these tests belongs to nobody. Beside a membership it
 * keeps the shelf somebody looks after, a word and nothing else, so that what
 * goes out under `additions` can be read off a request.
 */

let server: StandIn

const lead: RoleDefinition = {
  key: 'lead',
  label: 'Leitung',
  rights: ['membership.read', 'membership.write'],
  leads: true,
  secondFactor: true,
}
const member: RoleDefinition = {
  key: 'member',
  label: 'Mitglied',
  rights: ['shelf.read'],
  leads: false,
  secondFactor: false,
}
const guest: RoleDefinition = {
  key: 'guest',
  label: 'Gast',
  rights: [],
  leads: false,
  secondFactor: false,
}

const lea = {
  userId: 'u-1',
  name: 'Lea Leitung',
  email: 'lea@nord.example.de',
  roles: ['lead'],
  blockedAt: null,
  lastSignInAt: '2026-09-20T08:00:00.000Z',
  twoFactorEnabled: true,
  hasPasskey: false,
}

const max = {
  userId: 'u-2',
  name: 'Max Mitglied',
  email: 'max@nord.example.de',
  roles: ['member'],
  blockedAt: null,
  lastSignInAt: null,
  twoFactorEnabled: false,
  hasPasskey: false,
}

const invitation = {
  id: 'i-1',
  name: 'Lina Link',
  email: 'lina@nord.example.de',
  roles: ['member'],
  expiresAt: '2026-10-09T08:00:00.000Z',
  invitedBy: 'u-1',
  mail: null,
}

const devices = [
  {
    sessionId: 's-1',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    signedInAt: '2026-10-02T06:00:00.000Z',
    expiresAt: '2026-10-02T18:00:00.000Z',
    longLived: false,
    current: false,
  },
  {
    sessionId: 's-2',
    userAgent:
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
    signedInAt: '2026-09-28T05:30:00.000Z',
    expiresAt: '2026-10-28T05:30:00.000Z',
    longLived: true,
    current: false,
  },
]

/** How often the application was told to ask again what it shows. */
let refreshed = 0

/** The shelf somebody looks after: what the application of these tests keeps beside a membership. */
function shelves(over: Partial<StaffAdditions<string>> = {}): StaffAdditions<string> {
  return {
    title: 'Regal',
    column: 'w-[80px]',
    known: true,
    ofMember: (person) => (person.userId === 'u-2' ? 'A3' : 'alle'),
    ofInvitation: () => 'B1',
    startWith: (person) =>
      person === null
        ? 'A1'
        : person.userId === 'u-2'
          ? ((person as { shelf?: string }).shelf ?? 'A3')
          : 'alle',
    fields: ({ value, role, onChange }) => (
      <Field
        label="Regalname"
        value={value}
        hint={role === 'lead' ? 'Die Leitung sieht jedes Regal.' : undefined}
        onChange={(event) => {
          onChange(event.target.value)
        }}
      />
    ),
    toSend: (value, role) => ({ shelf: value, for: role }),
    refresh: () => {
      refreshed += 1
    },
    ...over,
  }
}

function staffScreen({
  byMail = false,
  suggestedRole = 'member',
  additions = shelves(),
  endingRoles,
  afterLastDay,
  children,
}: {
  byMail?: boolean
  suggestedRole?: string
  additions?: StaffAdditions<string> | null
  endingRoles?: readonly string[]
  afterLastDay?: (person: StaffEntry, lastDay: string) => ReactNode
  children?: ReactNode
} = {}) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <InProbe>
        <InRouter at="/einstellungen/zugaenge">
          <StaffDialogsScreen
            byMail={byMail}
            suggestedRole={suggestedRole}
            roleNotes={{ lead: 'Alles im Mandanten.', member: 'Die Regale.' }}
            sentences={{
              lastLead: 'Die letzte Leitung bleibt Leitung.',
              correction: 'Was hier berichtigt wird, steht im Protokoll des Mandanten.',
            }}
            {...(additions ? { additions } : {})}
            {...(endingRoles ? { endingRoles } : {})}
            {...(afterLastDay ? { afterLastDay } : {})}
          >
            {children}
          </StaffDialogsScreen>
        </InRouter>
      </InProbe>
    </QueryClientProvider>,
  )
}

/** What was sent to a route, in order. */
function sent(method: string, path: string): unknown[] {
  return server.heard
    .filter((call) => call.method === method && call.path === path)
    .map((call) => call.body)
}

/** Every request that changes something, in order. */
function written(): string[] {
  return server.heard
    .filter((call) => call.method !== 'GET')
    .map((call) => `${call.method} ${call.path}`)
}

function accountsTable() {
  return screen.getByRole('table', { name: 'Konten des Mandanten' })
}

function rowOf(name: string): HTMLElement {
  return within(accountsTable()).getByText(name).closest('tr') as HTMLElement
}

function isPicked(container: HTMLElement, role: string): boolean {
  return (within(container).getByRole('radio', { name: role }) as HTMLInputElement).checked
}

/** The dialog of a new access, once the screen offers it. */
async function newAccess(person: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await screen.findByText('Max Mitglied')
  await person.click(await screen.findByRole('button', { name: 'Zugang anlegen' }))

  return screen.findByRole('dialog', { name: 'Zugang anlegen' })
}

/** The dialog of the access of Max, once the screen offers it. */
async function accessOfMax(person: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await screen.findByText('Max Mitglied')
  await person.click(await screen.findByRole('button', { name: 'Max Mitglied bearbeiten' }))

  return screen.findByRole('dialog', { name: 'Zugang bearbeiten' })
}

async function save(person: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  await person.click(within(dialog).getByRole('button', { name: 'Speichern' }))
}

async function untilClosed() {
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull()
  })
}

beforeEach(() => {
  refreshed = 0
  server = standInServer()
  // Lea is looking, and she leads: the list of settings at the side asks
  // which of them she may read, and the screen whether she may change them.
  signedIn(
    server,
    [
      aTenant({
        roles: ['lead'],
        roleLabels: ['Leitung'],
        rights: ['membership.read', 'membership.write'],
      }),
    ],
    { name: 'Lea Leitung', email: 'lea@nord.example.de' },
  )
  server.answer('GET', '/staff', [lea, max])
  server.answer('GET', '/staff/roles', [lead, member, guest])
  server.answer('GET', '/staff/invitations', [])
  server.answer('GET', '/staff/u-1/devices', [])
  server.answer('GET', '/staff/u-2/devices', [])
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the accounts of a tenant, one role each', () => {
  it('show the role, what the application keeps, the state and the last time the tenant saw them', async () => {
    staffScreen()
    await screen.findByText('Max Mitglied')

    const cells = within(rowOf('Max Mitglied'))
      .getAllByRole('cell')
      .map((cell) => cell.textContent)

    expect(cells.slice(0, 4)).toEqual([
      'Max Mitgliedmax@nord.example.de',
      'Mitglied',
      'A3',
      'Aktivnoch nie angemeldet',
    ])
    expect(rowOf('Lea Leitung').textContent).toContain('Aktiv, zweiter Faktor eingerichtet')
    expect(rowOf('Lea Leitung').textContent).toContain('zuletzt 20.09.2026')
    expect(
      within(accountsTable())
        .getAllByRole('columnheader')
        .map((head) => head.textContent),
    ).toEqual(['Zugang', 'Rolle', 'Regal', 'Zustand', 'Ändern'])
  })

  it('keep the buttons of a row on one line in the table, and let the address give way (#562)', async () => {
    staffScreen()
    await screen.findByText('Max Mitglied')

    const row = rowOf('Max Mitglied')
    const buttons = within(row).getByRole('button', { name: 'Max Mitglied bearbeiten' })

    expect(buttons.parentElement?.className).toContain('flex-nowrap')
    expect(buttons.parentElement?.className).not.toContain('flex-wrap')

    const address = within(row).getByText('max@nord.example.de')

    expect(address.className).toContain('truncate')
    expect(address.getAttribute('title')).toBe('max@nord.example.de')
    expect(
      within(accountsTable())
        .getAllByRole('columnheader')
        .map((head) => head.className),
    ).toEqual([
      expect.not.stringContaining('w-['),
      expect.stringContaining('w-[130px]'),
      expect.any(String),
      expect.stringContaining('w-[170px]'),
      expect.stringContaining('w-[160px]'),
    ])
  })

  it('are offered as a table in the head of the page', async () => {
    staffScreen()
    await screen.findByText('Max Mitglied')

    expect(screen.getByRole('button', { name: /Als Tabelle/ })).toBeTruthy()
  })

  it('say under the table what the application says of its column, which roles ask for a second factor, and whom nobody demotes', async () => {
    staffScreen({ additions: shelves({ note: 'Wer kein Regal hat, sieht keines.' }) })
    await screen.findByText('Max Mitglied')

    expect(
      screen.getByText(
        'Wer kein Regal hat, sieht keines. Die Rolle Leitung verlangt einen zweiten Faktor. Die letzte Leitung bleibt Leitung.',
      ),
    ).toBeTruthy()
  })

  it('have no column where the application keeps nothing', async () => {
    staffScreen({ additions: null })
    await screen.findByText('Max Mitglied')

    expect(
      within(accountsTable())
        .getAllByRole('columnheader')
        .map((head) => head.textContent),
    ).toEqual(['Zugang', 'Rolle', 'Zustand', 'Ändern'])
  })

  it('show the cards of the application between the accounts and the invitations', async () => {
    staffScreen({ children: <p>Wer wen vertritt</p> })
    await screen.findByText('Max Mitglied')

    const between = screen.getByText('Wer wen vertritt')
    const after = await screen.findByText('Keine offene Einladung.')

    expect(
      accountsTable().compareDocumentPosition(between) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(between.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('show an open invitation with what the application keeps, and how it travels only where one can go by mail', async () => {
    server.answer('GET', '/staff/invitations', [invitation])

    staffScreen()

    const table = await screen.findByRole('table', {
      name: 'Einladungen, die noch benutzt werden können',
    })

    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((head) => head.textContent),
    ).toEqual(['Eingeladen', 'Rolle', 'Regal', 'Gilt bis', 'Zurückziehen'])
    expect(within(table).getByText('B1')).toBeTruthy()
    // Where the link goes by hand anyway, the screen says where mail is set up.
    expect(
      screen.getByText('Einladungen per E-Mail gibt es im Probewerk erst mit einem Mailserver.'),
    ).toBeTruthy()
  })

  it('show how an invitation travels where the tenant sends mail', async () => {
    server.answer('GET', '/staff/invitations', [invitation])

    staffScreen({ byMail: true })

    const table = await screen.findByRole('table', {
      name: 'Einladungen, die noch benutzt werden können',
    })

    expect(within(table).getByRole('columnheader', { name: 'Weg' })).toBeTruthy()
    expect(within(table).getByText('Link weitergegeben')).toBeTruthy()
    expect(screen.queryByText(/erst mit einem Mailserver/)).toBeNull()
  })

  it('withdraw an invitation only after asking', async () => {
    server.answer('GET', '/staff/invitations', [invitation])
    server.answer('DELETE', '/staff/invitations/i-1', {})

    staffScreen()

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', {
        name: 'Einladung an lina@nord.example.de zurückziehen',
      }),
    )
    expect(written()).toEqual([])

    const asking = await screen.findByRole('alertdialog', { name: 'Einladung zurückziehen?' })

    await person.click(within(asking).getByRole('button', { name: 'Zurückziehen' }))

    await waitFor(() => {
      expect(written()).toEqual(['DELETE /staff/invitations/i-1'])
    })
  })

  it('block somebody only after asking, unblock without, and let nobody block themselves', async () => {
    server.answer('GET', '/staff', [
      lea,
      max,
      {
        ...max,
        userId: 'u-3',
        name: 'Gesa Gesperrt',
        email: 'gesa@nord.example.de',
        blockedAt: '2026-09-30T08:00:00.000Z',
      },
    ])
    server.answer('PUT', '/staff/u-2/block', {})
    server.answer('DELETE', '/staff/u-3/block', {})

    staffScreen()
    await screen.findByText('Max Mitglied')

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Max Mitglied sperren' }))
    expect(written()).toEqual([])

    const asking = await screen.findByRole('alertdialog', { name: 'Max Mitglied sperren?' })

    await person.click(within(asking).getByRole('button', { name: 'Sperren' }))
    await waitFor(() => {
      expect(written()).toEqual(['PUT /staff/u-2/block'])
    })

    await person.click(await screen.findByRole('button', { name: 'Gesa Gesperrt entsperren' }))
    await waitFor(() => {
      expect(written()).toEqual(['PUT /staff/u-2/block', 'DELETE /staff/u-3/block'])
    })

    expect(within(rowOf('Lea Leitung')).queryByRole('button', { name: /sperren$/ })).toBeNull()
    expect(
      within(rowOf('Lea Leitung')).getByRole('button', { name: 'Lea Leitung bearbeiten' }),
    ).toBeTruthy()
  })

  /**
   * The way back for somebody who has lost their second factor (N6 of the
   * security audit), on this list as on the one without dialogs: offered where
   * there is one to take, never for oneself, and only after asking.
   */
  it('take the second factor of somebody only after asking, where there is one and not their own', async () => {
    server.answer('GET', '/staff', [
      lea,
      { ...max, hasPasskey: true },
      { ...max, userId: 'u-3', name: 'Ole Ohne', email: 'ole@nord.example.de' },
    ])
    server.answer('DELETE', '/staff/u-2/second-factor', { userId: 'u-2', reset: true })

    staffScreen()
    await screen.findByText('Ole Ohne')

    const person = userEvent.setup()

    expect(
      within(rowOf('Lea Leitung')).queryByRole('button', { name: /^Faktor zurücksetzen/ }),
    ).toBeNull()
    expect(
      within(rowOf('Ole Ohne')).queryByRole('button', { name: /^Faktor zurücksetzen/ }),
    ).toBeNull()

    await person.click(
      await screen.findByRole('button', { name: 'Faktor zurücksetzen für Max Mitglied' }),
    )

    const asking = await screen.findByRole('alertdialog', {
      name: 'Zweiten Faktor von Max Mitglied zurücksetzen?',
    })

    expect(asking.textContent).toContain('alle Geräte dieses Zugangs werden abgemeldet')
    expect(written()).toEqual([])

    await person.click(within(asking).getByRole('button', { name: 'Zurücksetzen' }))
    await waitFor(() => {
      expect(written()).toEqual(['DELETE /staff/u-2/second-factor'])
    })
  })

  /**
   * A tenant may give a role the right to read the list without the right to
   * change it. Nothing the routes would refuse is offered then; the list, the
   * invitations and the devices stay readable.
   */
  it('offer nothing to change to somebody who may only read, and still show the devices', async () => {
    signedIn(
      server,
      [aTenant({ roles: ['lead'], roleLabels: ['Leitung'], rights: ['membership.read'] })],
      { name: 'Lea Leitung', email: 'lea@nord.example.de' },
    )
    server.answer('GET', '/staff/invitations', [invitation])
    server.answer('GET', '/staff/u-2/devices', devices)

    staffScreen()
    await screen.findByText('Max Mitglied')
    await screen.findByText('Lina Link')

    // The settings at the side stand once the rights are known, and only then
    // does a missing button say anything.
    const settings = screen.getByRole('navigation', { name: 'Einstellungen' })

    await within(settings).findByRole('link', { name: 'Zugänge' })

    expect(screen.queryByRole('button', { name: 'Zugang anlegen' })).toBeNull()
    expect(screen.queryByRole('button', { name: /bearbeiten$/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /sperren$/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /zurückziehen$/ })).toBeNull()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Geräte von Max Mitglied' }))

    const dialog = await screen.findByRole('dialog', { name: 'Geräte von Max Mitglied' })

    expect(
      await within(dialog).findByRole('list', {
        name: 'Wo Max Mitglied im Mandanten angemeldet ist',
      }),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: /abmelden$/ })).toBeNull()
  })

  it('open no dialog before the application knows what it keeps', async () => {
    staffScreen({ additions: shelves({ known: false }) })
    await screen.findByText('Max Mitglied')

    const create = await screen.findByRole('button', { name: 'Zugang anlegen' })

    expect((create as HTMLButtonElement).disabled).toBe(true)
    expect(
      (screen.getByRole('button', { name: 'Max Mitglied bearbeiten' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
  })

  it('say why the roles did not arrive, and offer no dialog without them', async () => {
    server.answer('GET', '/staff/roles', { message: 'Die Rollen sind gerade nicht zu haben.' }, 503)

    staffScreen()

    expect(await screen.findByText('Die Rollen sind gerade nicht zu haben.')).toBeTruthy()
    expect(
      ((await screen.findByRole('button', { name: 'Zugang anlegen' })) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
  })
})

describe('a new access', () => {
  it('goes out with one role and what the application keeps, and never asks for a password', async () => {
    server.answer('POST', '/staff', {
      token: 'b'.repeat(43),
      expiresAt: '2026-10-09T08:00:00.000Z',
    })

    staffScreen()

    const person = userEvent.setup()
    const dialog = await newAccess(person)

    expect(within(dialog).queryByLabelText(/Passwort/)).toBeNull()
    // What a new colleague usually is, the application says.
    expect(isPicked(dialog, 'Mitglied')).toBe(true)
    expect((within(dialog).getByLabelText('Regalname') as HTMLInputElement).value).toBe('A1')

    await person.type(within(dialog).getByLabelText(/^Name/), 'Nele Neu')
    await person.type(within(dialog).getByLabelText(/^E-Mail/), 'neu@nord.example.de')
    await person.click(within(dialog).getByRole('radio', { name: 'Gast' }))
    await person.clear(within(dialog).getByLabelText('Regalname'))
    await person.type(within(dialog).getByLabelText('Regalname'), 'C2')
    await person.click(within(dialog).getByRole('button', { name: 'Link erzeugen' }))

    await untilClosed()

    expect(sent('POST', '/staff')).toEqual([
      {
        name: 'Nele Neu',
        email: 'neu@nord.example.de',
        roles: ['guest'],
        send: 'link',
        additions: { shelf: 'C2', for: 'guest' },
      },
    ])
    expect(((await screen.findByLabelText('Einmal-Link')) as HTMLInputElement).value).toBe(
      `${globalThis.location.origin}/einladung/${'b'.repeat(43)}`,
    )
    expect(refreshed).toBeGreaterThan(0)
  })

  it('names nothing of the application where it keeps nothing', async () => {
    server.answer('POST', '/staff', {
      token: 'c'.repeat(43),
      expiresAt: '2026-10-09T08:00:00.000Z',
    })

    staffScreen({ additions: null })

    const person = userEvent.setup()
    const dialog = await newAccess(person)

    expect(within(dialog).queryByRole('group', { name: 'Regal' })).toBeNull()

    await person.type(within(dialog).getByLabelText(/^Name/), 'Nele Neu')
    await person.type(within(dialog).getByLabelText(/^E-Mail/), 'neu@nord.example.de')
    await person.click(within(dialog).getByRole('button', { name: 'Link erzeugen' }))

    await untilClosed()

    expect(sent('POST', '/staff')).toEqual([
      { name: 'Nele Neu', email: 'neu@nord.example.de', roles: ['member'], send: 'link' },
    ])
    expect(Object.keys(sent('POST', '/staff')[0] as object)).not.toContain('additions')
  })

  it('picks no role the tenant does not have, and waits for one', async () => {
    staffScreen({ suggestedRole: 'technician' })

    const person = userEvent.setup()
    const dialog = await newAccess(person)

    expect(
      within(dialog)
        .getAllByRole('radio')
        .map((radio) => (radio as HTMLInputElement).checked),
    ).toEqual([false, false, false])
    expect(
      (within(dialog).getByRole('button', { name: 'Link erzeugen' }) as HTMLButtonElement).disabled,
    ).toBe(true)

    await person.click(within(dialog).getByRole('radio', { name: 'Mitglied' }))

    expect(
      (within(dialog).getByRole('button', { name: 'Link erzeugen' }) as HTMLButtonElement).disabled,
    ).toBe(false)
  })

  it('says what a role is for, and that one brings a second factor with it, before anything is sent', async () => {
    staffScreen()

    const person = userEvent.setup()
    const dialog = await newAccess(person)

    expect(
      within(dialog).getByRole('radio', { name: 'Leitung' }).getAttribute('aria-describedby'),
    ).toBeTruthy()
    expect(within(dialog).getByText('Alles im Mandanten.')).toBeTruthy()
    expect(within(dialog).queryByText(/zweiter Faktor Pflicht/)).toBeNull()

    await person.click(within(dialog).getByRole('radio', { name: 'Leitung' }))

    expect(within(dialog).getByText(/zweiter Faktor Pflicht/)).toBeTruthy()
    // The application's fields know the role picked beside them.
    expect(within(dialog).getByText('Die Leitung sieht jedes Regal.')).toBeTruthy()
    expect(written()).toEqual([])
  })

  it('goes by mail where the tenant sends mail, and shows no link then', async () => {
    server.answer('POST', '/staff', { token: null, expiresAt: '2026-10-09T08:00:00.000Z' })

    staffScreen({ byMail: true })

    const person = userEvent.setup()
    const dialog = await newAccess(person)

    expect(within(dialog).queryByText(/erst mit einem Mailserver/)).toBeNull()

    await person.type(within(dialog).getByLabelText(/^Name/), 'Nele Neu')
    await person.type(within(dialog).getByLabelText(/^E-Mail/), 'neu@nord.example.de')
    await person.click(within(dialog).getByRole('button', { name: 'Per E-Mail einladen' }))

    await untilClosed()

    expect(sent('POST', '/staff')).toEqual([
      {
        name: 'Nele Neu',
        email: 'neu@nord.example.de',
        roles: ['member'],
        send: 'mail',
        additions: { shelf: 'A1', for: 'member' },
      },
    ])
    expect(
      await screen.findByText(/Die Einladung geht per E-Mail an neu@nord.example.de/),
    ).toBeTruthy()
    expect(screen.queryByLabelText('Einmal-Link')).toBeNull()
  })

  it('offers only the link to a tenant without mail, and says where mail is set up', async () => {
    staffScreen()

    const dialog = await newAccess(userEvent.setup())

    expect(within(dialog).queryByRole('button', { name: 'Per E-Mail einladen' })).toBeNull()
    expect(within(dialog).getByText(/erst mit einem Mailserver/)).toBeTruthy()
  })

  it('says in the dialog why it could not be made, in the words of the server, and stays open', async () => {
    server.answer('POST', '/staff', { message: 'Diese Person arbeitet schon im Mandanten.' }, 409)

    staffScreen()

    const person = userEvent.setup()
    const dialog = await newAccess(person)

    await person.type(within(dialog).getByLabelText(/^Name/), 'Max Mitglied')
    await person.type(within(dialog).getByLabelText(/^E-Mail/), 'max@nord.example.de')
    await person.click(within(dialog).getByRole('button', { name: 'Link erzeugen' }))

    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Diese Person arbeitet schon im Mandanten.',
    )
    expect((within(dialog).getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Max Mitglied')
  })
})

describe('the last day of an access (for opengewerk-haustechnik#339)', () => {
  it('is asked for with a star where a role goes only with one, and goes out with the new access', async () => {
    server.answer('POST', '/staff', {
      token: 'c'.repeat(43),
      expiresAt: '2026-10-09T08:00:00.000Z',
    })

    staffScreen({ endingRoles: ['guest'] })

    const person = userEvent.setup()
    const dialog = await newAccess(person)

    await person.type(within(dialog).getByLabelText(/^Name/), 'Gerd Gast')
    await person.type(within(dialog).getByLabelText(/^E-Mail/), 'gast@nord.example.de')
    expect(within(dialog).getByText(lastDayWords.optional)).toBeTruthy()
    await person.click(within(dialog).getByRole('radio', { name: 'Gast' }))
    expect(within(dialog).getByText(lastDayWords.needed)).toBeTruthy()
    await person.click(within(dialog).getByRole('button', { name: 'Link erzeugen' }))

    expect(within(dialog).getByText(lastDayWords.missing)).toBeTruthy()
    expect(written()).toEqual([])

    await person.type(within(dialog).getByLabelText(/^Letzter Tag/), '2026-11-30')
    await person.click(within(dialog).getByRole('button', { name: 'Link erzeugen' }))
    await untilClosed()

    expect(sent('POST', '/staff')).toEqual([
      {
        name: 'Gerd Gast',
        email: 'gast@nord.example.de',
        roles: ['guest'],
        send: 'link',
        additions: { shelf: 'A1', for: 'guest' },
        lastDay: '2026-11-30',
      },
    ])
  })

  it('stays where a colleague set it while the dialog was open and only the role is changed (opengewerk#1460)', async () => {
    server.answer('PATCH', '/staff/u-2', {})
    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    server.answer('GET', '/staff', [lea, { ...max, lastDay: '2999-11-30', shelf: 'B7' }])
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => {
      expect((within(dialog).getByLabelText(/^Letzter Tag/) as HTMLInputElement).value).toBe(
        '2999-11-30',
      )
    })
    await person.click(within(dialog).getByRole('radio', { name: 'Leitung' }))
    await save(person, dialog)
    await untilClosed()

    expect(sent('PATCH', '/staff/u-2')).toEqual([
      { roles: ['lead'], additions: { shelf: 'B7', for: 'lead' } },
    ])
  })

  it('stays as it was set back here after an answer got lost, though that save came through (opengewerk#1460)', async () => {
    server.answer('PATCH', '/staff/u-2', null, 502)
    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)
    const lastDay = () => within(dialog).getByLabelText<HTMLInputElement>(/^Letzter Tag/)

    await person.type(lastDay(), '2999-10-31')
    await save(person, dialog)
    await within(dialog).findByRole('alert')
    await person.clear(lastDay())

    // Read by now, with a shelf that only shows that it was.
    server.answer('GET', '/staff', [
      lea,
      { ...max, name: 'Max Neu', lastDay: '2999-10-31', shelf: 'B7' },
    ])
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => {
      expect(within(dialog).getByLabelText<HTMLInputElement>('Name').value).toBe('Max Neu')
    })
    expect(lastDay().value).toBe('')
  })

  it('stays as it was set back here while the save is on its way, whatever is read before its answer (opengewerk#1460)', async () => {
    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)
    const name = () => within(dialog).getByLabelText<HTMLInputElement>('Name')
    const answering = globalThis.fetch
    let lose: (() => void) | undefined

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? new Promise<Response>((resolve) => {
            lose = () => {
              resolve(new Response('', { status: 502 }))
            }
          })
        : answering(path, init),
    )

    await person.type(name(), ' Neu')
    await save(person, dialog)
    await person.clear(name())
    await person.type(name(), max.name)

    // The save has come through by now, and is read before its answer is lost.
    server.answer('GET', '/staff', [lea, { ...max, name: 'Max Mitglied Neu', shelf: 'B7' }])
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    await screen.findByText('Max Mitglied Neu')
    lose?.()
    await within(dialog).findByRole('alert')
    expect(name().value).toBe(max.name)
  })

  it('is changed and taken away with the role, and the list says until when', async () => {
    server.answer('GET', '/staff', [lea, { ...max, lastDay: '2999-11-30' }])
    server.answer('PATCH', '/staff/u-2', {})

    staffScreen()

    const person = userEvent.setup()

    expect((await screen.findByText(/^Aktiv bis 30\.11\.2999/)).textContent).toBe(
      'Aktiv bis 30.11.2999',
    )

    const dialog = await accessOfMax(person)

    expect((within(dialog).getByLabelText(/^Letzter Tag/) as HTMLInputElement).value).toBe(
      '2999-11-30',
    )
    await person.clear(within(dialog).getByLabelText(/^Letzter Tag/))
    await save(person, dialog)
    await untilClosed()

    expect(sent('PATCH', '/staff/u-2')).toEqual([
      { roles: ['member'], additions: { shelf: 'A3', for: 'member' }, lastDay: null },
    ])
  })

  it('shows under it what the application says about the end, for the person and the day entered (for opengewerk-haustechnik#356)', async () => {
    staffScreen({
      afterLastDay: (person, lastDay) => (
        <p>{`Bis ${lastDay} hängt an ${person.name} noch etwas.`}</p>
      ),
    })

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    // Without a day nothing is said about an end.
    expect(within(dialog).queryByText(/hängt an/)).toBeNull()

    await person.type(within(dialog).getByLabelText(/^Letzter Tag/), '2999-11-30')

    expect(within(dialog).getByText(`Bis 2999-11-30 hängt an ${max.name} noch etwas.`)).toBeTruthy()

    await person.clear(within(dialog).getByLabelText(/^Letzter Tag/))

    expect(within(dialog).queryByText(/hängt an/)).toBeNull()
  })
})

describe('the access of somebody', () => {
  it('starts with what is held, and saves nothing where nothing was changed', async () => {
    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    expect((within(dialog).getByLabelText('Name') as HTMLInputElement).value).toBe('Max Mitglied')
    expect((within(dialog).getByLabelText('E-Mail') as HTMLInputElement).value).toBe(
      'max@nord.example.de',
    )
    expect(isPicked(dialog, 'Mitglied')).toBe(true)
    expect((within(dialog).getByLabelText('Regalname') as HTMLInputElement).value).toBe('A3')
    expect(
      within(dialog).getByText('Was hier berichtigt wird, steht im Protokoll des Mandanten.'),
    ).toBeTruthy()

    await save(person, dialog)
    await untilClosed()

    expect(written()).toEqual([])
  })

  it('sends a corrected name to the route of the account, alone', async () => {
    server.answer('PATCH', '/staff/u-2/account', {})

    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    await person.clear(within(dialog).getByLabelText('Name'))
    await person.type(within(dialog).getByLabelText('Name'), 'Max Mittler')
    await save(person, dialog)
    await untilClosed()

    expect(written()).toEqual(['PATCH /staff/u-2/account'])
    expect(sent('PATCH', '/staff/u-2/account')).toEqual([{ name: 'Max Mittler' }])
  })

  it('sends a corrected address to the route of the account, alone', async () => {
    server.answer('PATCH', '/staff/u-2/account', {})

    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    await person.clear(within(dialog).getByLabelText('E-Mail'))
    await person.type(within(dialog).getByLabelText('E-Mail'), 'm.mitglied@nord.example.de')
    await save(person, dialog)
    await untilClosed()

    expect(written()).toEqual(['PATCH /staff/u-2/account'])
    expect(sent('PATCH', '/staff/u-2/account')).toEqual([{ email: 'm.mitglied@nord.example.de' }])
  })

  /**
   * A corrected address waits for the person to open the link in the mail to
   * it (opengewerk#754): the dialog says so and takes it back, and nothing
   * else is sent.
   */
  it('shows a corrected address that waits for its link, and takes it back', async () => {
    server.answer('GET', '/staff', [
      lea,
      {
        ...max,
        pendingEmail: 'm.neu@nord.example.de',
        pendingUntil: '2026-10-31T09:14:00.000Z',
      },
    ])
    server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })

    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)
    const waits = within(dialog).getByRole('status')

    expect(waits.textContent).toContain('Neue Adresse m.neu@nord.example.de wartet auf Bestätigung')
    // The field keeps the address that holds.
    expect((within(dialog).getByLabelText('E-Mail') as HTMLInputElement).value).toBe(max.email)

    await person.click(within(waits).getByRole('button', { name: 'Verwerfen' }))
    await waitFor(() => {
      expect(written()).toEqual(['DELETE /staff/u-2/account/address'])
    })
    // The one that is shown, and not one somebody else entered since.
    expect(sent('DELETE', '/staff/u-2/account/address')).toEqual([
      { addresses: ['m.neu@nord.example.de'] },
    ])
  })

  it('goes on following a name set back while a waiting address is taken back (opengewerk#1522)', async () => {
    const waiting = {
      ...max,
      pendingEmail: 'm.neu@nord.example.de',
      pendingUntil: '2026-10-31T09:14:00.000Z',
    }

    server.answer('GET', '/staff', [lea, waiting])
    server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)
    const name = within(dialog).getByLabelText<HTMLInputElement>('Name')
    const answered = globalThis.fetch
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        await held
      }

      return answered(path, init)
    })
    await person.type(name, 'x')
    await person.click(within(dialog).getByRole('button', { name: 'Verwerfen' }))
    await person.type(name, '{Backspace}')
    expect(name.value).toBe(max.name)
    // A colleague has renamed them by the time the list is read anew.
    server.answer('GET', '/staff', [lea, { ...max, name: 'Mia Mitglied' }])
    release()
    await waitFor(() => {
      expect(name.value).toBe('Mia Mitglied')
    })
  })

  it.each([
    ['no longer shows it where the answer to taking it back got lost', 503, 1],
    ['leaves it there where the server refused to take it back', 409, 0],
  ])('%s (opengewerk#1522)', async (_, status, more) => {
    server.answer('GET', '/staff', [
      lea,
      {
        ...max,
        pendingEmail: 'm.neu@nord.example.de',
        pendingUntil: '2026-10-31T09:14:00.000Z',
      },
    ])
    server.answer('DELETE', '/staff/u-2/account/address', { message: 'Gerade nicht.' }, status)
    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)
    const reads = () =>
      server.heard.filter((call) => call.method === 'GET' && call.path === '/staff').length
    const before = reads()

    server.answer('GET', '/staff', [lea, max])
    await person.click(within(dialog).getByRole('button', { name: 'Verwerfen' }))
    expect(await within(dialog).findByText('Gerade nicht.')).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(reads()).toBe(before + more)
    await waitFor(() => {
      expect(within(dialog).queryAllByRole('button', { name: 'Verwerfen' })).toHaveLength(1 - more)
    })
  })

  /**
   * A request nobody answered may have come through (opengewerk#1522): what stands
   * on the screen is read anew then, and left alone where the server refused.
   */
  it('keeps the list where neither a change nor the reading after it is answered', async () => {
    server.answer('GET', '/staff/invitations', [invitation])
    staffScreen()
    await screen.findByText('Max Mitglied')
    await screen.findByText(invitation.email)
    server.answer('PUT', '/staff/u-2/block', { message: 'Gerade nicht.' }, 502)
    server.answer('GET', '/staff', { message: 'Auch das nicht.' }, 503)
    server.answer('GET', '/staff/invitations', { message: 'Auch das nicht.' }, 503)

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Max Mitglied sperren' }))
    await person.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Sperren' }),
    )
    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(server.heard.filter((call) => call.path === '/staff')).toHaveLength(2)
    expect(screen.getByText('Max Mitglied')).toBeTruthy()
    expect(screen.queryByText('Auch das nicht.')).toBeNull()

    // The form sends the role the list says, so it does not open over an old one.
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Max Mitglied bearbeiten' }).disabled,
    ).toBe(true)

    // It says that the list is from before, once for the whole page, and reads all of it again.
    expect(await screen.findAllByText(/^Der neue Stand ließ sich nicht laden/)).toHaveLength(1)
    server.answer('GET', '/staff', [])
    server.answer('GET', '/staff/invitations', [])
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(screen.queryByText(/^Der neue Stand ließ sich nicht laden/)).toBeNull()
    })
    expect(screen.queryByText('Max Mitglied')).toBeNull()
    expect(screen.queryByText(invitation.email)).toBeNull()
  })

  /** Holds the answer to a request back until it is let go, and everything else goes on. */
  function holdBack(method: string, path: string) {
    const reached = globalThis.fetch
    let letGo = () => {}
    const held = new Promise<void>((resolve) => {
      letGo = resolve
    })

    vi.stubGlobal('fetch', async (asked: string, init?: RequestInit) => {
      const answer = await reached(asked, init)

      if (init?.method === method && asked === path) {
        await held
      }

      return answer
    })

    return letGo
  }

  /** Left before the answer, it would close whichever dialog is open when that comes. */
  it.each(['Zugang anlegen', 'Zugang bearbeiten'])(
    'is not left with Escape while it is being saved: %s',
    async (title) => {
      const created = title === 'Zugang anlegen'

      server.answer('POST', '/staff', { link: '/einladung/eins' })
      server.answer('PATCH', '/staff/u-2/account', {})
      staffScreen()

      const person = userEvent.setup()
      const dialog = await (created ? newAccess(person) : accessOfMax(person))
      const letGo = created ? holdBack('POST', '/staff') : holdBack('PATCH', '/staff/u-2/account')

      await person.type(within(dialog).getByLabelText(/^Name/), 'Lina')

      if (created) {
        await person.type(within(dialog).getByLabelText(/^E-Mail/), 'lina@nord.example.de')
      }

      await person.click(
        within(dialog).getByRole('button', { name: created ? 'Link erzeugen' : 'Speichern' }),
      )
      expect(within(dialog).getByRole('button', { name: 'Einen Moment' })).toBeTruthy()
      await person.keyboard('{Escape}')
      expect(screen.getByRole('dialog', { name: title })).toBe(dialog)
      letGo()
      await untilClosed()
    },
  )

  it.each([200, 409])(
    'saves nothing while a waiting address is being taken back, and does again after a %i',
    async (status) => {
      server.answer('GET', '/staff', [
        lea,
        {
          ...max,
          pendingEmail: 'm.neu@nord.example.de',
          pendingUntil: '2026-10-31T09:14:00.000Z',
        },
      ])
      server.answer('DELETE', '/staff/u-2/account/address', { message: 'So nicht.' }, status)
      staffScreen()

      const person = userEvent.setup()
      const dialog = await accessOfMax(person)
      const letGo = holdBack('DELETE', '/staff/u-2/account/address')

      server.answer('PATCH', '/staff/u-2/account', {})
      await person.type(within(dialog).getByLabelText('Name'), 'y')
      await person.click(within(dialog).getByRole('button', { name: 'Verwerfen' }))
      expect(
        within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Einen Moment' }).disabled,
      ).toBe(true)
      await person.type(within(dialog).getByLabelText('Name'), '{Enter}')
      expect(sent('PATCH', '/staff/u-2/account')).toEqual([])
      letGo()
      await waitFor(() => {
        expect(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Speichern' }).disabled,
        ).toBe(false)
      })
      await save(person, dialog)
      await waitFor(() => {
        expect(sent('PATCH', '/staff/u-2/account')).toEqual([{ name: `${max.name}y` }])
      })
    },
  )

  it('opens no dialog while the second of two readings is under way (opengewerk#1522)', async () => {
    server.answer('PATCH', '/staff/u-2/account', {})
    server.answer('PATCH', '/staff/u-2', {})
    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)
    const through = globalThis.fetch
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    let firstRead = () => {}
    const first = new Promise<void>((resolve) => {
      firstRead = resolve
    })
    let read = () => {}
    const second = new Promise<void>((resolve) => {
      read = resolve
    })
    let reads = 0

    // The role is answered after the first reading came, and before anybody is told of it.
    notifyManager.setScheduler((told) => setTimeout(told, 100))

    try {
      vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET'

        if (method === 'PATCH' && path === '/staff/u-2') {
          await first
          await pause(30)
        }

        if (method === 'GET' && path === '/staff') {
          reads += 1

          if (reads === 2) {
            await second
          }

          const answer = await through(path, init)

          firstRead()

          return answer
        }

        return through(path, init)
      })
      await person.type(within(dialog).getByLabelText('Name'), 'x')
      await person.click(within(dialog).getByRole('radio', { name: 'Gast' }))
      await save(person, dialog)
      await untilClosed()
      await waitFor(() => {
        expect(reads).toBe(2)
      })
      await pause(250)

      const edit = () =>
        screen.getByRole<HTMLButtonElement>('button', { name: 'Max Mitglied bearbeiten' })
      const locked = () => edit().disabled || edit().getAttribute('aria-disabled') === 'true'

      expect(locked()).toBe(true)
      read()
      await waitFor(() => {
        expect(locked()).toBe(false)
      })
    } finally {
      notifyManager.setScheduler((told) => setTimeout(told, 0))
    }
  })

  it('opens no dialog after a save before the list is read anew (opengewerk#1522)', async () => {
    server.answer('PATCH', '/staff/u-2', {})
    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)
    const through = globalThis.fetch
    let read = () => {}
    const reading = new Promise<void>((resolve) => {
      read = resolve
    })

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (path === '/staff' && (init?.method ?? 'GET') === 'GET') {
        await reading
      }

      return through(path, init)
    })
    await person.click(within(dialog).getByRole('radio', { name: 'Gast' }))
    server.answer('GET', '/staff', [lea, { ...max, roles: ['guest'] }])
    await save(person, dialog)
    await untilClosed()

    const edit = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Max Mitglied bearbeiten' })

    expect(edit().disabled || edit().getAttribute('aria-disabled') === 'true').toBe(true)
    read()
    await waitFor(() => {
      expect(edit().disabled || edit().getAttribute('aria-disabled') === 'true').toBe(false)
    })
    expect(isPicked(await accessOfMax(person), 'Gast')).toBe(true)
  })

  it.each([
    // A colleague gave another role meanwhile, and that one goes out with the day.
    ['a list', '/staff', 'lead'],
    ['roles', '/staff/roles', 'member'],
  ])(
    'saves nothing from an open dialog over %s that could not be read anew',
    async (_, path, role) => {
      staffScreen()

      const person = userEvent.setup()
      const dialog = await accessOfMax(person)

      await userEvent.type(within(dialog).getByLabelText(/^Letzter Tag/), '2999-10-31')
      server.answer('GET', path, { message: 'Gerade nicht.' }, 503)
      focusManager.setFocused(false)
      focusManager.setFocused(true)
      expect(await within(dialog).findByText(/^Der neue Stand ließ sich nicht laden/)).toBeTruthy()

      const button = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Speichern' })

      expect(button.disabled).toBe(true)
      fireEvent.submit(button.closest('form') as HTMLFormElement)
      expect(written()).toEqual([])

      server.answer('GET', '/staff', [lea, { ...max, roles: [role] }])
      server.answer('GET', '/staff/roles', [lead, member, guest])
      server.answer('PATCH', '/staff/u-2', {})
      await person.click(within(dialog).getByRole('button', { name: 'Noch einmal laden' }))
      await waitFor(() => {
        expect(button.disabled).toBe(false)
      })
      await person.click(button)
      await untilClosed()
      expect(sent('PATCH', '/staff/u-2')).toMatchObject([{ roles: [role], lastDay: '2999-10-31' }])
    },
  )

  it('says that the list is from before where there is no connection to read it anew either (opengewerk#1522)', async () => {
    staffScreen()
    await screen.findByText('Max Mitglied')
    server.answer('PUT', '/staff/u-2/block', { message: 'Gerade nicht.' }, 502)

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Max Mitglied sperren' }))

    const reached = globalThis.fetch

    // The connection goes while the change is on its way.
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        onlineManager.setOnline(false)
      }

      return reached(path, init)
    })

    try {
      await person.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Sperren' }),
      )
      await screen.findByText('Gerade nicht.')

      // Nothing failed: the reading waits for the connection.
      expect(await screen.findAllByText(/^Der neue Stand ließ sich nicht laden/)).toHaveLength(1)
      expect(screen.getByText('Max Mitglied')).toBeTruthy()

      server.answer('GET', '/staff', [lea, { ...max, name: 'Max Neuname' }])
      onlineManager.setOnline(true)
      expect(await screen.findByText('Max Neuname')).toBeTruthy()
      await waitFor(() => {
        expect(screen.queryByText(/^Der neue Stand ließ sich nicht laden/)).toBeNull()
      })
    } finally {
      onlineManager.setOnline(true)
    }
  })

  describe.each([
    ['reads anew where the answer got lost', 502, 1],
    ['reads nothing where the server refused', 422, 0],
  ])('%s', (_, status, more) => {
    const reads = (path: string) =>
      server.heard.filter((call) => call.method === 'GET' && call.path === path).length

    it.each<
      [
        string,
        string,
        string,
        string,
        (person: ReturnType<typeof userEvent.setup>) => Promise<void>,
      ]
    >([
      [
        'blocking somebody',
        'PUT',
        '/staff/u-2/block',
        '/staff',
        async (person) => {
          await person.click(screen.getByRole('button', { name: 'Max Mitglied sperren' }))
          await person.click(
            within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Sperren' }),
          )
        },
      ],
      [
        'taking a second factor',
        'DELETE',
        '/staff/u-2/second-factor',
        '/staff',
        async (person) => {
          await person.click(
            screen.getByRole('button', { name: 'Faktor zurücksetzen für Max Mitglied' }),
          )
          await person.click(
            within(await screen.findByRole('alertdialog')).getByRole('button', {
              name: 'Zurücksetzen',
            }),
          )
        },
      ],
      [
        'withdrawing an invitation',
        'DELETE',
        '/staff/invitations/i-1',
        '/staff/invitations',
        async (person) => {
          await person.click(
            await screen.findByRole('button', { name: /lina@nord.example.de zurückziehen$/ }),
          )
          await person.click(
            within(await screen.findByRole('alertdialog')).getByRole('button', {
              name: 'Zurückziehen',
            }),
          )
        },
      ],
      [
        'signing out a device',
        'DELETE',
        '/staff/u-2/devices/s-2',
        '/staff/u-2/devices',
        async (person) => {
          await accessOfMax(person)
          await person.click(
            await screen.findByRole('button', { name: 'Chrome auf Android abmelden' }),
          )
          await person.click(
            within(await screen.findByRole('alertdialog')).getByRole('button', {
              name: 'Abmelden',
            }),
          )
        },
      ],
      [
        'inviting somebody',
        'POST',
        '/staff',
        '/staff/invitations',
        async (person) => {
          await person.click(screen.getByRole('button', { name: 'Zugang anlegen' }))
          await person.type(screen.getByLabelText('Name'), 'Nia Neu')
          await person.type(screen.getByLabelText('E-Mail'), 'nia@nord.example.de')
          await person.click(screen.getByRole('button', { name: 'Link erzeugen' }))
        },
      ],
    ])('after %s', async (_action, method, path, list, act) => {
      server.answer('GET', '/staff', [lea, { ...max, twoFactorEnabled: true }])
      server.answer('GET', '/staff/invitations', [invitation])
      server.answer('GET', '/staff/u-2/devices', devices)
      server.answer(method, path, { message: 'Gerade nicht.' }, status)
      staffScreen()
      await screen.findByText('Max Mitglied')
      await screen.findByRole('button', { name: 'Zugang anlegen' })
      await screen.findByText('Lina Link')

      const person = userEvent.setup()

      // Read already, where the act does not open the list itself.
      const before = Math.max(1, reads(list))

      await act(person)
      expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
      // Long enough for a reading that should not be.
      await new Promise((resolve) => setTimeout(resolve, 20))
      await waitFor(() => {
        expect(reads(list)).toBe(before + more)
      })

      // What the application keeps beside the accounts and invitations goes with them.
      if (list !== '/staff/u-2/devices') {
        expect(refreshed).toBe(more)
      }
    })
  })

  /**
   * The answer to a save got lost, and it may have come through
   * (opengewerk#1522): what is set back goes out again.
   */
  describe('after the answer to a save got lost (opengewerk#1522)', () => {
    /** Max in the dialog after a change of his account or his role that ended in `status`. */
    async function afterLosing(
      path: string,
      status: number,
      change: (dialog: HTMLElement) => Promise<void>,
    ) {
      server.answer('PATCH', path, null, status)
      staffScreen()

      const person = userEvent.setup()
      const dialog = await accessOfMax(person)

      await change(dialog)
      await save(person, dialog)
      await within(dialog).findByRole('alert')
      server.answer('PATCH', path, {})

      return { person, dialog }
    }

    const typed = (label: string | RegExp, value: string) => async (dialog: HTMLElement) => {
      await userEvent.clear(within(dialog).getByLabelText(label))
      await userEvent.type(within(dialog).getByLabelText(label), value)
    }

    it('reads the list anew where only what the application keeps was asked for', async () => {
      const reads = () =>
        server.heard.filter((call) => call.method === 'GET' && call.path === '/staff').length

      await afterLosing('/staff/u-2', 502, async (dialog) => {
        await typed('Regalname', 'B7')(dialog)
      })
      await waitFor(() => {
        expect(reads()).toBe(2)
      })
    })

    it('sends a name set back', async () => {
      const { person, dialog } = await afterLosing('/staff/u-2/account', 502, typed('Name', 'Mo'))

      await typed('Name', max.name)(dialog)
      await save(person, dialog)
      await untilClosed()

      expect(sent('PATCH', '/staff/u-2/account')).toEqual([{ name: 'Mo' }, { name: max.name }])
    })

    it('sends a name set back only once, where the role behind it fails', async () => {
      const { person, dialog } = await afterLosing('/staff/u-2/account', 502, typed('Name', 'Mo'))

      server.answer('PATCH', '/staff/u-2', { message: 'Gerade nicht.' }, 502)
      await typed('Name', max.name)(dialog)
      await person.click(within(dialog).getByRole('radio', { name: 'Leitung' }))
      await save(person, dialog)
      expect(await within(dialog).findByText('Gerade nicht.')).toBeTruthy()
      server.answer('PATCH', '/staff/u-2', {})
      await save(person, dialog)
      await untilClosed()

      expect(sent('PATCH', '/staff/u-2/account')).toEqual([{ name: 'Mo' }, { name: max.name }])
      expect(sent('PATCH', '/staff/u-2')).toHaveLength(2)
    })

    it('sends nothing set back where the server refused it', async () => {
      const { person, dialog } = await afterLosing('/staff/u-2/account', 409, typed('Name', 'Mo'))

      await typed('Name', max.name)(dialog)
      await save(person, dialog)
      await untilClosed()

      expect(sent('PATCH', '/staff/u-2/account')).toEqual([{ name: 'Mo' }])
    })

    it('leaves an account that is not corrected from here, so that a role goes out (409)', async () => {
      const { person, dialog } = await afterLosing('/staff/u-2/account', 502, typed('Name', 'Mo'))

      server.answer('PATCH', '/staff/u-2/account', { message: 'Nicht von hier.' }, 409)
      server.answer('PATCH', '/staff/u-2', {})
      await typed('Name', max.name)(dialog)
      await person.click(within(dialog).getByRole('radio', { name: 'Leitung' }))
      await save(person, dialog)
      expect(await within(dialog).findByText('Nicht von hier.')).toBeTruthy()
      expect(sent('PATCH', '/staff/u-2')).toEqual([])
      await save(person, dialog)
      await untilClosed()

      expect(sent('PATCH', '/staff/u-2/account')).toHaveLength(2)
      expect(sent('PATCH', '/staff/u-2')).toMatchObject([{ roles: ['lead'] }])
    })

    it('still takes back an address after another one was refused as taken (409)', async () => {
      const { person, dialog } = await afterLosing(
        '/staff/u-2/account',
        502,
        typed('E-Mail', 'm.neu@nord.example.de'),
      )

      server.answer('PATCH', '/staff/u-2/account', { message: 'Schon vergeben.' }, 409)
      await typed('E-Mail', 'mo@nord.example.de')(dialog)
      await save(person, dialog)
      expect(await within(dialog).findByText('Schon vergeben.')).toBeTruthy()
      server.answer('PATCH', '/staff/u-2/account', {})
      server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
      await typed('E-Mail', max.email)(dialog)
      await save(person, dialog)
      await untilClosed()

      expect(written().slice(-2)).toEqual([
        'DELETE /staff/u-2/account/address',
        'PATCH /staff/u-2/account',
      ])
    })

    it('takes back an address whose answer got lost, and which the list says is waiting', async () => {
      const { person, dialog } = await afterLosing('/staff/u-2/account', 502, async (shown) => {
        await typed('E-Mail', 'm.neu@nord.example.de')(shown)
        server.answer('GET', '/staff', [
          lea,
          {
            ...max,
            pendingEmail: 'M.neu@nord.example.de',
            pendingUntil: '2026-10-31T09:14:00.000Z',
          },
        ])
      })

      await within(dialog).findByText('M.neu@nord.example.de')
      server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
      await typed('E-Mail', max.email)(dialog)
      await save(person, dialog)
      await untilClosed()

      expect(written().slice(-2)).toEqual([
        'DELETE /staff/u-2/account/address',
        'PATCH /staff/u-2/account',
      ])
    })

    it('sends a role alone once the list has said the name that was asked for', async () => {
      const { person, dialog } = await afterLosing('/staff/u-2/account', 502, typed('Name', 'Mo'))

      for (const name of ['Mo', 'Mia']) {
        server.answer('GET', '/staff', [lea, { ...max, name }])
        focusManager.setFocused(false)
        focusManager.setFocused(true)
        await waitFor(() => {
          expect(within(dialog).getByLabelText<HTMLInputElement>('Name').value).toBe(name)
          expect(within(accountsTable()).getByText(name)).toBeTruthy()
        })
      }

      server.answer('PATCH', '/staff/u-2', {})
      await person.click(within(dialog).getByRole('radio', { name: 'Leitung' }))
      await save(person, dialog)
      await untilClosed()

      // The one whose answer got lost, and no other after it.
      expect(sent('PATCH', '/staff/u-2/account')).toEqual([{ name: 'Mo' }])
      expect(sent('PATCH', '/staff/u-2')).toHaveLength(1)
    })

    it('says no longer that an address waits which it took back, where the rest is refused', async () => {
      const waiting = {
        ...max,
        pendingEmail: 'm.neu@nord.example.de',
        pendingUntil: '2026-10-31T09:14:00.000Z',
      }

      const { person, dialog } = await afterLosing('/staff/u-2/account', 502, async (shown) => {
        await typed('E-Mail', 'm.neu@nord.example.de')(shown)
        server.answer('GET', '/staff', [lea, waiting])
      })

      await within(dialog).findByText('m.neu@nord.example.de')
      server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
      server.answer('PATCH', '/staff/u-2/account', { message: 'So nicht.' }, 400)
      await typed('E-Mail', max.email)(dialog)

      const reached = globalThis.fetch

      vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
        const answer = await reached(path, init)

        if (init?.method === 'DELETE') {
          server.answer('GET', '/staff', [lea, max])
        }

        return answer
      })
      await save(person, dialog)
      expect(await within(dialog).findByText('So nicht.')).toBeTruthy()
      await waitFor(() => {
        expect(within(dialog).queryByText('m.neu@nord.example.de')).toBeNull()
      })
    })

    it('leaves an address refused here that somebody else entered after it', async () => {
      const { person, dialog } = await afterLosing(
        '/staff/u-2/account',
        502,
        typed('E-Mail', 'm.neu@nord.example.de'),
      )

      server.answer('PATCH', '/staff/u-2/account', { message: 'Schon vergeben.' }, 409)
      await typed('E-Mail', 'mo@nord.example.de')(dialog)
      await save(person, dialog)
      expect(await within(dialog).findByText('Schon vergeben.')).toBeTruthy()
      server.answer('GET', '/staff', [
        lea,
        {
          ...max,
          pendingEmail: 'mo@nord.example.de',
          pendingUntil: '2026-10-31T09:14:00.000Z',
        },
      ])
      focusManager.setFocused(false)
      focusManager.setFocused(true)
      await within(dialog).findByText('mo@nord.example.de')
      server.answer('PATCH', '/staff/u-2/account', {})
      server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
      await typed('E-Mail', max.email)(dialog)
      await save(person, dialog)
      await untilClosed()

      // The server takes back one of these, and leaves any other one.
      expect(sent('DELETE', '/staff/u-2/account/address')).toEqual([
        { addresses: ['m.neu@nord.example.de'] },
      ])
    })

    it('sends a last day set back that has passed once, and a role without it then', async () => {
      server.answer('GET', '/staff', [lea, { ...max, lastDay: '2020-01-31' }])

      const { person, dialog } = await afterLosing(
        '/staff/u-2',
        502,
        typed(/^Letzter Tag/, '2999-10-31'),
      )

      server.answer('PATCH', '/staff/u-2', { message: 'Der letzte Tag ist schon vorbei.' }, 400)
      await typed(/^Letzter Tag/, '2020-01-31')(dialog)
      await person.click(within(dialog).getByRole('radio', { name: 'Leitung' }))
      await save(person, dialog)
      expect(await within(dialog).findByText('Der letzte Tag ist schon vorbei.')).toBeTruthy()
      server.answer('PATCH', '/staff/u-2', {})
      await save(person, dialog)
      await untilClosed()

      const bodies = sent('PATCH', '/staff/u-2')

      expect(bodies).toHaveLength(3)
      expect(bodies[1]).toMatchObject({ lastDay: '2020-01-31', roles: ['lead'] })
      expect(bodies[2]).toMatchObject({ roles: ['lead'] })
      expect(bodies[2]).not.toHaveProperty('lastDay')
    })

    it.each([
      [200, 'the one given up', 'm.neu@nord.example.de'],
      [502, 'the one given up', 'm.neu@nord.example.de'],
      [200, 'another one', 'm.erste@nord.example.de'],
      [502, 'another one', 'm.erste@nord.example.de'],
    ])(
      'after a %i, discarding %s leaves only what was asked for of another one',
      async (status, _, waits) => {
        server.answer('GET', '/staff', [
          lea,
          { ...max, pendingEmail: waits, pendingUntil: '2026-10-31T09:14:00.000Z' },
        ])
        server.answer('PATCH', '/staff/u-2', null, 502)

        const change = async (dialog: HTMLElement) => {
          await typed('E-Mail', 'm.neu@nord.example.de')(dialog)
          await userEvent.click(within(dialog).getByRole('radio', { name: 'Leitung' }))
        }
        const { person, dialog } = await (status === 200
          ? (server.answer('PATCH', '/staff/u-2/account', {}),
            afterLosing('/staff/u-2', 502, change))
          : afterLosing('/staff/u-2/account', status, change))

        server.answer('PATCH', '/staff/u-2', {})
        server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
        await typed('E-Mail', max.email)(dialog)
        await person.click(within(dialog).getByRole('button', { name: 'Verwerfen' }))
        await waitFor(() => {
          expect(sent('DELETE', '/staff/u-2/account/address')).toEqual([{ addresses: [waits] }])
        })
        await waitFor(() => {
          expect(
            within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Speichern' }).disabled,
          ).toBe(false)
        })
        await save(person, dialog)
        await untilClosed()
        // Its own one may wait all the same, and is taken back with the save.
        expect(sent('DELETE', '/staff/u-2/account/address')).toEqual([
          { addresses: [waits] },
          ...(waits === 'm.neu@nord.example.de' ? [] : [{ addresses: ['m.neu@nord.example.de'] }]),
        ])
      },
    )

    it('takes back an address set back, which may wait for its link by now', async () => {
      const { person, dialog } = await afterLosing(
        '/staff/u-2/account',
        502,
        typed('E-Mail', 'm.neu@nord.example.de'),
      )

      server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
      // The server takes an address whichever way its letters are written.
      await typed('E-Mail', 'Max@nord.example.de')(dialog)
      await save(person, dialog)
      await untilClosed()

      expect(written()).toEqual([
        'PATCH /staff/u-2/account',
        'DELETE /staff/u-2/account/address',
        'PATCH /staff/u-2/account',
      ])
      expect(sent('PATCH', '/staff/u-2/account')[1]).toEqual({
        email: 'Max@nord.example.de',
      })
    })

    describe('to the role, after the account was corrected', () => {
      /** Max in the dialog after `change`, which was taken, and a role whose answer got lost. */
      async function afterLosingTheRole(change: (dialog: HTMLElement) => Promise<void>) {
        server.answer('PATCH', '/staff/u-2/account', {})

        return afterLosing('/staff/u-2', 502, async (dialog) => {
          await change(dialog)
          await userEvent.click(within(dialog).getByRole('radio', { name: 'Leitung' }))
        })
      }

      it('sends its address again that is still in the field once the one of a colleague is discarded', async () => {
        const { person, dialog } = await afterLosingTheRole(
          typed('E-Mail', 'm.neu@nord.example.de'),
        )

        server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
        await untilWaits(dialog, 'm.kollege@nord.example.de')
        server.answer('GET', '/staff', [lea, max])
        await person.click(within(dialog).getByRole('button', { name: 'Verwerfen' }))
        await waitFor(() => {
          expect(within(dialog).queryByText('m.kollege@nord.example.de')).toBeNull()
        })
        await save(person, dialog)
        await untilClosed()

        expect(sent('PATCH', '/staff/u-2/account')).toEqual([
          { email: 'm.neu@nord.example.de' },
          { email: 'm.neu@nord.example.de' },
        ])
      })

      it('sends a name typed in again that a colleague set back since', async () => {
        const { person, dialog } = await afterLosingTheRole(typed('Name', 'Mo'))

        await typed('Name', max.name)(dialog)
        await typed('Name', 'Mo')(dialog)
        await save(person, dialog)
        await untilClosed()

        expect(sent('PATCH', '/staff/u-2/account')).toEqual([{ name: 'Mo' }, { name: 'Mo' }])
      })

      it('takes back an address set back, which waits for its link', async () => {
        const { person, dialog } = await afterLosingTheRole(
          typed('E-Mail', 'm.neu@nord.example.de'),
        )

        server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
        await typed('E-Mail', max.email)(dialog)
        await save(person, dialog)
        await untilClosed()

        expect(written()).toEqual([
          'PATCH /staff/u-2/account',
          'PATCH /staff/u-2',
          'DELETE /staff/u-2/account/address',
          'PATCH /staff/u-2/account',
          'PATCH /staff/u-2',
        ])
      })

      /** The dialog once the list says which address waits for its link. */
      async function untilWaits(dialog: HTMLElement, pendingEmail: string) {
        server.answer('GET', '/staff', [
          lea,
          { ...max, pendingEmail, pendingUntil: '2026-10-31T09:14:00.000Z' },
        ])
        focusManager.setFocused(false)
        focusManager.setFocused(true)
        await within(dialog).findByText(pendingEmail)
      }

      const discarded = () => written().filter((each) => each.startsWith('DELETE'))

      it('follows the address confirmed by then where it is discarded too late', async () => {
        const { person, dialog } = await afterLosingTheRole(
          typed('E-Mail', 'm.neu@nord.example.de'),
        )

        server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
        await untilWaits(dialog, 'm.neu@nord.example.de')
        server.answer('GET', '/staff', [lea, { ...max, email: 'm.neu@nord.example.de' }])
        await person.click(within(dialog).getByRole('button', { name: 'Verwerfen' }))
        await waitFor(() => {
          expect(within(dialog).queryByRole('button', { name: 'Verwerfen' })).toBeNull()
          expect(within(dialog).getByLabelText<HTMLInputElement>('E-Mail').value).toBe(
            'm.neu@nord.example.de',
          )
        })
        await save(person, dialog)
        await untilClosed()

        expect(sent('PATCH', '/staff/u-2/account')).toEqual([{ email: 'm.neu@nord.example.de' }])
      })

      it.each([
        ['a name alone', 'Name', 'Mo', { name: 'Mo' }],
        ['a role', 'E-Mail', max.email, undefined],
      ])(
        'takes back no address of a colleague with %s, once its own was taken back',
        async (_, label, value, corrected) => {
          const { person, dialog } = await afterLosingTheRole(
            typed('E-Mail', 'm.neu@nord.example.de'),
          )

          server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
          server.answer('PATCH', '/staff/u-2', { message: 'Gerade nicht.' }, 409)
          await typed('E-Mail', max.email)(dialog)
          await save(person, dialog)
          await within(dialog).findByText('Gerade nicht.')
          server.answer('PATCH', '/staff/u-2', {})
          await untilWaits(dialog, 'mia@nord.example.de')
          await typed(label, value)(dialog)
          await save(person, dialog)
          await untilClosed()

          expect(sent('PATCH', '/staff/u-2/account')[2]).toEqual(corrected)
          expect(discarded()).toHaveLength(1)
        },
      )

      it('takes back nothing with a name alone either, before the list says what waits', async () => {
        const { person, dialog } = await afterLosingTheRole(
          typed('E-Mail', 'm.neu@nord.example.de'),
        )

        server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
        server.answer('PATCH', '/staff/u-2', { message: 'Gerade nicht.' }, 409)
        await typed('E-Mail', max.email)(dialog)
        await save(person, dialog)
        await within(dialog).findByText('Gerade nicht.')
        server.answer('PATCH', '/staff/u-2', {})
        await typed('Name', 'Mo')(dialog)
        await save(person, dialog)
        await untilClosed()

        expect(discarded()).toHaveLength(1)
      })

      it('takes back no address of a colleague that replaced its own', async () => {
        const { person, dialog } = await afterLosingTheRole(
          typed('E-Mail', 'm.neu@nord.example.de'),
        )

        server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
        await typed('E-Mail', max.email)(dialog)
        await untilWaits(dialog, 'mia@nord.example.de')
        await save(person, dialog)
        await untilClosed()

        // The server leaves one that is none of these.
        expect(sent('DELETE', '/staff/u-2/account/address')).toEqual([
          { addresses: ['m.neu@nord.example.de'] },
        ])
      })

      it('takes back its own address that the list says waits', async () => {
        const { person, dialog } = await afterLosingTheRole(
          typed('E-Mail', 'M.Neu@nord.example.de'),
        )

        server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
        await untilWaits(dialog, 'm.neu@nord.example.de')
        await typed('E-Mail', max.email)(dialog)
        await save(person, dialog)
        await untilClosed()

        expect(discarded()).toHaveLength(1)
      })

      it.each([
        ['with the address set back before', max.email, []],
        ['with the address left in the field', null, []],
        ['and asks for another one typed in by then', 'm.zwei@nord.example.de', ['m.zwei']],
      ])('asks no more for what was discarded with its button, %s', async (_, into, more) => {
        const { person, dialog } = await afterLosingTheRole(
          typed('E-Mail', 'm.neu@nord.example.de'),
        )

        server.answer('DELETE', '/staff/u-2/account/address', { userId: 'u-2' })
        await untilWaits(dialog, 'm.neu@nord.example.de')

        if (into !== null) {
          await typed('E-Mail', into)(dialog)
        }

        server.answer('GET', '/staff', [lea, max])
        await person.click(within(dialog).getByRole('button', { name: 'Verwerfen' }))
        await waitFor(() => {
          expect(within(dialog).queryByText('m.neu@nord.example.de')).toBeNull()
        })
        await save(person, dialog)
        await untilClosed()

        expect(discarded()).toHaveLength(1)
        expect(sent('PATCH', '/staff/u-2/account')).toEqual(
          ['m.neu', ...more].map((each) => ({ email: `${each}@nord.example.de` })),
        )
      })

      it.each([
        ['name', 'Name', 'Mo', 'Mia'],
        ['email', 'E-Mail', 'm.neu@nord.example.de', 'mia@nord.example.de'],
      ] as const)(
        'sends no %s with the role that somebody else set after the list said this one',
        async (field, label, own, later) => {
          const { person, dialog } = await afterLosingTheRole(typed(label, own))
          const reads = async (value: string) => {
            server.answer('GET', '/staff', [lea, { ...max, [field]: value }])
            focusManager.setFocused(false)
            focusManager.setFocused(true)
            await waitFor(() => {
              expect(within(dialog).getByLabelText<HTMLInputElement>(label).value).toBe(value)
              expect(within(accountsTable()).getByText(value)).toBeTruthy()
            })
          }

          await reads(own)
          await reads(later)
          await save(person, dialog)
          await untilClosed()
          expect(sent('PATCH', '/staff/u-2/account')).toEqual([{ [field]: own }])
          expect(sent('PATCH', '/staff/u-2')).toHaveLength(2)
        },
      )

      it('sends a name set back, also where the list does not say the new one', async () => {
        const { person, dialog } = await afterLosingTheRole(typed('Name', 'Mo'))

        await typed('Name', max.name)(dialog)
        await save(person, dialog)
        await untilClosed()

        expect(sent('PATCH', '/staff/u-2/account')).toEqual([{ name: 'Mo' }, { name: max.name }])
      })

      it('leaves the account where it is not corrected from here any more (409)', async () => {
        const { person, dialog } = await afterLosingTheRole(typed('Name', 'Mo'))

        server.answer('PATCH', '/staff/u-2/account', { message: 'Nicht von hier.' }, 409)
        await typed('Name', max.name)(dialog)
        await save(person, dialog)
        expect(await within(dialog).findByText('Nicht von hier.')).toBeTruthy()
        await save(person, dialog)
        await untilClosed()

        expect(sent('PATCH', '/staff/u-2/account')).toHaveLength(2)
        expect(sent('PATCH', '/staff/u-2')).toHaveLength(2)
      })
    })

    it('sends a last day set back, and not once more after the answer', async () => {
      const { person, dialog } = await afterLosing(
        '/staff/u-2',
        502,
        typed(/^Letzter Tag/, '2999-10-31'),
      )

      await person.clear(within(dialog).getByLabelText(/^Letzter Tag/))
      await save(person, dialog)
      await untilClosed()

      expect(sent('PATCH', '/staff/u-2')).toMatchObject([
        { lastDay: '2999-10-31' },
        { lastDay: null },
      ])
    })

    it('sends a role set back', async () => {
      const { person, dialog } = await afterLosing('/staff/u-2', 502, async (shown) => {
        await userEvent.click(within(shown).getByRole('radio', { name: 'Leitung' }))
      })

      await person.click(within(dialog).getByRole('radio', { name: 'Mitglied' }))
      await save(person, dialog)
      await untilClosed()

      expect(sent('PATCH', '/staff/u-2')).toMatchObject([
        { roles: ['lead'] },
        { roles: ['member'] },
      ])
    })

    it('reads the accounts again, as the change may stand there', async () => {
      const { dialog } = await afterLosing('/staff/u-2/account', 502, async (shown) => {
        await typed('E-Mail', 'm.neu@nord.example.de')(shown)
        server.answer('GET', '/staff', [
          lea,
          {
            ...max,
            pendingEmail: 'm.neu@nord.example.de',
            pendingUntil: '2026-10-31T09:14:00.000Z',
          },
        ])
      })

      expect((await within(dialog).findByText('m.neu@nord.example.de')).tagName).toBe('STRONG')
    })
  })

  it('sends a new role as the one role, with what the application keeps beside it', async () => {
    server.answer('PATCH', '/staff/u-2', {})

    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    await person.click(within(dialog).getByRole('radio', { name: 'Gast' }))
    await save(person, dialog)
    await untilClosed()

    expect(written()).toEqual(['PATCH /staff/u-2'])
    expect(sent('PATCH', '/staff/u-2')).toEqual([
      { roles: ['guest'], additions: { shelf: 'A3', for: 'guest' } },
    ])
    expect(refreshed).toBeGreaterThan(0)
  })

  it('sends what the application keeps with the role as it is held, where only that changed', async () => {
    server.answer('PATCH', '/staff/u-2', {})

    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    await person.clear(within(dialog).getByLabelText('Regalname'))
    await person.type(within(dialog).getByLabelText('Regalname'), 'B7')
    await save(person, dialog)
    await untilClosed()

    expect(sent('PATCH', '/staff/u-2')).toEqual([
      { roles: ['member'], additions: { shelf: 'B7', for: 'member' } },
    ])
  })

  it('corrects the account first, and then gives the role', async () => {
    server.answer('PATCH', '/staff/u-2/account', {})
    server.answer('PATCH', '/staff/u-2', {})

    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    await person.clear(within(dialog).getByLabelText('Name'))
    await person.type(within(dialog).getByLabelText('Name'), 'Max Mittler')
    await person.click(within(dialog).getByRole('radio', { name: 'Gast' }))
    await save(person, dialog)
    await untilClosed()

    expect(written()).toEqual(['PATCH /staff/u-2/account', 'PATCH /staff/u-2'])
  })

  /**
   * The fence of the route (`correctAccount` on the server): an account that
   * is not this tenant's alone is corrected by the person and nobody else.
   * Refused there, nothing else of the dialog is saved, or somebody would
   * read "nicht gespeichert" under a role that changed all the same.
   */
  it('gives no role where the account was refused, and says why in the words of the server', async () => {
    server.answer(
      'PATCH',
      '/staff/u-2/account',
      { message: 'Dieses Konto arbeitet auch für einen anderen Mandanten.' },
      409,
    )
    server.answer('PATCH', '/staff/u-2', {})

    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    await person.clear(within(dialog).getByLabelText('Name'))
    await person.type(within(dialog).getByLabelText('Name'), 'Max Mittler')
    await person.click(within(dialog).getByRole('radio', { name: 'Gast' }))
    await save(person, dialog)

    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Dieses Konto arbeitet auch für einen anderen Mandanten.',
    )
    expect(written()).toEqual(['PATCH /staff/u-2/account'])
    expect(screen.getByRole('dialog', { name: 'Zugang bearbeiten' })).toBeTruthy()
  })

  it('says why the role could not be given, in the words of the server, and stays open', async () => {
    server.answer('PATCH', '/staff/u-2', { message: 'Diese Rolle gibt es hier nicht.' }, 422)

    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    await person.click(within(dialog).getByRole('radio', { name: 'Gast' }))
    await save(person, dialog)

    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Diese Rolle gibt es hier nicht.',
    )
    expect(isPicked(dialog, 'Gast')).toBe(true)
  })

  it('keeps every role of a membership with several, until one is picked', async () => {
    server.answer('GET', '/staff', [lea, { ...max, roles: ['member', 'guest', 'ghost'] }])
    server.answer('PATCH', '/staff/u-2', {})

    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    // A key the tenant has no role for stands in the row and is left out of a
    // change: the server would refuse one that carried it along.
    expect(rowOf('Max Mitglied').textContent).toContain('Mitglied, Gast, ghost')
    // Several roles are none of the cards.
    expect(
      within(dialog)
        .getAllByRole('radio')
        .map((radio) => (radio as HTMLInputElement).checked),
    ).toEqual([false, false, false])

    await person.clear(within(dialog).getByLabelText('Regalname'))
    await person.type(within(dialog).getByLabelText('Regalname'), 'B7')
    await save(person, dialog)
    await untilClosed()

    expect(sent('PATCH', '/staff/u-2')).toEqual([
      { roles: ['member', 'guest'], additions: { shelf: 'B7', for: 'member' } },
    ])
  })

  it('leaves one role of several once it is picked', async () => {
    server.answer('GET', '/staff', [lea, { ...max, roles: ['member', 'guest'] }])
    server.answer('PATCH', '/staff/u-2', {})

    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    await person.click(within(dialog).getByRole('radio', { name: 'Mitglied' }))
    await save(person, dialog)
    await untilClosed()

    expect(sent('PATCH', '/staff/u-2')).toEqual([
      { roles: ['member'], additions: { shelf: 'A3', for: 'member' } },
    ])
  })

  it('warns of the second factor for somebody who has none, and not for somebody who has', async () => {
    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)

    await person.click(within(dialog).getByRole('radio', { name: 'Leitung' }))
    expect(within(dialog).getByText(/zweiter Faktor Pflicht/)).toBeTruthy()

    await person.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
    await untilClosed()
    await person.click(screen.getByRole('button', { name: 'Lea Leitung bearbeiten' }))

    const own = await screen.findByRole('dialog', { name: 'Zugang bearbeiten' })

    expect(isPicked(own, 'Leitung')).toBe(true)
    expect(within(own).queryByText(/zweiter Faktor Pflicht/)).toBeNull()
  })

  it('lists the devices by the names the application gives its entries, and signs one out only after asking', async () => {
    server.answer('GET', '/staff/u-2/devices', devices)
    server.answer('DELETE', '/staff/u-2/devices/s-2', {})

    staffScreen()

    const person = userEvent.setup()
    const dialog = await accessOfMax(person)
    const list = await within(dialog).findByRole('list', {
      name: 'Wo Max Mitglied im Mandanten angemeldet ist',
    })

    expect(list.textContent).toContain('Schreibtisch, 12 Stunden')
    expect(list.textContent).toContain('Unterwegs, 30 Tage')

    await person.click(within(list).getByRole('button', { name: 'Chrome auf Android abmelden' }))
    expect(written()).toEqual([])

    // Escape answers the question and leaves the dialog under it.
    await person.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Zugang bearbeiten' })).toBeTruthy()

    await person.click(within(list).getByRole('button', { name: 'Chrome auf Android abmelden' }))

    const asking = await screen.findByRole('alertdialog', { name: 'Gerät abmelden?' })

    await person.click(within(asking).getByRole('button', { name: 'Abmelden' }))

    await waitFor(() => {
      expect(written()).toEqual(['DELETE /staff/u-2/devices/s-2'])
    })
    // Signing a device out saves nothing of the dialog and does not close it.
    expect(screen.getByRole('dialog', { name: 'Zugang bearbeiten' })).toBeTruthy()
  })

  it('says in the words of the application where somebody is signed in nowhere', async () => {
    staffScreen()

    const dialog = await accessOfMax(userEvent.setup())

    expect(
      await within(dialog).findByText(
        'Im Mandanten ist gerade kein Gerät dieser Person angemeldet.',
      ),
    ).toBeTruthy()
  })
})

describe('the accounts on a phone', () => {
  it('are a box per person with the role, what the application keeps, the state and what can be done', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    staffScreen()

    const accounts = await screen.findByRole('list', { name: 'Konten des Mandanten' })
    const box = within(accounts).getByText('Max Mitglied').closest('li') as HTMLElement

    expect(screen.queryByRole('table')).toBeNull()
    expect(box.textContent).toContain('max@nord.example.de')
    expect(box.textContent).toContain('Regal: A3')
    expect(box.textContent).toContain('Aktiv, noch nie angemeldet')
    expect(await within(box).findByRole('button', { name: 'Max Mitglied bearbeiten' })).toBeTruthy()
    expect(within(box).getByRole('button', { name: 'Max Mitglied sperren' })).toBeTruthy()
  })
})
