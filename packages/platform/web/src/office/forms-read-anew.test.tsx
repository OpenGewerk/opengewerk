import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { aTenant } from '../in-frame.js'
import { InRouter } from '../in-router.js'
import { InstanceLegalTextsScreen } from '../instance/legal-texts.js'
import { InstanceMailServer } from '../instance/mail-server.js'
import { InProbe } from '../probe-application.js'
import type { DeadlineKindView } from './deadline-requests.js'
import { DeadlineSettingsScreen } from './deadline-settings.js'
import { MailServerSection } from './mail-server.js'

/**
 * What the forms of the foundation do around the reading that follows a save
 * (opengewerk#1365): held until the new state is there, and where reading it
 * fails, still there with what is typed, held as well.
 */

let calls: { readonly path: string; readonly method: string }[]
let answers: Map<string, { status: number; body: unknown }>
let holding: string | null
let letGo: (() => void)[]
let queries: QueryClient

const says = (method: string, path: string, body: unknown, status = 200) =>
  answers.set(`${method} ${path}`, { status, body })

beforeEach(() => {
  calls = []
  answers = new Map()
  holding = null
  letGo = []
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  says('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'lea@nord.example.de', name: 'Lea Leitung' },
    session: { activeTenantId: 't-1' },
  })
  says('GET', '/auth/tenants', [aTenant({ rights: ['settings.write'] })])
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({ path, method })

    if (method === 'GET' && holding === path) {
      await new Promise<void>((done) => letGo.push(done))
    }

    const answer = answers.get(`${method} ${path}`) ?? { status: 200, body: {} }

    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'Content-Type': 'application/json' },
    })
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const kind: DeadlineKindView = {
  key: 'parcel.pickup',
  title: 'Abholung eines Pakets',
  about: 'Ein Paket am Empfang wird binnen einer Woche abgeholt.',
  source: 'parcel',
  actions: ['reminder'],
  responsible: 'source',
  intervalDays: 7,
  intervalMonths: null,
  leadDays: 1,
  setting: { intervalDays: null, intervalMonths: null, leadDays: null, responsibleUserId: null },
}
const server = {
  host: 'smtp.example.de',
  port: 587,
  security: 'starttls',
  username: 'werk@example.de',
  fromAddress: 'werk@example.de',
  signature: null,
  password: 'set',
  passwordSetAt: '2026-10-02T09:00:00.000Z',
}

interface Form {
  readonly name: string
  readonly shown: ReactNode
  readonly path: string
  readonly state: unknown
  /** What it saves with, as method and path; none where a confirmation comes first. */
  readonly saves?: readonly [string, string, unknown]
  readonly label: string
  readonly typed: string
}

const forms: Form[] = [
  {
    name: 'the settings of a deadline',
    shown: (
      <DeadlineSettingsScreen
        rights={{ write: 'settings.write' }}
        usePeople={() => ({ me: 'u-1', people: [] })}
        responsibleLabel={() => 'Wer es annahm'}
        intervalWords={() => ({ label: 'Abholung binnen', hint: 'Gezählt ab dem Eingang.' })}
        actionsSentence={() => 'Bei Fälligkeit: Erinnerung.'}
        badge={() => null}
        note="Eine einzelne Frist bekommt in der Liste einen eigenen Vorlauf."
      />
    ),
    path: '/settings/deadlines',
    state: [kind],
    saves: ['PUT', '/settings/deadlines/parcel.pickup', {}],
    label: 'Vorlauf',
    typed: '3',
  },
  {
    name: 'the mail server of a tenant',
    shown: (
      <MailServerSection
        mayWrite
        words={{
          what: 'Über diesen Mailserver gehen die Briefe hinaus.',
          senderName: 'Davor steht der Name am Regal.',
          signature: {
            placeholder: 'Gruß',
            hint: 'Steht unter jedem Brief.',
            problem: () => undefined,
            Previews: () => null,
          },
        }}
      />
    ),
    path: '/settings/mail/server',
    state: { server },
    saves: ['PUT', '/settings/mail/server', { server, check: { outcome: 'ready' } }],
    label: 'Server',
    typed: 'mail.example.de',
  },
  {
    name: 'the mail server of the instance',
    shown: <InstanceMailServer />,
    path: '/instance/mail-server',
    state: { sends: true, server },
    label: 'Server',
    typed: 'mail.example.de',
  },
  {
    name: 'the legal texts of the instance',
    shown: <InstanceLegalTextsScreen />,
    path: '/instance/legal-texts',
    state: {
      imprint: { text: null, changedAt: null, changedBy: null },
      privacy: { text: null, changedAt: null, changedBy: null },
    },
    label: 'Impressum',
    typed: 'Am Probehang 4',
  },
]

const field = (form: Form) => screen.getByRole<HTMLInputElement>('textbox', { name: form.label })
const button = () => {
  const [found] = screen.getAllByRole('button', { name: /^(Speichern|Wird geprüft)$/ })

  if (found === undefined) {
    throw new Error('There is no button to save with.')
  }

  return found
}
const held = (element: Element) =>
  element.closest('fieldset[disabled]') !== null ||
  element.hasAttribute('disabled') ||
  element.getAttribute('aria-disabled') === 'true' ||
  element.hasAttribute('readonly')

async function opened(form: Form) {
  says('GET', form.path, form.state)
  render(
    <QueryClientProvider client={queries}>
      <InProbe>
        <InRouter>{form.shown}</InRouter>
      </InProbe>
    </QueryClientProvider>,
  )

  const person = userEvent.setup()
  const typed = await screen.findByRole('textbox', { name: form.label })

  await waitFor(() => {
    expect(button()).toBeTruthy()
  })
  await person.clear(typed)
  await person.type(typed, form.typed)

  return person
}

describe.each(forms)('$name', (form) => {
  it('keeps what is typed where the new state could not be read, held until it is', async () => {
    const person = await opened(form)

    says('GET', form.path, { message: 'Gerade nicht.' }, 503)
    await act(() => queries.invalidateQueries())
    expect((await screen.findByText(/ließ sich nicht laden/)).textContent).toContain(
      'Ändern lässt es sich erst wieder',
    )
    expect(field(form).value).toBe(form.typed)
    expect([held(field(form)), held(button())]).toEqual([true, true])

    says('GET', form.path, form.state)
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(screen.queryByText(/ließ sich nicht laden/)).toBeNull()
    })
    expect(field(form).value).toBe(form.typed)
    expect([held(field(form)), held(button())]).toEqual([false, false])
  })
})

describe.each(forms.filter((form) => form.saves !== undefined))('$name', (form) => {
  it('is held until the state after the save is read, and writes once', async () => {
    const [method, path, answer] = form.saves ?? ['PUT', form.path, {}]

    says(method, path, answer)

    const person = await opened(form)

    holding = form.path
    await person.click(button())
    await waitFor(() => {
      expect(letGo).toHaveLength(1)
    })
    expect([held(field(form)), held(button())]).toEqual([true, true])
    await person.click(button())
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([{ path, method }])

    holding = null
    act(() => {
      letGo.forEach((go) => {
        go()
      })
    })
    await waitFor(() => {
      expect(held(field(form))).toBe(false)
    })
    expect(screen.getByText(/^Gespeichert(\.|$)/)).toBeTruthy()
  })
})
