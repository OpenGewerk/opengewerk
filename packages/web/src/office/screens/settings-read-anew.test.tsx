import { reportDefinition } from '@opengewerk/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { DunningLevelsScreen } from './dunning-levels.js'
import { EmergencySurchargesScreen } from './emergency-surcharges.js'
import { HolidaysScreen } from './holidays.js'
import { LetterheadScreen } from './letterhead.js'
import { MailSettingsScreen } from './mail-settings.js'
import { MarkupSettingScreen } from './markup-setting.js'
import { PaymentTermScreen } from './payment-term.js'
import { ReportFieldsScreen } from './report-fields.js'

/**
 * What every form of the settings does around the reading that follows a save
 * (#1365): it is held until the new state is there, so that a second click
 * writes nothing once more, and where the reading fails, what is typed stays,
 * held as well. What was read before may have been changed by somebody else.
 */

type Person = ReturnType<typeof userEvent.setup>

interface Asked {
  readonly path: string
  readonly method: string
  readonly body: unknown
}

let calls: Asked[]
let answers: Map<string, { status: number; body: unknown }>
/** The readings held back, until the test lets them go. */
let holding: ((path: string) => boolean) | null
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
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-22T10:00:00Z') })
  says('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'chefin@nord.example.de', name: 'Christa Chefin' },
    session: { activeTenantId: 't-1' },
  })
  says('GET', '/auth/tenants', [aTenantChoice(['owner'])])
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    })

    if (method === 'GET' && holding?.(path) === true) {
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
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const levels = [
  {
    position: 1,
    name: 'Zahlungserinnerung',
    afterDays: 5,
    termDays: 7,
    feeConsumerCents: 0,
    feeBusinessCents: 0,
  },
]
const letterhead = {
  companyName: null,
  street: 'Hafenstraße',
  houseNumber: '12',
  postalCode: '20457',
  city: 'Hamburg',
  country: 'DE',
  phone: null,
  email: null,
  website: null,
  taxNumber: null,
  vatId: null,
  iban: null,
  bic: null,
  bankName: null,
  registerCourt: null,
  registerNumber: null,
  managingDirectors: null,
  businessName: 'Elektro Nord GmbH',
  logo: null,
}
const reportFields = (version: number, label: string) => ({
  definition: reportDefinition(version, [{ kind: 'text', key: 'field_1', label }]),
})
const holidays = (state: string, local: readonly string[]) => ({
  state,
  local,
  shown: state,
  options: [
    {
      key: 'local_holiday.assumption_day',
      name: 'Mariä Himmelfahrt',
      where: 'nur in Gemeinden mit überwiegend katholischer Bevölkerung.',
      source: 'Art. 1 Abs. 1 Satz 2 FTG',
      on: '2026-08-15',
    },
  ],
  holidays: [],
})

interface Form {
  readonly name: string
  readonly Screen: ComponentType
  readonly path: string
  readonly before: unknown
  /** The title of the section with the form, where a page has several. */
  readonly section?: string
  readonly label: string
  readonly typed: string
  readonly button?: string
  /** How many requests one save is. */
  readonly writes?: number
  readonly saved: RegExp
}

const forms: Form[] = [
  {
    name: 'the payment term',
    Screen: PaymentTermScreen,
    path: '/settings/parameters',
    before: [],
    label: 'Tage',
    typed: '30',
    saved: /^Gespeichert\. Belege/,
  },
  {
    name: 'the markup on material',
    Screen: MarkupSettingScreen,
    path: '/settings/parameters',
    before: [],
    label: 'Aufschlag',
    typed: '25',
    saved: /^Gespeichert\. Die Verkaufspreise/,
  },
  {
    name: 'a surcharge of an emergency call',
    Screen: EmergencySurchargesScreen,
    path: '/settings/parameters',
    before: [],
    section: 'Wochenende',
    label: 'Betrag in €',
    typed: '45',
    writes: 2,
    saved: /^Gespeichert, gilt ab dem 22\.09\.2026\.$/,
  },
  {
    name: 'the levels of the reminders',
    Screen: DunningLevelsScreen,
    path: '/dunning/levels',
    before: levels,
    label: 'Gebühr Verbraucher',
    typed: '3,00',
    saved: /^Gespeichert\.$/,
  },
  {
    name: 'the fields of the reports',
    Screen: ReportFieldsScreen,
    path: '/settings/report-fields',
    before: reportFields(2, 'Wetter'),
    label: 'Beschriftung',
    typed: 'Anfahrt',
    saved: /^Gespeichert als Fassung/,
  },
]

function open(Screen: ComponentType) {
  render(
    <QueryClientProvider client={queries}>
      <InRouter>
        <Screen />
      </InRouter>
    </QueryClientProvider>,
  )

  return userEvent.setup()
}

const partOf = (form: Form) =>
  form.section === undefined
    ? screen
    : within(
        screen.getByRole('heading', { name: form.section }).closest('section') ??
          document.createElement('div'),
      )
const fieldOf = (form: Form) => partOf(form).getAllByLabelText<HTMLInputElement>(form.label)[0]
const buttonOf = (form: Form) => {
  const found = partOf(form).getAllByRole('button', { name: /^(Speichern|Einen Moment)$/ })[0]

  if (found === undefined) {
    throw new Error('There is no button to save with.')
  }

  return found
}
const held = (element: Element | undefined) =>
  element === undefined ||
  element.closest('fieldset[disabled]') !== null ||
  element.hasAttribute('disabled') ||
  element.getAttribute('aria-disabled') === 'true' ||
  element.hasAttribute('readonly')
const written = () => calls.filter((call) => call.method !== 'GET').length

async function type(person: Person, form: Form, value: string) {
  const field = fieldOf(form)

  if (field === undefined) {
    throw new Error(`There is no field ${form.label}.`)
  }

  await person.clear(field)
  await person.type(field, value)
}

describe.each(forms)('$name', (form) => {
  async function opened() {
    says('GET', form.path, form.before)
    says('PUT', form.path, form.name.includes('fields') ? reportFields(3, form.typed) : {})
    says('POST', form.path, {}, 201)

    const person = open(form.Screen)

    await waitFor(() => {
      expect(fieldOf(form)).toBeDefined()
      expect(buttonOf(form)).toBeDefined()
    })

    return person
  }

  it('is held until the state after the save is read, and writes once', async () => {
    const person = await opened()

    await type(person, form, form.typed)
    holding = (path) => path === form.path
    await person.click(buttonOf(form))
    await waitFor(() => {
      expect(letGo).toHaveLength(1)
    })
    expect(held(buttonOf(form))).toBe(true)
    expect(held(fieldOf(form))).toBe(true)
    await person.click(buttonOf(form))
    expect(written()).toBe(form.writes ?? 1)

    holding = null
    act(() => {
      letGo.forEach((go) => {
        go()
      })
    })
    await waitFor(() => {
      expect(held(fieldOf(form))).toBe(false)
    })
    expect(partOf(form).getByText(form.saved)).toBeTruthy()
    // Typed on, what stands there is not what was saved.
    await type(person, form, form.typed === '30' ? '31' : '7')
    expect(partOf(form).queryByText(form.saved)).toBeNull()
  })

  it('keeps what is typed where the new state could not be read, held until it is', async () => {
    const person = await opened()

    await type(person, form, form.typed)
    says('GET', form.path, { message: 'Gerade nicht.' }, 503)
    await act(() => queries.invalidateQueries())
    expect((await screen.findByText(/ließ sich nicht laden/)).textContent).toContain(
      'Ändern lässt es sich erst wieder',
    )
    expect(fieldOf(form)?.value).toBe(form.typed)
    expect([held(fieldOf(form)), held(buttonOf(form))]).toEqual([true, true])

    says('GET', form.path, form.before)
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(screen.queryByText(/ließ sich nicht laden/)).toBeNull()
    })
    expect(fieldOf(form)?.value).toBe(form.typed)
    expect([held(fieldOf(form)), held(buttonOf(form))]).toEqual([false, false])
  })
})

describe('a switch of the settings', () => {
  it.each([
    [MailSettingsScreen, 'Regiebericht nach der Unterschrift'],
    [MarkupSettingScreen, 'Metallzuschlag'],
  ] as const)('is held until its new state is read (%#)', async (Screen, title) => {
    says('GET', '/settings/parameters', [])
    says('GET', '/settings/mail', { configured: true, from: 'info@nord.example.de' })
    says('GET', '/settings/mail/server', { server: null })
    says('GET', '/settings/letterhead', letterhead)
    says('POST', '/settings/parameters', {}, 201)

    const person = open(Screen)
    const heading = await screen.findByRole('heading', { name: new RegExp(title) })
    const section = within(heading.closest('section') as HTMLElement)

    holding = (path) => path === '/settings/parameters'
    await person.click(section.getByRole('button', { name: /schalten$/ }))
    await waitFor(() => {
      expect(letGo.length).toBeGreaterThan(0)
    })

    const button = section.getByRole('button', { name: 'Einen Moment' })

    expect(held(button)).toBe(true)
    await person.click(button)
    expect(written()).toBe(1)
  })
})

/**
 * Set by somebody else after it was read (#1370): the server refuses, and the
 * form shows what applies now, before it goes out over that.
 */
describe('a setting somebody else has changed since it was read', () => {
  const theirs = (key: string, value: number) => ({
    id: 'theirs',
    key,
    validFrom: '2026-09-22',
    validUntil: null,
    value,
    note: null,
  })
  const refusal = 'Es ist inzwischen ein Wert ab 22.09.2026 gespeichert.'
  const refuses = (now: object) => {
    says('POST', '/settings/parameters', { message: refusal }, 409)
    says('GET', '/settings/parameters', [now])
  }
  const lastSent = () => calls.filter((call) => call.method === 'POST').at(-1)?.body

  beforeEach(() => {
    says('GET', '/settings/parameters', [])
    says('GET', '/settings/mail', { configured: true, from: 'info@nord.example.de' })
    says('GET', '/settings/mail/server', { server: null })
    says('GET', '/settings/letterhead', letterhead)
  })

  it.each([
    ['the payment term', theirs('invoice.payment_term_days', 21), /^21 Tage/],
    ['the markup on material', theirs('material.markup_basis_points', 1_500), /15 %/],
    ['a surcharge of an emergency call', theirs('emergency.weekend_flat_cents', 6_000), /60,00 €/],
  ] as const)('is shown and gone over at the second click: %s', async (name, now, shows) => {
    const form = forms.find((each) => each.name === name)

    if (form === undefined) {
      throw new Error(`There is no form for ${name}.`)
    }

    const person = open(form.Screen)

    await waitFor(() => {
      expect(fieldOf(form)).toBeDefined()
    })
    await type(person, form, form.typed)
    expect(partOf(form).queryByText(shows)).toBeNull()
    refuses(now)
    await person.click(buttonOf(form))
    expect(await partOf(form).findByText(refusal)).toBeTruthy()
    expect(lastSent()).toMatchObject({ key: now.key, over: null })
    expect((await partOf(form).findAllByText(shows)).length).toBeGreaterThan(0)
    expect(fieldOf(form)?.value).toBe(form.typed)

    says('POST', '/settings/parameters', {}, 201)

    const before = written()

    await person.click(buttonOf(form))
    await waitFor(() => {
      expect(written()).toBe(before + (form.writes ?? 1))
    })

    const [first, ...others] = calls
      .filter((call) => call.method !== 'GET')
      .slice(before)
      .map((call) => call.body)

    expect(first).toMatchObject({ key: now.key, from: '2026-09-23', over: 'theirs' })

    // Each setting over its own period: of the others there was none.
    for (const other of others) {
      expect(other).toMatchObject({ over: null })
    }
  })

  it.each([
    [MailSettingsScreen, 'Regiebericht nach der Unterschrift', 'report.mail_on_signature'],
    [MarkupSettingScreen, 'Metallzuschlag', 'material.markup_on_metal'],
  ] as const)('is not switched back by who wanted the same (%#)', async (Screen, title, key) => {
    const person = open(Screen)
    const heading = await screen.findByRole('heading', { name: new RegExp(title) })
    const section = within(heading.closest('section') as HTMLElement)

    refuses(theirs(key, 1))
    await person.click(await section.findByRole('button', { name: 'Einschalten' }))
    expect(await section.findByRole('button', { name: 'Ausschalten' })).toBeTruthy()
    expect(section.getByText(refusal)).toBeTruthy()
    expect(lastSent()).toMatchObject({ key, value: 1, over: null })
    expect(written()).toBe(1)
  })
})

describe('the surcharges of an emergency call', () => {
  it('go on saying the day they were saved for, though the next change begins later', async () => {
    const [form] = forms.filter((each) => each.Screen === EmergencySurchargesScreen)

    if (form === undefined) {
      throw new Error('The form is missing.')
    }

    says('GET', form.path, [])
    says('POST', form.path, {}, 201)

    const person = open(form.Screen)

    await waitFor(() => {
      expect(fieldOf(form)).toBeDefined()
    })
    await type(person, form, '45')
    says('GET', form.path, [
      {
        id: 'p-1',
        key: 'emergency.weekend_flat_cents',
        validFrom: '2026-09-22',
        validUntil: null,
        value: 4_500,
        note: null,
      },
    ])
    await person.click(buttonOf(form))
    expect(await partOf(form).findByText(/45,00 € je Einsatz seit dem 22\.09\.2026/)).toBeTruthy()
    expect(partOf(form).getByText('Gespeichert, gilt ab dem 22.09.2026.')).toBeTruthy()
  })

  it('are read anew also where a save stopped halfway', async () => {
    says('GET', '/settings/parameters', [])
    says('POST', '/settings/parameters', { message: 'Gerade nicht.' }, 503)

    const person = open(EmergencySurchargesScreen)
    const [button] = await screen.findAllByRole('button', { name: 'Speichern' })
    const before = calls.filter((call) => call.path === '/settings/parameters').length

    if (button === undefined) {
      throw new Error('There is no button to save with.')
    }

    await person.click(button)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(calls.slice(-1)).toMatchObject([{ path: '/settings/parameters', method: 'GET' }])
    expect(calls.filter((call) => call.path === '/settings/parameters')).toHaveLength(before + 2)
  })
})

describe('the letterhead', () => {
  it('keeps what is typed when a logo comes in', async () => {
    says('GET', '/settings/letterhead', letterhead)

    const person = open(LetterheadScreen)

    await person.type(await screen.findByLabelText('BIC'), 'COBADEFFXXX')
    says('GET', '/settings/letterhead', {
      ...letterhead,
      logo: { mediaType: 'image/png', sizeBytes: 1_024 },
    })
    await act(() => queries.invalidateQueries())
    expect(await screen.findByText('Anderes Logo wählen')).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('BIC').value).toBe('COBADEFFXXX')
  })
})

describe('the holidays', () => {
  const path = '/holidays?year=2026'

  it('show the state that was saved, held until it is read', async () => {
    says('GET', path, holidays('DE-BY', []))
    says('PUT', '/holidays', {})

    const person = open(HolidaysScreen)
    const local = () => screen.getByRole('checkbox', { name: /Mariä Himmelfahrt/ })

    await person.click(await screen.findByRole('checkbox', { name: /Mariä Himmelfahrt/ }))
    says('GET', path, holidays('DE-BY', ['local_holiday.assumption_day']))
    holding = (asked) => asked === path
    await person.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(letGo).toHaveLength(1)
    })
    expect([held(local()), held(screen.getByRole('button', { name: 'Speichern' }))]).toEqual([
      true,
      true,
    ])
    expect((local() as HTMLInputElement).checked).toBe(true)
    holding = null
    act(() => {
      letGo.forEach((go) => {
        go()
      })
    })
    await waitFor(() => {
      expect(held(local())).toBe(false)
    })
    expect((local() as HTMLInputElement).checked).toBe(true)
    expect(written()).toBe(1)
  })

  it('say that they did not come, and not that there is no state', async () => {
    says('GET', path, { message: 'Gerade nicht.' }, 503)
    open(HolidaysScreen)
    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    expect(screen.queryByText(/Ohne Bundesland/)).toBeNull()
  })

  it('stay as they were read where reading them anew failed, held until it works', async () => {
    says('GET', path, holidays('DE-BY', []))

    const person = open(HolidaysScreen)

    await person.click(await screen.findByRole('checkbox', { name: /Mariä Himmelfahrt/ }))
    says('GET', path, { message: 'Gerade nicht.' }, 503)
    await act(() => queries.invalidateQueries())
    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()

    const local = screen.getByRole<HTMLInputElement>('checkbox', { name: /Mariä Himmelfahrt/ })

    expect(local.checked).toBe(true)
    expect([held(local), held(screen.getByRole('button', { name: 'Speichern' }))]).toEqual([
      true,
      true,
    ])
  })
})
