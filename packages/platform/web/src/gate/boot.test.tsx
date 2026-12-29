import 'fake-indexeddb/auto'

import {
  type Operation,
  type OperationReceipt,
  type TenantId,
  unattendedHeader,
  workingAsHeader,
} from '@opengewerk/platform-domain'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useLayoutEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DeviceStart, InterfaceApplication } from '../application.js'
import type { Entry } from '../components/surface.js'
import { InProbe, probeApplication, probeRules } from '../probe-application.js'
import { attendedFor } from '../sync/attended.js'
import { deviceIdentity } from '../session/device.js'
import { useRight } from '../session/queries.js'
import {
  forgetSignIn,
  keptTenantsKey,
  rememberAccount,
  rememberTenants,
  rememberedAccount,
  rememberedTenants,
} from '../session/remembered.js'
import { currentAccount } from '../session/session.js'
import type { TenantChoice } from '../session/session.js'
import { useWho } from '../session/who.js'
import { SyncClient } from '../sync/client.js'
import { text } from '../sync/fields.js'
import { useRecords, useSyncStatus } from '../sync/provider.js'
import { openLocalStore } from '../sync/store.js'
import { workingInHeaders } from '../sync/transport.js'
import { Boot } from './boot.js'

/**
 * The start of an application, with a network and without one (#123).
 *
 * The tests of the offline layer start the sync client directly and go past
 * `Boot`, which is how a device that could not open offline passed all of
 * them: the store only opened after the server had named the tenant, and
 * without a network it never did. These start where a phone in a basement
 * starts.
 *
 * The application behind the gate belongs to nobody (ADR 0010): its notes
 * are records no application has, its rights are names no application gives,
 * and what the gate says of a tenant it says in that application's words.
 */

const account = {
  userId: 'u-1',
  email: 'mitglied@nord.example.de',
  name: 'Mia Mitglied',
  twoFactorEnabled: false,
  signInMethod: 'password' as const,
  secondFactor: false,
}

/** A tenant as `/auth/tenants` answers it, with whatever the test says about it. */
function aTenant(over: Partial<Omit<TenantChoice, 'id'>> & { readonly id: string }): TenantChoice {
  return {
    name: 'Probewerk Nord',
    roles: ['member'],
    roleLabels: ['Mitglied'],
    rights: [],
    secondFactor: false,
    ...over,
    id: over.id as TenantId,
  }
}

let counter = 0

/**
 * A tenant whose notes are already on this device, from an earlier day with
 * a network, pulled for the account the tests sign in as.
 */
async function tenantOnTheDevice(): Promise<TenantId> {
  const tenantId = `offline${String((counter += 1))}` as TenantId
  const store = await openLocalStore(tenantId, account.userId)
  const quiet = {
    push: (_device: string, operations: readonly Operation[]) =>
      Promise.resolve(
        operations.map((operation): OperationReceipt => ({
          operationId: operation.id,
          outcome: 'applied',
          reason: null,
          fields: [],
        })),
      ),
    pull: () =>
      Promise.resolve({
        changes: [
          {
            entity: 'notes',
            rows: [{ id: 'n-1', text: 'Leiter im Flur vergessen', version: 1 }],
          },
        ],
        cursor: 1,
        hasMore: false,
      }),
    conflicts: () => Promise.resolve([]),
    resolve: () => Promise.resolve(),
    patch: () => Promise.resolve(undefined),
    remove: () => Promise.resolve(undefined),
  }
  const client = await SyncClient.start({
    store,
    transport: quiet,
    writer: quiet,
    rules: probeRules,
    deviceId: 'device',
    entities: ['notes'],
    onSignedOut: () => {},
  })

  await client.synchronise()
  client.stop()

  return tenantId
}

function Notes() {
  const notes = useRecords('notes')
  // A screen asking after the account, with options of its own, as a list
  // once did: its retry put the question back to "not answered yet", and the
  // gate took the screen away again.
  useQuery({ queryKey: ['account'], queryFn: currentAccount, retry: 1 })
  // And one asking what the roles allow, as a screen does for everything it
  // offers (#184).
  const readsNotes = useRight('note.read')
  // The tenant by name, as a header shows it once the list of memberships
  // has arrived. Until then nobody may do anything, so a test about
  // something hidden waits for this first.
  const { tenant } = useWho()
  // What the strip over every screen would say.
  const { trouble } = useSyncStatus()

  return (
    <>
      <ul>
        {notes.map((note) => (
          <li key={String(note['id'])}>{text(note, 'text')}</li>
        ))}
      </ul>
      <p>{readsNotes ? 'Notizen lesbar' : 'Notizen nicht lesbar'}</p>
      {tenant ? <p>Arbeitet bei {tenant}</p> : null}
      {trouble ? <p>{trouble}</p> : null}
    </>
  )
}

function start(
  options: {
    readonly entry?: Entry
    readonly application?: InterfaceApplication
    readonly queries?: QueryClient
  } = {},
) {
  return render(
    <QueryClientProvider client={options.queries ?? new QueryClient()}>
      <InProbe application={options.application}>
        <Boot entry={options.entry ?? 'site'}>
          <Notes />
        </Boot>
      </InProbe>
    </QueryClientProvider>,
  )
}

/** A network that is not there: every request fails before any answer. */
function noNetwork() {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
}

interface Answer {
  readonly status: number
  readonly body: unknown
}

/** Every path the server of a test was asked, in order. */
let asked: string[] = []

/** A server that answers each path with what the test says, and 200 with nothing otherwise. */
function serverAnswers(answer: (path: string) => unknown) {
  asked = []

  vi.stubGlobal('fetch', (path: string) => {
    asked.push(path)

    const found = answer(path)
    const { status, body } =
      typeof found === 'object' && found !== null && 'status' in found && 'body' in found
        ? (found as Answer)
        : { status: 200, body: found }

    if (body === 'never') {
      return new Promise(() => {})
    }

    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    )
  })
}

/**
 * What `/api/auth/get-session` answers for somebody signed in, in a tenant or
 * in none yet, by default with the password alone and without the app.
 */
function session(
  tenantId: string | null,
  { signInMethod = 'password', secondFactor = false, twoFactorEnabled = false } = {},
) {
  return {
    user: { id: account.userId, email: account.email, name: account.name, twoFactorEnabled },
    session: { activeTenantId: tenantId, signInMethod, secondFactor },
  }
}

beforeEach(() => {
  forgetSignIn()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  globalThis.history.replaceState(null, '', '/')
})

describe('starting without a network', () => {
  it('opens the tenant it was last signed in to, with what the device holds', async () => {
    const tenantId = await tenantOnTheDevice()

    rememberAccount({ ...account, tenantId })
    noNetwork()
    start()

    expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Anmelden' })).toBeNull()

    // And it stays open, although the screens inside keep asking.
    await new Promise((resolve) => setTimeout(resolve, 2_500))
    expect(screen.getByText('Leiter im Flur vergessen')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Einen Moment' })).toBeNull()
  })

  it('shows what the rights kept from the last start allow', async () => {
    const tenantId = await tenantOnTheDevice()

    rememberAccount({ ...account, tenantId })
    rememberTenants([aTenant({ id: tenantId, rights: ['note.read'] })])
    noNetwork()
    start()

    expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
    expect(await screen.findByText('Notizen lesbar')).toBeTruthy()
  })

  /**
   * The rights and not the name of a role (ADR 0010): a tenant can change
   * what a role may do, and what was kept is what the server resolved from
   * its rows. A role that sounds as if it could, in a tenant that took the
   * right away, shows nothing; a role nobody has heard of, in a tenant that
   * gave it the right, shows it.
   */
  it.each([
    [['lead'], [], 'Notizen nicht lesbar'],
    [['scribe'], ['note.read'], 'Notizen lesbar'],
  ] as const)(
    'goes by the rights kept, not by what a role is called (%j with %j)',
    async (roles, rights, shown) => {
      const tenantId = await tenantOnTheDevice()

      rememberAccount({ ...account, tenantId })
      rememberTenants([aTenant({ id: tenantId, roles, rights })])
      noNetwork()
      start()

      expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
      // Once the kept list has arrived, and not before: until then every
      // screen shows what nobody may do.
      expect(await screen.findByText('Arbeitet bei Probewerk Nord')).toBeTruthy()
      expect(screen.getByText(shown)).toBeTruthy()
    },
  )

  it('shows nothing that needs a right, when nothing was kept for this tenant', async () => {
    const tenantId = await tenantOnTheDevice()

    rememberAccount({ ...account, tenantId })
    rememberTenants([aTenant({ id: 'elsewhere', name: 'Anderswo', rights: ['note.read'] })])
    noNetwork()
    start()

    expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
    expect(screen.getByText('Notizen nicht lesbar')).toBeTruthy()
  })

  it('says it needs a network once, when nobody was ever signed in on this device', async () => {
    noNetwork()
    start()

    expect(await screen.findByRole('heading', { name: 'Keine Verbindung' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Anmelden' })).toBeNull()
  })
})

describe('starting with a network', () => {
  it('asks for a sign in when the server says nobody is, and forgets what it kept', async () => {
    rememberAccount({ ...account, tenantId: 'somewhere' as TenantId })
    rememberTenants([aTenant({ id: 'somewhere', name: 'Irgendwo', rights: ['note.read'] })])
    serverAnswers((path) => (path === '/setup' ? { needed: false } : null))
    start()

    expect(await screen.findByRole('heading', { name: 'Anmelden' })).toBeTruthy()
    await waitFor(() => {
      expect(rememberedAccount()).toBeNull()
    })
    // The rights went with the person, not only with the tenant.
    expect(globalThis.localStorage.getItem(keptTenantsKey)).toBeNull()
  })

  it('sets an instance up that has never been used, instead of asking for a sign in', async () => {
    serverAnswers((path) => (path === '/setup' ? { needed: true } : null))
    start()

    expect(await screen.findByRole('heading', { name: 'Einrichten' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Anmelden' })).toBeNull()
  })

  it('shows the version the server names in the foot of the sign in (#259)', async () => {
    serverAnswers((path) =>
      path === '/health'
        ? { status: 'bereit', database: true, version: '0.2.0' }
        : path === '/setup'
          ? { needed: false }
          : null,
    )
    start()

    expect(await screen.findByRole('heading', { name: 'Anmelden' })).toBeTruthy()
    // Under the brand at a desk, and under the card on a phone.
    expect(await screen.findAllByText('Probelizenz 1.0 · Version 0.2.0')).toHaveLength(2)
  })

  /**
   * The second factor is asked of the session, as the server asks it
   * (opengewerk-haustechnik#360). Somebody whose role asks for it goes on to
   * the choice after a sign in with the code or with a passkey (#167), and
   * after one with the password alone meets the second factor: the setup of
   * the app, or, where the account has it by now, a sign in again
   * (opengewerk/opengewerk#691, below).
   */
  it.each([
    ['the code', { secondFactor: true, twoFactorEnabled: true }, 'Mandant wählen'],
    ['a passkey', { secondFactor: true, signInMethod: 'passkey' }, 'Mandant wählen'],
    ['the password, the app set up since', { twoFactorEnabled: true }, 'Zweiter Faktor'],
    ['the password, without the app', {}, 'Zweiter Faktor'],
  ])(
    'sends somebody whose role asks for it after a sign in with %s to "%s"',
    async (_way, signedIn, heading) => {
      serverAnswers((path) =>
        path.endsWith('/get-session')
          ? session(null, signedIn)
          : path === '/auth/tenants'
            ? [
                aTenant({ id: 't-nord', roles: ['lead'], secondFactor: true }),
                aTenant({ id: 't-sued', name: 'Probewerk Süd' }),
              ]
            : null,
      )
      start()

      expect(await screen.findByRole('heading', { name: heading })).toBeTruthy()
    },
  )

  /**
   * An account that has the app, signed in with the password alone (#691):
   * the gate does not set the app up a second time, which better-auth
   * refuses, and the person would be stuck. It says that the sign in needs
   * the second factor and offers the way out. The same for an account with a
   * passkey, which sets up nothing from such a session (N6 of the security
   * audit). Without either, the setup.
   */
  it.each([
    ['has the app', { twoFactorEnabled: true }, [], true],
    ['has a passkey', {}, [{ id: 'p-1', name: 'Telefon' }], true],
    ['has neither', {}, [], false],
  ] as const)(
    'sends an account that %s, signed in without the second factor, to sign in again or to the setup',
    async (_has, signedIn, keys, again) => {
      serverAnswers((path) =>
        path.endsWith('/get-session')
          ? session(null, signedIn)
          : path === '/auth/tenants'
            ? [aTenant({ id: 't-nord', roles: ['lead'], secondFactor: true })]
            : path === '/auth/passkeys'
              ? keys
              : null,
      )
      start()

      expect(await screen.findByRole('heading', { name: 'Zweiter Faktor' })).toBeTruthy()
      expect(screen.queryByText(/Diese Anmeldung kam ohne ihn/) !== null).toBe(again)
      expect(screen.queryByRole('button', { name: 'Abmelden' }) !== null).toBe(again)
      expect(screen.queryByLabelText('Passwort') !== null).toBe(!again)
    },
  )

  /**
   * Which role asks for a second factor is said by the server, from the rows
   * of the tenant. The gate holds no list of its own: a role of any name that
   * asks for one leads to the setup, and one that sounds as if it should, in
   * a tenant that does not ask, goes on.
   */
  it.each([
    [['member'], true, 'Zweiter Faktor'],
    [['lead'], false, 'Mandant wählen'],
  ] as const)(
    'asks for the second factor where the tenant says so (%j, asked for: %j)',
    async (roles, secondFactor, heading) => {
      serverAnswers((path) =>
        path.endsWith('/get-session')
          ? session(null)
          : path === '/auth/tenants'
            ? [
                aTenant({ id: 't-nord', roles, secondFactor }),
                aTenant({ id: 't-sued', name: 'Probewerk Süd' }),
              ]
            : null,
      )
      start()

      expect(await screen.findByRole('heading', { name: heading })).toBeTruthy()
    },
  )

  /**
   * While the tenants of the account are on their way, and when they did not
   * arrive: both in the words of the application, which has the word for a
   * tenant, and the second with a way to ask again.
   */
  it('says that the tenants are being loaded, and when they did not arrive, with a way to ask again', async () => {
    let tenants: Answer = { status: 200, body: 'never' }

    serverAnswers((path) =>
      path.endsWith('/get-session') ? session(null) : path === '/auth/tenants' ? tenants : null,
    )
    const first = start()

    expect(await screen.findByText('Die Mandanten werden geladen.')).toBeTruthy()
    first.unmount()

    tenants = { status: 500, body: { statusCode: 500, message: 'Internal Server Error' } }
    start()

    expect(await screen.findByRole('heading', { name: 'Das ging nicht' })).toBeTruthy()
    expect(screen.getByText('Die Liste der Mandanten kam nicht an.')).toBeTruthy()

    tenants = {
      status: 200,
      body: [aTenant({ id: 't-nord' }), aTenant({ id: 't-sued', name: 'Probewerk Süd' })],
    }
    await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }))

    expect(await screen.findByRole('heading', { name: 'Mandant wählen' })).toBeTruthy()
  })

  it('keeps who is signed in, where and with which rights, for the next start without one', async () => {
    const tenantId = await tenantOnTheDevice()

    serverAnswers((path) =>
      path.endsWith('/get-session')
        ? session(tenantId)
        : path === '/auth/tenants'
          ? [aTenant({ id: tenantId, rights: ['note.read'] })]
          : path.startsWith('/sync/conflicts')
            ? []
            : { changes: [], cursor: 1, hasMore: false },
    )
    start()

    expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
    await waitFor(() => {
      expect(rememberedAccount()).toMatchObject({ userId: account.userId, tenantId })
    })
    await waitFor(() => {
      expect(rememberedTenants()).toEqual([aTenant({ id: tenantId, rights: ['note.read'] })])
    })
  })
})

describe('what a link in the address points at', () => {
  const invitation = 'a'.repeat(43)

  /**
   * Before the question who is signed in, and whatever its answer: somebody
   * who is signed in on this browser can be handed a link for somebody else,
   * and the screen has to be the one the link points at, not the screens of
   * whoever used the machine last.
   *
   * Looked at once the account has answered and the device behind the gate
   * has pulled, and not before. Until the account answers, a gate that
   * showed the link only to somebody not signed in shows it as well, and a
   * check made at that moment passes for it.
   */
  it.each([
    [`/einladung/${invitation}`, 'Willkommen bei Probewerk Süd'],
    ['/passwort/abcdefghijklmnopqrstuvwx', 'Passwort neu setzen'],
    ['/rechtliches', 'Rechtliches'],
  ])(
    'is shown instead of the screens of whoever is signed in on this browser (%s)',
    async (address, heading) => {
      const tenantId = await tenantOnTheDevice()

      serverAnswers((path) =>
        path.endsWith('/get-session')
          ? session(tenantId)
          : path === `/invitation/${invitation}`
            ? {
                state: 'open',
                company: 'Probewerk Süd',
                name: 'Nele Neu',
                email: 'neue@sued.example.de',
                expiresAt: '2026-10-09T08:00:00.000Z',
                knownAccount: false,
                roles: ['Mitglied'],
                beside: null,
              }
            : path === '/auth/tenants'
              ? [aTenant({ id: tenantId })]
              : path.startsWith('/sync/conflicts')
                ? []
                : { changes: [], cursor: 1, hasMore: false },
      )
      globalThis.history.replaceState(null, '', address)
      start()

      expect(await screen.findByRole('heading', { name: heading })).toBeTruthy()

      // The device of whoever is signed in has started behind the gate and
      // asked the server. Its screens would be on by now.
      await waitFor(() => {
        expect(asked.some((path) => path.startsWith('/sync?'))).toBe(true)
      })
      await new Promise((resolve) => setTimeout(resolve, 250))

      expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
      expect(screen.queryByText('Leiter im Flur vergessen')).toBeNull()
    },
  )
})

describe('a page of the application before the sign in (opengewerk-haustechnik#332)', () => {
  /** A probe that claims the shelves under `/r/`, and gives the sign in back where it is asked for. */
  const application = probeApplication({
    signedOutPage: (address) =>
      address.pathname.startsWith('/r/') && !address.searchParams.has('anmelden') ? (
        <h1>Regal ohne Anmeldung</h1>
      ) : null,
  })

  it('stands at its address instead of the sign in for somebody not signed in', async () => {
    serverAnswers((path) => (path === '/setup' ? { needed: false } : null))
    globalThis.history.replaceState(null, '', '/r/regal-7')
    start({ application })

    expect(await screen.findByRole('heading', { name: 'Regal ohne Anmeldung' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Anmelden' })).toBeNull()
  })

  it.each(['/notizen', '/r/regal-7?anmelden'])(
    'leaves the sign in where the application claims nothing (%s)',
    async (address) => {
      serverAnswers((path) => (path === '/setup' ? { needed: false } : null))
      globalThis.history.replaceState(null, '', address)
      start({ application })

      expect(await screen.findByRole('heading', { name: 'Anmelden' })).toBeTruthy()
      expect(screen.queryByRole('heading', { name: 'Regal ohne Anmeldung' })).toBeNull()
    },
  )

  it('is not shown to somebody signed in, who gets the screens behind the gate', async () => {
    const tenantId = await tenantOnTheDevice()

    serverAnswers((path) =>
      path.endsWith('/get-session')
        ? session(tenantId)
        : path === '/auth/tenants'
          ? [aTenant({ id: tenantId })]
          : path.startsWith('/sync/conflicts')
            ? []
            : { changes: [], cursor: 1, hasMore: false },
    )
    globalThis.history.replaceState(null, '', '/r/regal-7')
    start({ application })

    expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Regal ohne Anmeldung' })).toBeNull()
  })

  it('waits for an instance to be set up, which comes first', async () => {
    serverAnswers((path) => (path === '/setup' ? { needed: true } : null))
    globalThis.history.replaceState(null, '', '/r/regal-7')
    start({ application })

    expect(await screen.findByRole('heading', { name: 'Einrichten' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Regal ohne Anmeldung' })).toBeNull()
  })
})

describe('the legal texts of the instance (opengewerk-haustechnik#129)', () => {
  const texts = {
    imprint: '**Probewerk GmbH**\nAm Probehang 4\n00001 Beispielstadt',
    privacy: '# Datenschutz\n\n- Was zur Anmeldung nötig ist\n- <script>alert(1)</script>',
  }

  it('stand at their address for anybody, before anybody is asked who they are', async () => {
    serverAnswers((path) =>
      path === '/legal-texts' ? texts : path === '/setup' ? { needed: false } : null,
    )
    globalThis.history.replaceState(null, '', '/rechtliches/datenschutz')
    start({ entry: 'office' })

    expect(await screen.findByRole('heading', { level: 1, name: 'Rechtliches' })).toBeTruthy()
    expect(await screen.findByRole('heading', { name: 'Datenschutz' })).toBeTruthy()
    // What was typed stays text: a tag is shown, never run.
    expect(screen.getByText('<script>alert(1)</script>')).toBeTruthy()
    expect(document.querySelector('article script')).toBeNull()
    expect(
      screen.getByRole('link', { name: 'Datenschutzhinweise' }).getAttribute('aria-current'),
    ).toBe('page')
    expect(screen.queryByRole('heading', { name: 'Anmelden' })).toBeNull()
  })

  it('keep the lines of a paragraph as they were typed', async () => {
    serverAnswers((path) =>
      path === '/legal-texts' ? texts : path === '/setup' ? { needed: false } : null,
    )
    globalThis.history.replaceState(null, '', '/rechtliches')
    start({ entry: 'office' })

    const address = (await screen.findByText('Probewerk GmbH')).closest('p')

    expect(address?.querySelectorAll('br')).toHaveLength(2)
    expect(address?.textContent).toBe('Probewerk GmbHAm Probehang 400001 Beispielstadt')
  })

  it('lead to a path of the application without a router, as they stand before it (opengewerk-haustechnik#386)', async () => {
    serverAnswers((path) =>
      path === '/legal-texts'
        ? {
            ...texts,
            privacy:
              'Wer wir sind, steht bei den [Angaben zum Anbieter](/rechtliches).\n\nDie [Aufsicht](https://aufsicht.example) hilft weiter.',
          }
        : path === '/setup'
          ? { needed: false }
          : null,
    )
    globalThis.history.replaceState(null, '', '/rechtliches/datenschutz')
    start({ entry: 'office' })

    const inside = await screen.findByRole('link', { name: 'Angaben zum Anbieter' })

    expect(inside.getAttribute('href')).toBe('/rechtliches')
    expect(inside.getAttribute('target')).toBeNull()
    expect(screen.getByRole('link', { name: 'Aufsicht' }).getAttribute('target')).toBe('_blank')
    expect(screen.getByRole('heading', { level: 1, name: 'Rechtliches' })).toBeTruthy()
  })

  it('say so for a text nobody keeps, and offer no tab for it', async () => {
    serverAnswers((path) =>
      path === '/legal-texts'
        ? { imprint: null, privacy: texts.privacy }
        : path === '/setup'
          ? { needed: false }
          : null,
    )
    globalThis.history.replaceState(null, '', '/rechtliches')
    start({ entry: 'office' })

    expect(
      await screen.findByText('Diesen Text hat die Aufsicht noch nicht hinterlegt.'),
    ).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Datenschutzhinweise' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Impressum' })).toBeNull()
  })

  it('are linked in the foot of the sign in, each only while it is kept', async () => {
    serverAnswers((path) =>
      path === '/legal-texts'
        ? { imprint: texts.imprint, privacy: null }
        : path === '/setup'
          ? { needed: false }
          : null,
    )
    start()

    expect(await screen.findByRole('heading', { name: 'Anmelden' })).toBeTruthy()

    // Once under the brand at a desk, once under the card on a phone.
    await waitFor(() => {
      expect(screen.getAllByRole('link', { name: 'Impressum' })).toHaveLength(2)
    })

    for (const link of screen.getAllByRole('link', { name: 'Impressum' })) {
      expect(link.getAttribute('href')).toBe('/rechtliches')
    }

    expect(screen.queryByRole('link', { name: 'Datenschutz' })).toBeNull()
  })
})

describe('the sync client behind the gate', () => {
  /** A page that stands open shows what others change (opengewerk#1460). */
  it('is followed while its screens stand, and says when nobody is at the page', async () => {
    const asked = vi.spyOn(SyncClient.prototype, 'mark').mockResolvedValue('1.1')

    try {
      const tenantId = await tenantOnTheDevice()

      rememberAccount({ ...account, tenantId })
      noNetwork()

      const { unmount } = start()

      expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
      document.dispatchEvent(new Event('visibilitychange'))
      expect(asked).toHaveBeenCalledTimes(1)
      expect(workingInHeaders()[unattendedHeader]).toBeUndefined()

      const later = Date.now() + attendedFor
      const clock = vi.spyOn(Date, 'now').mockReturnValue(later)

      expect(workingInHeaders()[unattendedHeader]).toBe('1')
      clock.mockRestore()

      unmount()
      document.dispatchEvent(new Event('visibilitychange'))
      expect(asked).toHaveBeenCalledTimes(1)
    } finally {
      asked.mockRestore()
    }
  })

  /**
   * The store is the foundation's to open and the client the application's
   * to start (ADR 0010): only it knows by which rules its records travel and
   * which of them it has a screen for. It is handed the store of the tenant
   * the session works in, this device, and the entry the page is, since an
   * application may ask the server differently from each.
   */
  it.each(['office', 'site'] as const)(
    'is the one the application starts, with the store of the tenant, this device and the %s as the entry',
    async (entry) => {
      const tenantId = await tenantOnTheDevice()
      const standing = probeApplication()
      const started: {
        readonly entry: Entry
        readonly deviceId: string
        readonly notes: readonly unknown[]
      }[] = []

      rememberAccount({ ...account, tenantId })
      noNetwork()
      start({
        entry,
        application: {
          ...standing,
          startSync: async (device: DeviceStart) => {
            started.push({
              entry: device.entry,
              deviceId: device.deviceId,
              notes: (await device.store.readAll('notes')).map((note) => note['text']),
            })

            return standing.startSync(device)
          },
        },
      })

      // The screens read from the client it was handed back.
      expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
      expect(started).toEqual([
        { entry, deviceId: deviceIdentity(), notes: ['Leiter im Flur vergessen'] },
      ])
    },
  )

  /**
   * The office pulls into a section of the store of its own, and the site
   * keeps the store as it was (opengewerk#907): the server narrows them apart.
   */
  it.each([
    ['office', false],
    ['site', true],
  ] as const)(
    'opens for the %s the section of the store it pulls into',
    async (entry, asBefore) => {
      const tenantId = await tenantOnTheDevice()
      const standing = probeApplication()

      rememberAccount({ ...account, tenantId })
      noNetwork()
      start({
        entry,
        application: {
          ...standing,
          startSync: async (device: DeviceStart) => {
            await device.store.write('notes', [{ id: 'n-2', text: 'Hier geschrieben' }])

            return standing.startSync(device)
          },
        },
      })

      expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()

      const before = await openLocalStore(tenantId, account.userId)
      const ids = (await before.readAll('notes')).map((note) => note['id'])

      before.close()
      expect(ids.includes('n-2')).toBe(asBefore)
    },
  )

  /**
   * Somebody else wrote on this device, and their session ran out before it
   * went (opengewerk-haustechnik#31). The client of the person signed in now
   * does not see it, so it does not go out under their name; it waits for its
   * own person.
   */
  it('sends the changes of the person signed in, and leaves those of anybody else waiting', async () => {
    const tenantId = await tenantOnTheDevice()
    const note = (id: string): Operation => ({
      id: id as Operation['id'],
      entity: 'notes',
      recordId: `n-${id}`,
      kind: 'create',
      baseVersion: null,
      patches: [{ field: 'text', from: null, to: 'Ohne Netz geschrieben' }],
      recordedAt: new Date('2026-10-04T08:00:00Z'),
      deviceId: deviceIdentity(),
    })
    const earlier = await openLocalStore(tenantId, 'u-0')

    await earlier.queue(note('op-of-somebody-else'))
    earlier.close()

    const mine = await openLocalStore(tenantId, account.userId)

    await mine.queue(note('op-of-mine'))
    mine.close()

    const standing = probeApplication()
    const waiting: (readonly string[])[] = []

    rememberAccount({ ...account, tenantId })
    noNetwork()
    start({
      application: {
        ...standing,
        startSync: async (device: DeviceStart) => {
          waiting.push((await device.store.readOutbox()).map((operation) => operation.id))

          return standing.startSync(device)
        },
      },
    })

    // What was pulled for the person before is not shown to this one (the
    // store is theirs now); the changes of each wait for their person.
    await waitFor(() => {
      expect(waiting).toEqual([['op-of-mine']])
    })
  })

  /**
   * Another account signed in on the browser, and this page hears it from the
   * answer to who is signed in (opengewerk#882). Every request names the
   * account the page works for; a screen of the one before still on the page
   * while the page named the one now would send under that name, with the
   * rights of the one now. The screens go first, in the same step.
   */
  it('takes the screens of one account off the page before the page names the next', async () => {
    const tenantId = await tenantOnTheDevice()
    const queries = new QueryClient()
    const namedAsTheyWent: (string | undefined)[] = []

    rememberAccount({ ...account, tenantId })
    noNetwork()
    render(
      <QueryClientProvider client={queries}>
        <InProbe>
          <Boot entry="site">
            <Notes />
            <Witness named={namedAsTheyWent} />
          </Boot>
        </InProbe>
      </QueryClientProvider>,
    )

    expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
    expect(workingInHeaders()[workingAsHeader]).toBe(account.userId)

    // The browser is signed in as the next account now, whoever asks. Without
    // a network the page answers who is signed in from what it remembers, and
    // a question asked again after the switch named the first account and
    // took the page back to it (opengewerk#973).
    rememberAccount({ ...account, tenantId, userId: 'u-2' })
    act(() => {
      queries.setQueryData(['account'], {
        ...(queries.getQueryData(['account']) as object),
        userId: 'u-2',
      })
    })

    await waitFor(() => {
      expect(screen.queryByText('Leiter im Flur vergessen')).toBeNull()
    })
    expect(namedAsTheyWent).toEqual([account.userId])
    // The page names the next account a tick after the screens went; asked
    // in the same tick, a slow machine still answered with the first
    // (opengewerk#962). The order is what the line above holds.
    await waitFor(() => {
      expect(workingInHeaders()[workingAsHeader]).toBe('u-2')
    })
  })
})

/** Says which account the page named at the moment the screens it stands among went. */
function Witness({ named }: { readonly named: (string | undefined)[] }) {
  useLayoutEffect(
    () => () => {
      named.push(workingInHeaders()[workingAsHeader])
    },
    [named],
  )

  return null
}

/**
 * The device of the session on the site (opengewerk-haustechnik, 19.10.2026):
 * the sync sends under the device of this browser, and the server lists the
 * conflicts of the session's device. A session signed in at a desk and sent
 * on to the site on a phone carried none, and what the server refused for
 * that phone was never shown on it.
 */
describe('the device of a session on the site', () => {
  /** An instance whose session names `deviceId`; the tenants chosen are kept in order. */
  function instance(tenantId: TenantId, deviceId: string | null, refusing: number[] = []) {
    const chosen: unknown[] = []

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      if (path === '/auth/tenant') {
        chosen.push(JSON.parse(String(init?.body)))

        const status = refusing.shift()

        if (status !== undefined) {
          return Promise.resolve(Response.json({ message: 'Noch einmal, bitte.' }, { status }))
        }
      }

      const body = path.endsWith('/get-session')
        ? { ...session(tenantId), session: { ...session(tenantId).session, deviceId } }
        : path === '/auth/tenants'
          ? [aTenant({ id: tenantId })]
          : path.startsWith('/sync/conflicts')
            ? []
            : { changes: [], cursor: 1, hasMore: false }

      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    })

    return chosen
  }

  /** Holds back what the page puts off for ten seconds until the test lets it run. */
  function heldTimers() {
    const later: (() => void)[] = []
    const waiting = globalThis.setTimeout

    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, wait?: number) =>
      wait === 10_000
        ? later.push(run)
        : waiting(run, wait)) as unknown as typeof globalThis.setTimeout)

    return {
      aMoment: () => new Promise((resolve) => waiting(resolve, 100)),
      /** Lets all of it run, or as many as came first. */
      tenSecondsLater: (first = later.length) => {
        act(() => {
          for (const run of later.splice(0, first)) {
            run()
          }
        })
      },
    }
  }

  it.each([
    ['none', null],
    ['another', 'some-other-device'],
  ] as const)(
    'registers this device for a session that came with %s',
    async (_said, sessionDevice) => {
      const tenantId = await tenantOnTheDevice()
      const chosen = instance(tenantId, sessionDevice)

      start()

      expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
      await waitFor(() => {
        expect(chosen).toEqual([{ tenantId, deviceId: deviceIdentity(), stays: true }])
      })
    },
  )

  it.each([
    ['asks again after a while when the server is busy', 503, 2],
    ['leaves it for the next start when it is turned down', 403, 1],
  ] as const)('%s', async (_said, status, asked) => {
    const { aMoment, tenSecondsLater } = heldTimers()
    const tenantId = await tenantOnTheDevice()
    const chosen = instance(tenantId, null, [status])

    start()

    await waitFor(() => {
      expect(chosen).toHaveLength(1)
    })
    await aMoment()
    // Not at once, which would only add to what the server is busy with.
    expect(chosen).toHaveLength(1)
    tenSecondsLater()
    await aMoment()

    expect(chosen).toEqual(Array(asked).fill({ tenantId, deviceId: deviceIdentity(), stays: true }))
  })

  /** An instance busy at the first registration, whose session the test moves between two tenants. */
  async function movingInstance(after: number) {
    const { aMoment, tenSecondsLater } = heldTimers()
    const left = await tenantOnTheDevice()
    const next = await tenantOnTheDevice()
    const chosen: string[] = []
    const queries = new QueryClient()
    let working = left
    let answerTheFirst: (answer: Response) => void = () => {}

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      if (path === '/auth/tenant') {
        const { tenantId } = JSON.parse(String(init?.body)) as { tenantId: string }

        chosen.push(tenantId)

        return chosen.length === 1
          ? new Promise<Response>((resolve) => {
              answerTheFirst = resolve
            })
          : Promise.resolve(Response.json({ message: 'Hier nicht.' }, { status: after }))
      }

      return Promise.resolve(
        Response.json(
          path.endsWith('/get-session')
            ? { ...session(working), session: { ...session(working).session, deviceId: null } }
            : path === '/auth/tenants'
              ? [aTenant({ id: left }), aTenant({ id: next })]
              : path.startsWith('/sync/conflicts')
                ? []
                : { changes: [], cursor: 1, hasMore: false },
        ),
      )
    })

    start({ queries })
    await waitFor(() => {
      expect(chosen).toEqual([left])
    })

    return {
      left,
      next,
      chosen,
      aMoment,
      tenSecondsLater,
      busy: async () => {
        answerTheFirst(Response.json({ message: 'Noch einmal, bitte.' }, { status: 503 }))
        await aMoment()
      },
      /** As another tab does it. */
      moveTo: async (tenantId: TenantId) => {
        const before = chosen.length

        working = tenantId
        await act(() => queries.invalidateQueries({ queryKey: ['account'] }))
        await waitFor(() => {
          expect(chosen).toHaveLength(before + 1)
        })
        await aMoment()
      },
    }
  }

  it('gives a registration its own ten seconds after one the session left behind', async () => {
    const { left, next, chosen, aMoment, tenSecondsLater, busy, moveTo } = await movingInstance(503)

    await busy()
    await moveTo(next)
    // Those of the first are over, and those of the second have only begun.
    tenSecondsLater(1)
    await aMoment()
    expect(chosen).toEqual([left, next])

    tenSecondsLater()
    await aMoment()
    expect(chosen).toEqual([left, next, next])
  })

  it.each([
    ['answered once the session works elsewhere', 'late', false],
    ['answered once the session is back', 'late', true],
    ['put off when the session moves', 'at once', false],
  ] as const)('asks nowhere again for a registration %s', async (_said, answered, back) => {
    const { left, next, chosen, aMoment, tenSecondsLater, busy, moveTo } = await movingInstance(403)
    const moves = back ? [next, left] : [next]

    if (answered === 'at once') {
      await busy()
    }

    // Turned down for good wherever it went.
    for (const tenantId of moves) {
      await moveTo(tenantId)
    }

    if (answered === 'late') {
      await busy()
    }

    tenSecondsLater()
    await aMoment()

    expect(chosen).toEqual([left, ...moves])
  })

  it.each([
    ['this device, on the site', 'site', 'this'],
    ['none, at a desk', 'office', null],
  ] as const)('leaves a session with %s as it is', async (_said, entry, sessionDevice) => {
    const tenantId = await tenantOnTheDevice()
    const chosen = instance(tenantId, sessionDevice === 'this' ? deviceIdentity() : null)

    start({ entry })

    expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(chosen).toEqual([])
  })
})

describe('refused with a session that is still good (#254)', () => {
  /**
   * An instance where the account says the same thing every time, and the
   * routes of the exchange answer with whatever `sync` returns.
   */
  function instance(tenantId: TenantId, sync: (path: string) => Answer) {
    serverAnswers((path) =>
      path.endsWith('/get-session')
        ? session(tenantId)
        : path === '/auth/tenants'
          ? [aTenant({ id: tenantId })]
          : sync(path),
    )
  }

  function accepted(path: string): Answer {
    return path.startsWith('/sync/conflicts')
      ? { status: 200, body: [] }
      : { status: 200, body: { changes: [], cursor: 1, hasMore: false } }
  }

  it('stays open over a 403 and says why, instead of waiting for a sign in', async () => {
    const tenantId = await tenantOnTheDevice()

    instance(tenantId, () => ({
      status: 403,
      body: { statusCode: 403, message: 'Kein Zugang zu diesem Mandanten.' },
    }))
    start()

    expect(await screen.findByText('Kein Zugang zu diesem Mandanten.')).toBeTruthy()
    expect(screen.getByText('Leiter im Flur vergessen')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Einen Moment' })).toBeNull()
  })

  it('says so when another account took the store over between its opening and the start', async () => {
    const tenantId = await tenantOnTheDevice()
    const standing = probeApplication()

    instance(tenantId, accepted)
    start({
      application: {
        ...standing,
        startSync: async (device: DeviceStart) => {
          // Another tab of the same browser, for somebody else.
          const other = await openLocalStore(tenantId, 'u-somebody-else')

          other.close()

          return standing.startSync(device)
        },
      },
    })

    expect(await screen.findByRole('heading', { name: 'Abgleich unterbrochen' })).toBeTruthy()
  })

  it('says so when a 401 leaves the account as it was, and starts again when asked', async () => {
    const tenantId = await tenantOnTheDevice()
    let refusing = true

    instance(tenantId, (path) =>
      refusing
        ? { status: 401, body: { statusCode: 401, message: 'Keine gültige Anmeldung.' } }
        : accepted(path),
    )
    start()

    // Not "Einen Moment" for ever: the account came back with the tenant it
    // had, and nothing would have started the device again.
    expect(await screen.findByRole('heading', { name: 'Abgleich unterbrochen' })).toBeTruthy()

    refusing = false
    await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }))

    expect(await screen.findByText('Leiter im Flur vergessen')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Abgleich unterbrochen' })).toBeNull()
  })
})
