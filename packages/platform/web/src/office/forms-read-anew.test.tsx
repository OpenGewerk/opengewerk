import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { holdAnswer } from '../hold-answer.js'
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
/** What was sent, in the order it came. */
let bodies: unknown[]
let answers: Map<string, { status: number; body: unknown }>
let holding: string | null
let letGo: (() => void)[]
let queries: QueryClient

const says = (method: string, path: string, body: unknown, status = 200) =>
  answers.set(`${method} ${path}`, { status, body })

beforeEach(() => {
  calls = []
  bodies = []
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

    if (typeof init?.body === 'string') {
      bodies.push(JSON.parse(init.body))
    }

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
const withSetting = (setting: Partial<DeadlineKindView['setting']>): DeadlineKindView => ({
  ...kind,
  setting: { ...kind.setting, ...setting },
})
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
  /** What somebody else made of it, and what the field shows of that. */
  readonly other: { readonly state: unknown; readonly shown: string }
  /** What it saves with, as method and path; none where a confirmation comes first. */
  readonly saves?: readonly [string, string, unknown]
  /** What is read after that. */
  readonly after?: unknown
  readonly label: string
  /** The field that shows what somebody else made of it, where it is another one. */
  readonly shownIn?: string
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
    other: { state: [withSetting({ leadDays: 5 })], shown: '5' },
    saves: ['PUT', '/settings/deadlines/parcel.pickup', withSetting({ leadDays: 3 })],
    after: [withSetting({ leadDays: 3 })],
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
    other: { state: { server: { ...server, host: 'post.example.de' } }, shown: 'post.example.de' },
    saves: [
      'PUT',
      '/settings/mail/server',
      { server: { ...server, host: 'mail.example.de' }, check: { outcome: 'ready' } },
    ],
    after: { server: { ...server, host: 'mail.example.de' } },
    label: 'Server',
    typed: 'mail.example.de',
  },
  {
    name: 'the mail server of the instance',
    shown: <InstanceMailServer />,
    path: '/instance/mail-server',
    state: { sends: true, server },
    // The host and the day of the password stay, and it is another server nevertheless.
    other: {
      state: { sends: true, server: { ...server, fromAddress: 'neu@example.de' } },
      shown: 'neu@example.de',
    },
    shownIn: 'Absenderadresse',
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
    other: {
      state: {
        imprint: { text: 'Am Probehang 9', changedAt: null, changedBy: null },
        privacy: { text: null, changedAt: null, changedBy: null },
      },
      shown: 'Am Probehang 9',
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

async function read(form: Form) {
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

  return { person, typed }
}

async function opened(form: Form) {
  const { person, typed } = await read(form)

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

describe.each(forms)('$name', (form) => {
  it('shows what somebody else saved where nobody typed, also after it could not be read', async () => {
    const { person } = await read(form)

    says('GET', form.path, { message: 'Gerade nicht.' }, 503)
    await act(() => queries.invalidateQueries())
    says('GET', form.path, form.other.state)
    await person.click(await screen.findByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLInputElement>('textbox', { name: form.shownIn ?? form.label }).value,
      ).toBe(form.other.shown)
    })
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
    says('GET', form.path, form.after)
    act(() => {
      letGo.forEach((go) => {
        go()
      })
    })
    await waitFor(() => {
      expect(held(field(form))).toBe(false)
    })
    expect(field(form).value).toBe(form.typed)
    expect(screen.getByText(/^Gespeichert(\.|$)/)).toBeTruthy()
  })
})

/**
 * A form stays open over a reading, so what somebody else saved in between
 * goes into the fields nobody touched. Otherwise the save that follows would
 * send the old value along and take theirs back.
 */
describe('what somebody else saved meanwhile', () => {
  const formOf = (name: string) => {
    const found = forms.find((form) => form.name === name)

    if (found === undefined) {
      throw new Error(`There is no form ${name}.`)
    }

    return found
  }
  const box = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name })

  it('shows the old value again where a deadline was set back while it was saved', async () => {
    const form = formOf('the settings of a deadline')

    says('PUT', '/settings/deadlines/parcel.pickup', withSetting({ leadDays: 3 }))

    const person = await opened(form)

    await person.click(button())
    await waitFor(() => {
      expect(calls.some(({ method }) => method === 'PUT') && !held(box('Vorlauf'))).toBe(true)
    })
    expect(box('Vorlauf').value).toBe('1')
    expect(screen.queryByText(/^Gespeichert(\.|$)/)).toBeNull()
  })

  it('keeps a deadline set back after a lost answer (opengewerk#1417)', async () => {
    const form = formOf('the settings of a deadline')

    says('PUT', '/settings/deadlines/parcel.pickup', { message: 'Gerade nicht.' }, 503)

    const person = await opened(form)

    // The deadlines name what is set here.
    queries.setQueryData(['deadlines', 'kinds'], [])
    await person.click(button())
    expect(await screen.findByRole('alert')).toBeTruthy()
    await waitFor(() => {
      expect(queries.getQueryState(['deadlines', 'kinds'])?.isInvalidated).toBe(true)
    })
    await person.clear(box('Vorlauf'))
    await person.type(box('Vorlauf'), '1')
    // It came through all the same, and somebody has changed another since.
    says('GET', form.path, [withSetting({ leadDays: 3, intervalDays: 14 })])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(box('Abholung binnen').value).toBe('14')
    })
    expect(box('Vorlauf').value).toBe('1')
  })

  it.each([
    [
      'the settings of a deadline',
      '/settings/deadlines/parcel.pickup',
      [withSetting({ leadDays: 3 })],
      '1',
      // As the kind has it: nothing of its own is set.
      { leadDays: null },
    ],
    [
      'the legal texts of the instance',
      '/instance/legal-texts',
      {
        imprint: { text: 'Am Probehang 4', changedAt: null, changedBy: null },
        privacy: { text: null, changedAt: null, changedBy: null },
      },
      '',
      { imprint: '' },
    ],
  ])(
    'lets %s be set back where a save came through without its answer (opengewerk#1522)',
    async (name, path, stands, before, body) => {
      const form = formOf(name)

      says('PUT', path, { message: 'Gerade nicht.' }, 503)

      const person = await opened(form)

      says('GET', form.path, stands)
      await person.click(button())
      expect(await screen.findByRole('alert')).toBeTruthy()
      await waitFor(() => {
        // What stands is what is typed, as it came through.
        expect(held(field(form))).toBe(false)
        expect(held(button())).toBe(true)
      })
      await person.clear(field(form))

      if (before !== '') {
        await person.type(field(form), before)
      }

      expect(held(button())).toBe(false)
      await person.click(button())
      await waitFor(() => {
        expect(bodies).toHaveLength(2)
      })
      expect(bodies[1]).toEqual({ ...(bodies[0] as object), ...body })
    },
  )

  it('reads nothing anew where the save was refused', async () => {
    const form = formOf('the settings of a deadline')

    says('PUT', '/settings/deadlines/parcel.pickup', { message: 'So nicht.' }, 422)

    const person = await opened(form)
    const reads = () => calls.filter(({ method, path }) => method === 'GET' && path === form.path)
    const before = reads().length

    await person.click(button())
    expect(await screen.findByText('So nicht.')).toBeTruthy()
    expect(reads()).toHaveLength(before)
  })

  it('goes into the settings of a deadline, and is not taken back by saving another of them', async () => {
    const form = formOf('the settings of a deadline')
    const person = await opened(form)

    says('GET', form.path, [withSetting({ intervalDays: 14 })])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(box('Abholung binnen').value).toBe('14')
    })
    expect(box('Vorlauf').value).toBe('3')

    const both = withSetting({ intervalDays: 14, leadDays: 3 })

    says('PUT', '/settings/deadlines/parcel.pickup', both)
    says('GET', form.path, [both])
    await person.click(button())
    await waitFor(() => {
      expect(bodies).toEqual([
        { leadDays: 3, intervalDays: 14, responsibleUserId: null, reminder: null },
      ])
    })
    expect(await screen.findByText(/^Gespeichert/)).toBeTruthy()

    // Said also where the new state could not be read after it.
    says('GET', form.path, { message: 'Gerade nicht.' }, 503)
    await person.clear(box('Vorlauf'))
    await person.type(box('Vorlauf'), '4')

    const four = withSetting({ intervalDays: 14, leadDays: 4 })

    says('PUT', '/settings/deadlines/parcel.pickup', four)
    await person.click(button())
    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()
    expect(screen.getByText(/^Gespeichert/)).toBeTruthy()
    says('GET', form.path, [four])
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(screen.queryByText(/ließ sich nicht laden/)).toBeNull()
    })
    expect(screen.getByText(/^Gespeichert/)).toBeTruthy()

    // And so on after the save, also in the field that was typed in.
    says('GET', form.path, [withSetting({ intervalDays: 14, leadDays: 5 })])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(box('Vorlauf').value).toBe('5')
    })
    // That one was not saved here.
    expect(screen.queryByText(/^Gespeichert/)).toBeNull()
  })

  it('leaves the mail server of the instance held for whoever goes and comes back before the answer', async () => {
    const form = formOf('the mail server of the instance')

    says('PUT', '/instance/mail-server', { message: 'So nimmt ihn niemand.' }, 400)

    const person = await opened(form)
    const release = holdAnswer('PUT', '/instance/mail-server')

    await person.click(button())
    await person.type(
      await screen.findByLabelText('Passwort', { selector: '[autocomplete="current-password"]' }),
      'ein-ordentlich-langes-passwort',
    )
    await person.click(screen.getByRole('button', { name: 'Weiter' }))
    await waitFor(() => {
      expect(calls.some(({ method }) => method === 'PUT')).toBe(true)
    })
    cleanup()
    await read(form)
    expect([held(field(form)), held(button())]).toEqual([true, true])
    release()
    await waitFor(() => {
      expect([held(field(form)), held(button())]).toEqual([false, false])
    })
  })

  it('is not the old legal text, read before the save and answered after it', async () => {
    const form = formOf('the legal texts of the instance')
    const person = await opened(form)
    const nobody = { changedAt: null, changedBy: null }

    holding = form.path
    void queries.invalidateQueries()
    await waitFor(() => {
      expect(letGo).toHaveLength(1)
    })
    const saved = {
      imprint: { ...nobody, text: 'Am Probehang 4' },
      privacy: { ...nobody, text: null },
    }

    says('PUT', form.path, saved)
    await person.click(button())
    expect(await screen.findByText(/^Gespeichert/)).toBeTruthy()
    // Asked once more after the save, and the older one is answered first.
    await waitFor(() => {
      expect(letGo).toHaveLength(2)
    })
    holding = null
    await act(async () => {
      letGo[0]?.()
      await new Promise((done) => setTimeout(done, 20))
    })
    expect(box('Impressum').value).toBe('Am Probehang 4')
    says('GET', form.path, saved)
    await act(async () => {
      letGo[1]?.()
      await new Promise((done) => setTimeout(done, 20))
    })
    expect(box('Impressum').value).toBe('Am Probehang 4')
    expect(screen.getByText(/^Gespeichert/)).toBeTruthy()
  })

  it('goes into the legal text nobody types in, and leaves the other', async () => {
    const form = formOf('the legal texts of the instance')
    const nobody = { changedAt: null, changedBy: null }

    await opened(form)
    says('GET', form.path, {
      imprint: { ...nobody, text: 'Am Probehang 3' },
      privacy: { ...nobody, text: 'Wir speichern, was im Regal steht.' },
    })
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(box('Datenschutzhinweise').value).toBe('Wir speichern, was im Regal steht.')
    })
    expect(box('Impressum').value).toBe('Am Probehang 4')
  })
})
