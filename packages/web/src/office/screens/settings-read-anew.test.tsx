import { reportDefinition } from '@opengewerk/domain'
import { holdAnswer } from '@opengewerk/platform-web/testing'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { ChartScreen } from './chart.js'
import { DunningLevelsScreen } from './dunning-levels.js'
import { ReminderCard } from './dunning-notice.js'
import { EmergencySurchargesScreen } from './emergency-surcharges.js'
import { HolidaysScreen } from './holidays.js'
import { LetterheadScreen } from './letterhead.js'
import { MailSettingsScreen } from './mail-settings.js'
import { MarkupSettingScreen } from './markup-setting.js'
import { NumberRangesScreen } from './number-ranges.js'
import { PaymentTermScreen } from './payment-term.js'
import { PayrollSettingsScreen } from './payroll-settings.js'
import { ReportFieldsScreen } from './report-fields.js'
import { TaxScreen } from './taxes.js'
import { WageSupplementsScreen } from './wage-supplements.js'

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
  vi.restoreAllMocks()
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
  paper: { active: null, draft: null },
}
const parameter = (key: string, value: number) => ({
  id: 'p-1',
  key,
  validFrom: '2026-09-22',
  validUntil: null,
  value,
  note: null,
})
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
  /** What is read once it is saved and how that stands there, where the field follows it. */
  readonly after?: { readonly read: unknown; readonly shown: string }
  /** The title of the section with the form, where a page has several. */
  readonly section?: string
  readonly label: string
  readonly typed: string
  readonly button?: string
  /** Where it is written, if not where it is read. */
  readonly writtenAt?: string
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
    after: { read: [parameter('invoice.payment_term_days', 30)], shown: '30' },
    saved: /^Gespeichert\. Belege/,
  },
  {
    name: 'the markup on material',
    Screen: MarkupSettingScreen,
    path: '/settings/parameters',
    before: [],
    label: 'Aufschlag',
    typed: '25',
    after: { read: [parameter('material.markup_basis_points', 2_500)], shown: '25' },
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
    after: {
      read: [parameter('emergency.weekend_flat_cents', 4_500)],
      shown: '45,00',
    },
    writtenAt: '/settings/parameters/together',
    saved: /^Gespeichert, gilt ab dem 22\.09\.2026\.$/,
  },
  {
    name: 'the levels of the reminders',
    Screen: DunningLevelsScreen,
    path: '/dunning/levels',
    before: levels,
    label: 'Gebühr Verbraucher',
    typed: '3,00',
    after: {
      read: levels.map((level) => ({ ...level, feeConsumerCents: 300 })),
      shown: '3,00',
    },
    saved: /^Gespeichert\.$/,
  },
  {
    name: 'the fields of the reports',
    Screen: ReportFieldsScreen,
    path: '/settings/report-fields',
    before: reportFields(2, 'Wetter'),
    label: 'Beschriftung',
    typed: 'Anfahrt',
    after: { read: reportFields(3, 'Anfahrt'), shown: 'Anfahrt' },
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
  // Our button does nothing then; a field that only says so is still open.
  (element.tagName === 'BUTTON'
    ? element.getAttribute('aria-disabled') === 'true'
    : // A box takes a press all the same where it only says so.
      element.getAttribute('type') !== 'checkbox' && element.hasAttribute('readonly'))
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
    says('POST', form.writtenAt ?? form.path, {}, 201)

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
    expect(written()).toBe(1)

    holding = null
    says('GET', form.path, form.after?.read ?? form.before)
    act(() => {
      letGo.forEach((go) => {
        go()
      })
    })
    await waitFor(() => {
      expect(held(fieldOf(form))).toBe(false)
    })
    expect(fieldOf(form)?.value).toBe(form.after?.shown ?? form.typed)
    expect(partOf(form).getByText(form.saved)).toBeTruthy()
    // Typed on, what stands there is not what was saved.
    await type(person, form, form.typed === '30' ? '31' : '7')
    expect(partOf(form).queryByText(form.saved)).toBeNull()
  })

  it.each([
    ['somebody asked for it again', false],
    ['it was saved', true],
  ])(
    'keeps what is typed where the state could not be read after %s, held until it is',
    async (_, saved) => {
      const person = await opened()

      await type(person, form, form.typed)
      says('GET', form.path, { message: 'Gerade nicht.' }, 503)

      if (saved) {
        await person.click(buttonOf(form))
      } else {
        await act(() => queries.invalidateQueries())
      }

      expect((await screen.findByText(/ließ sich nicht laden/)).textContent).toContain(
        'Ändern lässt es sich erst wieder',
      )
      expect(fieldOf(form)?.value).toBe(form.typed)
      expect([held(fieldOf(form)), held(buttonOf(form))]).toEqual([true, true])
      expect(written()).toBe(saved ? 1 : 0)
      // What was saved is said to be, also while the new state is missing.
      expect(partOf(form).queryByText(form.saved) !== null).toBe(saved)

      const after = saved ? form.after : undefined

      says('GET', form.path, after?.read ?? form.before)
      await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
      await waitFor(() => {
        expect(screen.queryByText(/ließ sich nicht laden/)).toBeNull()
      })
      expect(fieldOf(form)?.value).toBe(after?.shown ?? form.typed)
      // With what stands there in the field, some of them have nothing to save.
      expect([held(fieldOf(form)), !saved && held(buttonOf(form))]).toEqual([false, false])
    },
  )
})

/** The reading after the save says what stands, also where it is what stood there before. */
describe.each([
  { name: 'the payment term', before: [parameter('invoice.payment_term_days', 21)], shown: '21' },
  {
    name: 'the markup on material',
    before: [parameter('material.markup_basis_points', 2_000)],
    shown: '20',
  },
  { name: 'the levels of the reminders', before: levels, shown: '0,00' },
  { name: 'the fields of the reports', before: reportFields(2, 'Wetter'), shown: 'Wetter' },
])('$name, set back by somebody else while it was saved', ({ name, before, shown }) => {
  it('shows the old value again, and does not call it saved', async () => {
    const form = forms.find((each) => each.name === name)

    if (form === undefined) {
      throw new Error(`There is no form ${name}.`)
    }

    says('GET', form.path, before)
    says('PUT', form.path, form.after?.read ?? {})
    says('POST', form.path, {}, 201)

    const person = open(form.Screen)

    await waitFor(() => {
      expect(fieldOf(form)?.value).toBe(shown)
    })
    await type(person, form, form.typed)
    await person.click(buttonOf(form))
    await waitFor(() => {
      expect([written(), held(fieldOf(form))]).toEqual([1, false])
    })
    expect(fieldOf(form)?.value).toBe(shown)
    expect(screen.queryByText(form.saved)).toBeNull()
  })
})

describe('the levels of the reminders, once they are saved', () => {
  const path = '/dunning/levels'
  const fee = () => screen.getByLabelText<HTMLInputElement>('Gebühr Verbraucher')
  const reads = (feeConsumerCents: number) => {
    says(
      'GET',
      path,
      levels.map((level) => ({ ...level, feeConsumerCents })),
    )
  }
  const saves = async (typed: string, read: number) => {
    says('GET', path, levels)
    says('PUT', path, {})

    const person = open(DunningLevelsScreen)

    await screen.findByLabelText('Gebühr Verbraucher')
    await person.clear(fee())
    await person.type(fee(), typed)
    reads(read)
    await person.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect([written(), held(fee())]).toEqual([1, false])
    })
  }

  it('are saved also where only the way they are written was changed', async () => {
    await saves('0', 0)
    expect(fee().value).toBe('0,00')
    expect(screen.getByText('Gespeichert.')).toBeTruthy()
    // Nothing was changed by it, so the next change is somebody else's.
    reads(500)
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(fee().value).toBe('5,00')
    })
    expect(screen.queryByText('Gespeichert.')).toBeNull()
  })

  it('are called saved also where other ones were read while they were on their way', async () => {
    const answers = globalThis.fetch
    let release: () => void = () => undefined
    const released = new Promise<void>((resolve) => {
      release = resolve
    })

    vi.stubGlobal('fetch', async (asked: string, init?: RequestInit) => {
      const answer = await answers(asked, init)

      if (init?.method === 'PUT') {
        await released
      }

      return answer
    })
    reads(0)
    says('PUT', path, {})

    const person = open(DunningLevelsScreen)

    await screen.findByLabelText('Gebühr Verbraucher')
    await person.clear(fee())
    await person.type(fee(), '3')
    await person.click(screen.getByRole('button', { name: 'Speichern' }))
    reads(500)
    await act(() => queries.invalidateQueries())
    reads(300)
    release()
    await waitFor(() => {
      expect([fee().value, held(fee())]).toEqual(['3,00', false])
    })
    expect(screen.getByText('Gespeichert.')).toBeTruthy()
  })

  it('are not called saved beside what somebody else has set since', async () => {
    await saves('3', 500)
    expect(fee().value).toBe('5,00')
    expect(screen.queryByText('Gespeichert.')).toBeNull()
  })

  it('are called saved until somebody else changes them, also much later', async () => {
    await saves('3', 300)
    expect(screen.getByText('Gespeichert.')).toBeTruthy()
    reads(500)
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(fee().value).toBe('5,00')
    })
    expect(screen.queryByText('Gespeichert.')).toBeNull()
  })
})

const reminder = {
  levelPosition: 1,
  levelName: 'Zahlungserinnerung',
  payUntil: '2026-10-06',
  text: 'Bitte zahlen.',
  invoiceIds: [],
  figures: null,
  cancels: null,
}
const invoices = {
  key: 'invoice',
  pattern: 'RE-{year}-{number:4}',
  nextValue: 14,
  next: 'RE-2026-0014',
}

/** These are drawn anew for whatever is read, but not in the middle of their own save. */
describe.each([
  {
    name: 'the levels of the reminders',
    Screen: DunningLevelsScreen,
    path: '/dunning/levels',
    writes: ['PUT', '/dunning/levels'],
    before: levels,
    ours: levels.map((level) => ({ ...level, feeConsumerCents: 300 })),
    theirs: levels.map((level) => ({ ...level, feeConsumerCents: 500 })),
    label: 'Gebühr Verbraucher',
    typed: '3,00',
    shown: '5,00',
    refused: '3,00',
    button: 'Speichern',
    saved: 'Gespeichert.',
  },
  {
    name: 'the letterhead',
    Screen: LetterheadScreen,
    path: '/settings/letterhead',
    writes: ['PUT', '/settings/letterhead'],
    before: letterhead,
    ours: { ...letterhead, street: 'Werftweg' },
    theirs: { ...letterhead, street: 'Kaiallee' },
    label: 'Straße',
    typed: 'Werftweg',
    shown: 'Kaiallee',
    refused: 'Werftweg',
    button: 'Briefkopf speichern',
    saved: 'Gespeichert.',
  },
  {
    name: 'a number range',
    Screen: NumberRangesScreen,
    path: '/settings/number-ranges',
    writes: ['PUT', '/settings/number-ranges/invoice'],
    before: [invoices],
    ours: [{ ...invoices, nextValue: 20, next: 'RE-2026-0020' }],
    theirs: [{ ...invoices, nextValue: 30, next: 'RE-2026-0030' }],
    label: 'Nächste Nummer der Rechnungen',
    typed: '20',
    shown: '30',
    // It goes on from what is typed, field by field, as nothing of it is drawn anew.
    refused: '20',
    button: 'Rechnungen speichern',
    saved: /^Gespeichert\. /,
  },
  {
    name: 'the draft of a reminder',
    Screen: () => <ReminderCard documentId="d-7" editable issued={false} />,
    path: '/dunning/notices/d-7',
    writes: ['PATCH', '/dunning/notices/d-7'],
    before: reminder,
    ours: { ...reminder, text: 'Bitte bald zahlen.' },
    theirs: { ...reminder, text: 'Bitte gleich zahlen.' },
    label: 'Text',
    typed: 'Bitte bald zahlen.',
    shown: 'Bitte gleich zahlen.',
    refused: 'Bitte bald zahlen.',
    button: 'Speichern',
    saved: 'Gespeichert.',
  },
])('$name, where somebody else saves while it is on its way', (form) => {
  const [method = '', written = ''] = form.writes
  const box = () => screen.getByRole<HTMLInputElement>('textbox', { name: form.label })
  const readsAgain = async (state: unknown) => {
    says('GET', form.path, state)
    await act(async () => {
      await queries.invalidateQueries({ refetchType: 'active' })
      // What is read is drawn a moment later.
      await new Promise((resolve) => {
        setTimeout(resolve, 20)
      })
    })
  }
  const sentWhileOthersSave = async (
    answer: unknown,
    status: number,
    by: 'mouse' | 'keyboard' = 'mouse',
  ) => {
    says('GET', '/dunning/levels', levels)
    says('GET', form.path, form.before)
    says(method, written, answer, status)

    const person = open(form.Screen)

    await screen.findByRole('textbox', { name: form.label })
    await person.clear(box())
    await person.type(box(), form.typed)

    const release = holdAnswer(method, written)

    if (by === 'keyboard') {
      act(() => {
        screen.getByRole('button', { name: form.button }).focus()
      })
      await person.keyboard('{Enter}')
    } else {
      await person.click(screen.getByRole('button', { name: form.button }))
    }

    await readsAgain(form.theirs)
    expect([box().value, held(box())]).toEqual([form.typed, true])

    return release
  }

  it('stays held with what was sent, and says why it was refused', async () => {
    const release = await sentWhileOthersSave({ message: 'So nicht.' }, 400)

    release()
    expect(await screen.findByText('So nicht.')).toBeTruthy()
    await waitFor(() => {
      expect([box().value, held(box())]).toEqual([form.refused ?? form.shown, false])
    })
    expect(screen.getByText('So nicht.')).toBeTruthy()
  })

  it('gives the focus back to who saves by the keyboard (#1422)', async () => {
    const answer = Array.isArray(form.ours) ? form.ours[0] : form.ours

    says('GET', '/dunning/levels', levels)
    says('GET', form.path, form.before)
    says(method, written, answer)

    const person = open(form.Screen)
    const button = () => screen.getByRole('button', { name: form.button })

    await screen.findByRole('textbox', { name: form.label })
    await person.clear(box())
    await person.type(box(), form.typed)
    act(() => {
      button().focus()
    })
    says('GET', form.path, form.ours)
    await person.keyboard('{Enter}')
    expect(await screen.findByText(form.saved)).toBeTruthy()
    await waitFor(() => {
      expect(held(box())).toBe(false)
    })
    expect(document.activeElement).toBe(button())
  })

  it('gives no focus back to who has clicked past the form meanwhile (#1422)', async () => {
    const answer = Array.isArray(form.ours) ? form.ours[0] : form.ours
    const release = await sentWhileOthersSave(answer, 200, 'keyboard')

    await userEvent.click(document.body)
    act(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur()
      }
    })
    says('GET', form.path, form.ours)
    release()
    await waitFor(() => {
      expect(held(box())).toBe(false)
    })
    expect(document.activeElement).toBe(document.body)

    // That was then: the next save by the keyboard has it back.
    says(method, written, answer)
    await userEvent.clear(box())
    await userEvent.type(box(), form.shown)
    act(() => {
      screen.getByRole('button', { name: form.button }).focus()
    })
    says('GET', form.path, form.theirs)

    const releaseAgain = holdAnswer(method, written)

    await userEvent.keyboard('{Enter}')
    await waitFor(() => {
      expect(held(box())).toBe(true)
    })
    releaseAgain()
    await waitFor(() => {
      expect([box().value, held(box())]).toEqual([form.shown, false])
    })
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: form.button }))
    })
  })

  it('leaves the focus with who went somewhere else meanwhile (#1422)', async () => {
    const answer = Array.isArray(form.ours) ? form.ours[0] : form.ours
    const release = await sentWhileOthersSave(answer, 200, 'keyboard')
    const elsewhere = document.createElement('button')

    document.body.append(elsewhere)
    act(() => {
      elsewhere.focus()
    })
    says('GET', form.path, form.ours)
    release()
    await waitFor(() => {
      expect(held(box())).toBe(false)
    })
    expect(document.activeElement).toBe(elsewhere)
    elsewhere.remove()
  })

  it('stays held until its own state is there, and says that it is saved', async () => {
    const answer = Array.isArray(form.ours) ? form.ours[0] : form.ours
    const release = await sentWhileOthersSave(answer, 200)

    says('GET', form.path, form.ours)
    release()
    expect(await screen.findByText(form.saved)).toBeTruthy()
    await waitFor(() => {
      expect(held(box())).toBe(false)
    })
    expect(box().value).toBe(form.typed)
    expect(screen.getByText(form.saved)).toBeTruthy()
  })

  it.each([
    ['what stood there before', form.before],
    ['something else', form.theirs],
  ])('shows %s, and does not call it saved, where that was set after it', async (_, state) => {
    const answer = Array.isArray(form.ours) ? form.ours[0] : form.ours

    says('GET', '/dunning/levels', levels)
    says('GET', form.path, form.before)
    open(form.Screen)

    const before = (await screen.findByRole<HTMLInputElement>('textbox', { name: form.label }))
      .value

    cleanup()
    queries.clear()

    const release = await sentWhileOthersSave(answer, 200)

    says('GET', form.path, state)
    release()
    await waitFor(() => {
      expect([box().value, held(box())]).toEqual([
        state === form.before ? before : form.shown,
        false,
      ])
    })

    // It names the number that was saved, and no field beside it.
    if (form.name !== 'a number range') {
      expect(screen.queryByText(form.saved)).toBeNull()
    }
  })

  // The card of a reminder goes with the page of its document, and what it saves with it.
  it.runIf(form.name !== 'the draft of a reminder')(
    'is held as well for whoever leaves the page and comes back before the answer',
    async () => {
      const release = await sentWhileOthersSave(
        Array.isArray(form.ours) ? form.ours[0] : form.ours,
        200,
      )

      cleanup()
      open(form.Screen)
      await screen.findByRole('textbox', { name: form.label })
      expect(held(box())).toBe(true)
      expect(held(screen.getByRole('button', { name: /speichern$|^Einen Moment$/i }))).toBe(true)
      says('GET', form.path, form.ours)
      release()
      await waitFor(() => {
        expect([box().value, held(box())]).toEqual([form.typed, false])
      })
    },
  )
})

describe('the draft of a reminder, set to another level', () => {
  it.each([
    ['is said to be saved, with the standard words of the level', 'Bitte jetzt zahlen.', true],
    ['is not, where somebody else has written other words since', 'Bitte morgen zahlen.', false],
  ])('%s', async (_, read, saved) => {
    const second = {
      ...reminder,
      levelPosition: 2,
      levelName: 'Mahnung',
      text: 'Bitte jetzt zahlen.',
    }

    says('GET', '/dunning/levels', [
      { ...levels[0], position: 1, name: 'Zahlungserinnerung' },
      { ...levels[0], position: 2, name: 'Mahnung' },
    ])
    says('GET', '/dunning/notices/d-7', reminder)
    says('PATCH', '/dunning/notices/d-7', { id: 'd-7', text: second.text })

    const person = open(() => <ReminderCard documentId="d-7" editable issued={false} />)

    await screen.findByRole('option', { name: 'Mahnung' })
    await person.selectOptions(screen.getByLabelText('Stufe'), 'Mahnung')
    says('GET', '/dunning/notices/d-7', { ...second, text: read })
    await person.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLTextAreaElement>('Text').value).toBe(read)
      expect(held(screen.getByLabelText('Text'))).toBe(false)
    })
    expect(screen.queryByText('Gespeichert.') !== null).toBe(saved)
  })

  it.each([
    // Nobody answered, and the draft may stand at the second level by now.
    [502, [2, 1, undefined]],
    // Refused, the first level never was another one.
    [400, [2, undefined, undefined]],
  ])(
    'sends the level set back only after a %i left open what stands (#1522)',
    async (status, sent) => {
      says('GET', '/dunning/levels', [
        { ...levels[0], position: 1, name: 'Zahlungserinnerung' },
        { ...levels[0], position: 2, name: 'Mahnung' },
      ])
      says('GET', '/dunning/notices/d-7', reminder)
      says('PATCH', '/dunning/notices/d-7', { message: 'Gerade nicht.' }, status)

      const through = globalThis.fetch
      const asked: unknown[] = []

      vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          asked.push((JSON.parse(String(init.body)) as { levelPosition?: number }).levelPosition)
        }

        return through(path, init)
      })

      const person = open(() => <ReminderCard documentId="d-7" editable issued={false} />)
      const save = async () => {
        await person.click(screen.getByRole('button', { name: 'Speichern' }))
      }

      await screen.findByRole('option', { name: 'Mahnung' })
      await person.selectOptions(screen.getByLabelText('Stufe'), 'Mahnung')
      await save()
      await screen.findByRole('alert')
      says('PATCH', '/dunning/notices/d-7', { id: 'd-7' })
      await person.selectOptions(screen.getByLabelText('Stufe'), 'Zahlungserinnerung')
      await save()
      await screen.findByText('Gespeichert.')
      // Answered, it is known again.
      await save()
      await waitFor(() => {
        expect(asked).toEqual(sent)
      })
    },
  )
})

/** The fields of the reports are a version as a whole, so they are followed as a whole. */
describe('the fields of the reports, saved by somebody else meanwhile', () => {
  const path = '/settings/report-fields'
  const label = () => screen.getByLabelText<HTMLInputElement>('Beschriftung')
  const next = async (version: number, name: string) => {
    says('GET', path, { message: 'Gerade nicht.' }, 503)
    await act(() => queries.invalidateQueries())
    await screen.findByText(/ließ sich nicht laden/)
    says('GET', path, reportFields(version, name))
    await act(() => queries.invalidateQueries())
    await screen.findByRole('heading', { name: `Fassung ${String(version)}` })
  }

  it('show there where nobody types, also after a save of ones own', async () => {
    says('GET', path, reportFields(2, 'Wetter'))

    const person = open(ReportFieldsScreen)

    await screen.findByLabelText('Beschriftung')
    await next(3, 'Anfahrt')
    expect(label().value).toBe('Anfahrt')

    await person.clear(label())
    await person.type(label(), 'Boden ')
    says('PUT', path, reportFields(4, 'Boden'))
    says('GET', path, reportFields(4, 'Boden'))
    await person.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText(/^Gespeichert als Fassung/)
    await waitFor(() => {
      expect(label().value).toBe('Boden')
    })

    await next(5, 'Gerüst')
    expect(label().value).toBe('Gerüst')
    expect(screen.queryByText(/^Gespeichert/)).toBeNull()
  })

  it('leave what is typed', async () => {
    says('GET', path, reportFields(2, 'Wetter'))

    const person = open(ReportFieldsScreen)

    await person.type(await screen.findByLabelText('Beschriftung'), ' am Morgen')
    await next(3, 'Anfahrt')
    expect(label().value).toBe('Wetter am Morgen')
  })

  it('leave the options of a choice as well, where only its name is typed', async () => {
    const withOptions = (version: number, options: readonly string[]) => ({
      definition: reportDefinition(version, [
        {
          kind: 'choice',
          key: 'field_1',
          label: 'Wetter',
          options: options.map((label) => ({ value: label.toLowerCase(), label })),
        },
      ]),
    })

    says('GET', path, withOptions(2, ['trocken', 'Regen']))

    const person = open(ReportFieldsScreen)

    await person.type(await screen.findByLabelText('Beschriftung'), ' am Morgen')
    says('GET', path, withOptions(3, ['Sonne', 'Schnee']))
    await act(() => queries.invalidateQueries())
    await screen.findByRole('heading', { name: 'Fassung 3' })
    expect(label().value).toBe('Wetter am Morgen')
    expect(screen.getByLabelText<HTMLTextAreaElement>('Möglichkeiten').value).toBe('trocken\nRegen')
  })
})

/** The day of saving counts, not the one the page was opened on (#1378). */
describe('a page of the settings left open over midnight', () => {
  const opened = async (Screen: ComponentType) => {
    says('GET', '/settings/parameters', [])
    says('GET', '/settings/mail', { configured: true, from: 'info@nord.example.de' })
    says('GET', '/settings/mail/server', { server: null })
    says('GET', '/settings/letterhead', letterhead)
    says('POST', '/settings/parameters', {}, 201)

    return open(Screen)
  }
  const midnight = () => {
    vi.setSystemTime(new Date('2026-09-23T10:00:00Z'))
  }
  const sentFrom = async () => {
    await waitFor(() => {
      expect(written()).toBe(1)
    })

    return (calls.find(({ method }) => method === 'POST')?.body as { from: string }).from
  }

  it.each(
    forms.filter(({ name }) => ['the payment term', 'the markup on material'].includes(name)),
  )('saves $name from the new day on', async (form) => {
    const person = await opened(form.Screen)

    await waitFor(() => {
      expect(fieldOf(form)).toBeDefined()
    })
    await type(person, form, form.typed)
    midnight()
    await person.click(buttonOf(form))
    expect(await sentFrom()).toBe('2026-09-23')
  })

  it.each([
    [PaymentTermScreen, 'Vorgabe für jeden Beleg'],
    [MarkupSettingScreen, 'Aufschlag auf Material'],
    [MarkupSettingScreen, 'Metallzuschlag'],
    [MailSettingsScreen, 'Regiebericht nach der Unterschrift'],
  ] as const)('says the new day by itself (%#)', async (Screen, title) => {
    const clocks: (() => void)[] = []
    const { setInterval: started } = globalThis

    vi.spyOn(globalThis, 'setInterval').mockImplementation(((tick: () => void, every?: number) => {
      if (every === 30_000) {
        clocks.push(tick)
      }

      return started(tick, every)
    }) as typeof setInterval)
    await opened(Screen)

    // The page may be called as its section, and stands there before it.
    const section = await waitFor(() => {
      const [found] = screen
        .getAllByRole('heading', { name: new RegExp(title) })
        .flatMap((heading) => heading.closest('section') ?? [])

      if (found === undefined) {
        throw new Error(`There is no section ${title}.`)
      }

      return within(found)
    })

    expect(await section.findByText(/^Gilt ab dem 22\.09\.2026/)).toBeTruthy()
    midnight()
    act(() => {
      clocks.forEach((tick) => {
        tick()
      })
    })
    expect(section.getByText(/^Gilt ab dem 23\.09\.2026/)).toBeTruthy()
  })

  it.each([
    [MailSettingsScreen, 'Regiebericht nach der Unterschrift'],
    [MarkupSettingScreen, 'Metallzuschlag'],
  ] as const)('switches from the new day on (%#)', async (Screen, title) => {
    const person = await opened(Screen)
    const heading = await screen.findByRole('heading', { name: new RegExp(title) })
    const section = within(heading.closest('section') as HTMLElement)
    const button = await section.findByRole('button', { name: 'Einschalten' })

    midnight()
    await person.click(button)
    expect(await sentFrom()).toBe('2026-09-23')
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
    holding = null
    act(() => {
      letGo.forEach((go) => {
        go()
      })
    })
    await waitFor(() => {
      expect(held(section.getByRole('button', { name: /schalten$/ }))).toBe(false)
    })
  })
})

/**
 * Where only the answer gets lost, what is read after it says whether the setting
 * was kept (opengewerk#1365): "not saved" beside the new value would be wrong.
 */
describe.each([
  { name: 'the payment term', Screen: PaymentTermScreen, label: 'Tage', typed: '30' },
  {
    name: 'the markup on material',
    Screen: MarkupSettingScreen,
    label: 'Aufschlag',
    typed: '22.5',
  },
  { name: 'the metal surcharge', Screen: MarkupSettingScreen, section: 'Metallzuschlag' },
  {
    name: 'a mail that goes by itself',
    Screen: MailSettingsScreen,
    section: 'Regiebericht nach der Unterschrift',
  },
  {
    name: 'the small business rule',
    Screen: TaxScreen,
    label: 'Grundlage zur Kleinunternehmerregelung',
    typed: 'Umsatz laut Buchhaltung',
    button: 'Kleinunternehmerregelung erklären',
  },
  {
    name: 'the transition to the e-invoice',
    Screen: TaxScreen,
    label: 'Grundlage der Erklärung',
    typed: 'Umsatz laut Buchhaltung',
    button: 'Übergang erklären',
  },
  {
    name: 'the supplements of the wage',
    Screen: WageSupplementsScreen,
    label: 'Nacht',
    typed: '25',
  },
] as readonly {
  readonly name: string
  readonly Screen: ComponentType
  readonly section?: string
  readonly label?: string
  readonly typed?: string
  readonly button?: string
}[])('$name, saved with the answer lost', ({ Screen, section, label, typed, button }) => {
  interface Sent {
    readonly key: string
    readonly from: string
    readonly value: number
    readonly note: string | null
  }

  it.each([
    ['is called saved where it was kept', 503, {}, true],
    ['is not where it was not', 503, null, false],
    ['is not where somebody else set another value', 503, { value: 7 }, false],
    ['is not where it stands from another day', 503, { from: '2026-09-21' }, false],
    ['is not where it stands for another reason', 503, { note: 'von jemand anderem' }, false],
    ['is not where the server said no', 409, {}, false],
  ] as const)('%s', async (_, status, other, saved) => {
    says('GET', '/settings/parameters', [])
    says('GET', '/settings/mail', { configured: true, from: 'info@nord.example.de' })
    says('GET', '/settings/mail/server', { server: null })
    says('GET', '/settings/letterhead', letterhead)
    says('POST', '/settings/parameters', { message: 'Das ging nicht.' }, status)
    says('POST', '/settings/parameters/together', { message: 'Das ging nicht.' }, status)

    const person = open(Screen)
    const field = label === undefined ? null : await screen.findByLabelText(label)

    if (field !== null && typed !== undefined) {
      await person.clear(field)
      await person.type(field, typed)
    }

    const from =
      section === undefined
        ? null
        : await screen.findByRole('heading', { name: new RegExp(section) })
    const form = field?.closest('form') ?? field?.closest('section') ?? from?.closest('section')
    const part = within(form as HTMLElement)
    const press = part.getAllByRole('button', { name: button ?? /^(Speichern|Einschalten)$/ })[0]

    holding = (path) => path === '/settings/parameters'
    await person.click(press as HTMLElement)
    await waitFor(() => {
      expect(letGo.length).toBeGreaterThan(0)
    })

    const body = calls.find(({ method }) => method === 'POST')?.body as
      Sent | { readonly settings: readonly Sent[] }
    const sent = 'settings' in body ? body.settings : [body]

    expect(sent).toHaveLength(1)
    says(
      'GET',
      '/settings/parameters',
      other === null
        ? []
        : sent
            .map((each) => ({ ...each, ...other }))
            .map(({ key, from: validFrom, value, note }) => ({
              ...parameter(key, value),
              validFrom,
              note,
            })),
    )
    holding = null
    act(() => {
      letGo.forEach((go) => {
        go()
      })
    })
    // The same button may say something else by now.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Einen Moment' })).toBeNull()
      expect(field === null || !held(field) || !field.isConnected).toBe(true)
    })
    expect(screen.queryByText(/^Gespeichert/) !== null).toBe(saved)
    expect(screen.queryByRole('alert') === null).toBe(saved)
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
  const refuses = (now: object, at = '/settings/parameters') => {
    says('POST', at, { message: refusal }, 409)
    says('GET', '/settings/parameters', [now])
  }
  /** The settings of the last request, alone or several together. */
  const lastSent = () => {
    const body = calls.filter((call) => call.method === 'POST').at(-1)?.body

    return (body as { readonly settings?: readonly unknown[] } | undefined)?.settings ?? [body]
  }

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
    refuses(now, form.writtenAt)
    await person.click(buttonOf(form))
    expect(await partOf(form).findByText(refusal)).toBeTruthy()
    expect(lastSent()[0]).toMatchObject({ key: now.key, over: null })
    expect((await partOf(form).findAllByText(shows)).length).toBeGreaterThan(0)
    expect(fieldOf(form)?.value).toBe(form.typed)

    says('POST', form.writtenAt ?? '/settings/parameters', {}, 201)
    await person.click(buttonOf(form))
    await waitFor(() => {
      expect(written()).toBe(2)
    })

    const [first, ...others] = lastSent()

    expect(first).toMatchObject({ key: now.key, from: '2026-09-23', over: 'theirs' })

    // Each setting over its own period: of the others there was none.
    for (const other of others) {
      expect(other).toMatchObject({ over: null })
    }
  })

  it.each([
    ['is shown where its own answer got lost', 503, 2],
    ['is not asked for where it was refused for itself', 400, 1],
  ] as const)('%s', async (_, status, reads) => {
    const [form] = forms

    if (form === undefined) {
      throw new Error('There is no form.')
    }

    const person = open(form.Screen)

    await waitFor(() => {
      expect(fieldOf(form)).toBeDefined()
    })
    await type(person, form, '30')
    says('POST', form.path, { message: 'So nicht.' }, status)
    says('GET', form.path, [theirs('invoice.payment_term_days', 30)])
    await person.click(buttonOf(form))
    await waitFor(() => {
      expect(written()).toBe(1)
      expect(queries.isFetching()).toBe(0)
      expect(held(fieldOf(form))).toBe(false)
    })
    expect(calls.filter(({ method, path }) => method === 'GET' && path === form.path)).toHaveLength(
      reads,
    )
    expect(screen.queryByText(/^30 Tage seit dem 22\.09\.2026/) !== null).toBe(reads === 2)
    expect(screen.queryByText('So nicht.') !== null).toBe(status === 400)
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
    expect(lastSent()).toMatchObject([{ key, value: 1, over: null }])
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
    says('POST', form.writtenAt ?? form.path, {}, 201)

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

  const theirs = (key: string, value: number) => ({
    id: `theirs-${key}`,
    key,
    validFrom: '2026-09-22',
    validUntil: null,
    value,
    note: null,
  })
  const night = async () => {
    const heading = await screen.findByRole('heading', { name: 'Nacht' })

    return within(heading.closest('section') as HTMLElement)
  }
  const sentLast = () => {
    const body = calls.filter((call) => call.method === 'POST').at(-1)?.body

    return (
      body as { settings: { key: string; value: number; over: string | null }[] }
    ).settings.map(({ key, value, over }) => [key, value, over])
  }

  it('follow what somebody else has set meanwhile, where nothing was typed (#1370)', async () => {
    const refusal = 'Es ist inzwischen ein Wert ab 22.09.2026 gespeichert.'

    says('GET', '/settings/parameters', [])
    says('POST', '/settings/parameters/together', { message: refusal }, 409)

    const person = open(EmergencySurchargesScreen)
    const section = await night()
    const valueOf = (label: string) => section.getByLabelText<HTMLInputElement>(label).value

    expect(section.getByText(/Als Nacht gilt 20:00 bis 06:00 Uhr\.$/)).toBeTruthy()
    await person.type(section.getByLabelText('Betrag in €'), '60')
    await person.clear(section.getByLabelText('bis'))
    await person.type(section.getByLabelText('bis'), '07:00')
    says('GET', '/settings/parameters', [
      theirs('emergency.night_from_minute', 1_320),
      theirs('emergency.night_until_minute', 300),
      theirs('emergency.night_basis_points', 2_500),
    ])
    await person.click(section.getByRole('button', { name: 'Speichern' }))
    expect(await section.findByText(refusal)).toBeTruthy()
    // Named where it applies, also where something else was typed over it.
    expect(
      section.getByText(/^25 % auf die Arbeitszeit .* Als Nacht gilt 22:00 bis 05:00 Uhr\.$/),
    ).toBeTruthy()
    expect([valueOf('Betrag in €'), valueOf('Nacht von'), valueOf('bis')]).toEqual([
      '60',
      '22:00',
      '07:00',
    ])

    says('POST', '/settings/parameters/together', {}, 201)
    await person.click(section.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(written()).toBe(2)
    })
    // An amount stays one, though theirs was a percentage.
    expect(sentLast()).toEqual([
      ['emergency.night_flat_cents', 6_000, null],
      ['emergency.night_basis_points', 0, 'theirs-emergency.night_basis_points'],
      ['emergency.night_from_minute', 1_320, 'theirs-emergency.night_from_minute'],
      ['emergency.night_until_minute', 420, 'theirs-emergency.night_until_minute'],
    ])
  })

  it('are read anew also where a save failed', async () => {
    says('GET', '/settings/parameters', [])
    says('POST', '/settings/parameters/together', { message: 'Gerade nicht.' }, 503)

    const person = open(EmergencySurchargesScreen)
    const [button] = await screen.findAllByRole('button', { name: 'Speichern' })
    const reads = () => calls.filter((call) => call.path === '/settings/parameters').length
    const before = reads()

    if (button === undefined) {
      throw new Error('There is no button to save with.')
    }

    await person.click(button)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(calls.slice(-1)).toMatchObject([{ path: '/settings/parameters', method: 'GET' }])
    expect(reads()).toBe(before + 1)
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

  it('are open again once they are read, whatever else goes by them', async () => {
    const beside = '/absences?year=2026'

    says('GET', path, holidays('DE-BY', []))
    says('GET', beside, {})
    says('PUT', '/holidays', {})

    const person = open(HolidaysScreen)

    // As the navigation asks for the leave still to decide.
    act(() => {
      new QueryObserver(queries, {
        queryKey: ['absences', 'overview', 2026],
        queryFn: async () => {
          const answer = await fetch(beside)

          if (!answer.ok) {
            throw new Error('not now')
          }

          return {}
        },
        retry: false,
      }).subscribe(() => {})
    })
    await person.click(await screen.findByRole('checkbox', { name: /Mariä Himmelfahrt/ }))
    says('GET', beside, { message: 'Gerade nicht.' }, 503)
    await person.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.path === beside)).toHaveLength(2)
      expect(held(screen.getByRole('checkbox', { name: /Mariä Himmelfahrt/ }))).toBe(false)
    })
  })

  /** Saves Bavaria over North Rhine-Westphalia. `now` is what stands by the time it is read. */
  const savesBavaria = async (now: ReturnType<typeof holidays>) => {
    const looked = `${path}&state=DE-BY`

    says('GET', path, holidays('DE-NW', []))
    says('GET', looked, { ...holidays('DE-NW', []), shown: 'DE-BY' })
    says('PUT', '/holidays', {})

    const person = open(HolidaysScreen)

    await screen.findByRole('checkbox')
    await person.selectOptions(state(), 'DE-BY')
    await waitFor(() => {
      expect(held(screen.getByRole('button', { name: 'Speichern' }))).toBe(false)
    })
    says('GET', path, now)
    says('GET', looked, { ...now, shown: 'DE-BY' })
    await person.click(screen.getByRole('button', { name: 'Speichern' }))

    return { person, looked }
  }
  const state = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Bundesland' })
  const opened = () =>
    waitFor(() => {
      expect(held(state())).toBe(false)
    })

  it('follow the state of the business again once one is saved (#1365)', async () => {
    const { looked } = await savesBavaria(holidays('DE-BY', []))

    await opened()
    expect(state().value).toBe('DE-BY')
    expect(screen.getByText(/^Gespeichert/)).toBeTruthy()
    // Somebody else sets another one, later on.
    says('GET', path, holidays('DE-HE', []))
    says('GET', looked, { ...holidays('DE-HE', []), shown: 'DE-BY' })
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(state().value).toBe('DE-HE')
    })
    expect(screen.queryByText(/^Gespeichert/)).toBeNull()
    expect(held(screen.getByRole('button', { name: 'Speichern' }))).toBe(true)
  })

  it.each([
    ['another state', holidays('DE-HE', []), 'DE-HE'],
    ['another local holiday', holidays('DE-BY', ['local_holiday.assumption_day']), 'DE-BY'],
  ])('are not called saved beside %s set at the same time (#1365)', async (_, now, shown) => {
    await savesBavaria(now)
    await opened()
    expect(state().value).toBe(shown)
    expect(screen.queryByText(/^Gespeichert/)).toBeNull()
  })

  it('can go back to the state from before where a save came through without its answer (#1522)', async () => {
    says('GET', path, holidays('DE-HE', []))
    says('GET', `${path}&state=DE-BY`, { ...holidays('DE-HE', []), shown: 'DE-BY' })
    says('GET', `${path}&state=DE-HE`, holidays('DE-HE', []))
    says('PUT', '/holidays', { message: 'Gerade nicht.' }, 503)
    // What was read counts as new for a while, as it does in the application.
    queries.setDefaultOptions({ queries: { retry: false, staleTime: 30_000 } })

    const person = open(HolidaysScreen)
    const save = () => screen.getByRole('button', { name: 'Speichern' })
    const asked = (of: string) => calls.filter((call) => call.path === `${path}&state=${of}`)

    await screen.findByRole('button', { name: 'Speichern' })

    // Looked at before, both are read already.
    for (const of of ['DE-BY', 'DE-HE']) {
      await person.selectOptions(state(), of)
      await waitFor(() => {
        expect(asked(of)).toHaveLength(1)
      })
    }

    await person.selectOptions(state(), 'DE-BY')
    await waitFor(() => {
      expect(held(save())).toBe(false)
    })
    says('GET', path, holidays('DE-BY', []))
    says('GET', `${path}&state=DE-BY`, holidays('DE-BY', []))
    says('GET', `${path}&state=DE-HE`, { ...holidays('DE-BY', []), shown: 'DE-HE' })
    // The absences count by them.
    queries.setQueryData(['absences', 'a year'], [])
    await person.click(save())
    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    await waitFor(() => {
      expect(queries.getQueryState(['absences', 'a year'])?.isInvalidated).toBe(true)
    })
    await person.selectOptions(state(), 'DE-HE')
    await waitFor(() => {
      expect(held(save())).toBe(false)
    })
    await person.click(save())
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toMatchObject([
        { state: 'DE-BY' },
        { state: 'DE-HE' },
      ])
    })
  })

  /** Whatever is read without a state looked at fails once something is saved. */
  const failsOnceSaved = () => {
    holding = (asked) => {
      if (asked === path && written() === 1) {
        says('GET', path, { message: 'Gerade nicht.' }, 503)
      }

      return false
    }
  }

  it('stay with the state that was saved where the one of the business is not read, and follow it later', async () => {
    failsOnceSaved()
    await savesBavaria(holidays('DE-BY', []))
    await opened()
    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()
    expect(state().value).toBe('DE-BY')
    expect(screen.getByText(/^Gespeichert/)).toBeTruthy()
    // It works again, and somebody else has set another one by then.
    holding = null
    says('GET', path, holidays('DE-HE', []))
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(state().value).toBe('DE-HE')
    })
    expect(screen.queryByText(/^Gespeichert/)).toBeNull()
  })

  it('do not go back to the state from before where the one somebody else has set is not read', async () => {
    failsOnceSaved()
    await savesBavaria(holidays('DE-HE', []))
    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    expect(state().value).toBe('')
    expect(screen.queryByText(/^Gespeichert/)).toBeNull()
    holding = null
    says('GET', path, holidays('DE-HE', []))
    await userEvent.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(state().value).toBe('DE-HE')
    })
  })

  it('say that they did not come, and not that there is no state', async () => {
    says('GET', path, { message: 'Gerade nicht.' }, 503)
    open(HolidaysScreen)
    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    expect(screen.queryByText(/Ohne Bundesland/)).toBeNull()

    const again = screen.getByRole('button', { name: 'Noch einmal laden' })

    // Whoever asks again by the keyboard is still on it where that fails too.
    says('GET', path, { message: 'Noch immer nicht.' }, 503)
    holding = (asked) => asked === path
    await userEvent.click(again)
    expect(await screen.findByText('Wird geladen.')).toBeTruthy()
    holding = null
    letGo.forEach((go) => {
      go()
    })
    expect(await screen.findByText('Noch immer nicht.')).toBeTruthy()
    expect(document.activeElement).toBe(again)
    says('GET', path, holidays('DE-HE', []))
    await userEvent.keyboard('{Enter}')
    await waitFor(() => {
      expect(state().value).toBe('DE-HE')
    })
    expect(again.isConnected).toBe(false)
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

/** "Saved" is said of what was saved here, and of nothing anybody sets later (opengewerk#1417). */
const payroll = (
  version: number,
  settings: object = {},
  person: { readonly personnelNumber?: number; readonly salaried?: boolean } = {},
) => ({
  settings: {
    program: 'lodas',
    adviserNumber: 28_547,
    clientNumber: 12,
    wageTypes: {},
    ...settings,
  },
  settingsVersion: version,
  people: [
    {
      personId: 'p-1',
      name: 'Jonas Monteur',
      personnelNumber: null,
      salaried: false,
      businessIsFirstWorkplace: false,
      version,
      ...person,
    },
  ],
})
const chart = (of: string | null) => ({ chart: of, accounts: [], own: [] })
const types = async (person: Person, label: string, value: string) => {
  const field = await screen.findByLabelText(label)

  await person.clear(field)
  await person.type(field, value)
}
const presses = async (person: Person, within_: HTMLElement | null, name: RegExp | string) => {
  const [button] = within(within_ ?? document.body).getAllByRole('button', { name })

  await person.click(button as HTMLElement)
}
const sectionOf = async (title: string) =>
  (await screen.findByRole('heading', { name: new RegExp(title) })).closest('section')

describe.each([
  {
    name: 'the metal surcharge',
    Screen: MarkupSettingScreen,
    before: [],
    ours: [parameter('material.markup_on_metal', 1)],
    theirs: [{ ...parameter('material.markup_on_metal', 0), id: 'p-2', validFrom: '2026-09-23' }],
    saves: async (person: Person) =>
      presses(person, await sectionOf('Metallzuschlag'), 'Einschalten'),
  },
  {
    name: 'a mail that goes by itself',
    Screen: MailSettingsScreen,
    before: [],
    ours: [parameter('report.mail_on_signature', 1)],
    theirs: [{ ...parameter('report.mail_on_signature', 0), id: 'p-2', validFrom: '2026-09-23' }],
    saves: async (person: Person) =>
      presses(person, await sectionOf('Regiebericht nach der Unterschrift'), 'Einschalten'),
  },
  {
    name: 'the small business rule',
    Screen: TaxScreen,
    before: [],
    ours: [{ ...parameter('small_business.claimed', 1), validFrom: '2026-01-01' }],
    theirs: [{ ...parameter('small_business.claimed', 0), id: 'p-2', validFrom: '2026-09-01' }],
    saves: async (person: Person) => {
      await screen.findByLabelText('Grundlage zur Kleinunternehmerregelung')
      await presses(person, null, 'Kleinunternehmerregelung erklären')
    },
  },
  {
    name: 'the transition to the e-invoice',
    Screen: TaxScreen,
    before: [],
    ours: [{ ...parameter('e_invoice.transition_claimed', 1), validFrom: '2027-01-01' }],
    theirs: [
      { ...parameter('e_invoice.transition_claimed', 0), id: 'p-2', validFrom: '2027-02-01' },
    ],
    saves: async (person: Person) => {
      await screen.findByLabelText('Grundlage der Erklärung')
      await presses(person, null, 'Übergang erklären')
    },
  },
  {
    name: 'the supplements of the wage',
    Screen: WageSupplementsScreen,
    before: [],
    ours: [{ ...parameter('wage.night_basis_points', 2_500), validFrom: '2026-08-01' }],
    theirs: [{ ...parameter('wage.night_basis_points', 3_000), id: 'p-2' }],
    saves: async (person: Person) => {
      await types(person, 'Nacht', '25')
      await presses(person, null, 'Speichern')
    },
  },
  {
    name: 'the payroll program',
    Screen: PayrollSettingsScreen,
    path: '/payroll/settings',
    before: payroll(1),
    ours: payroll(2, { clientNumber: 17 }),
    theirs: payroll(3, { clientNumber: 18 }),
    saves: async (person: Person) => {
      await types(person, 'Mandantennummer', '17')
      await presses(person, null, 'Speichern')
    },
  },
  {
    name: 'a person in the payroll',
    Screen: PayrollSettingsScreen,
    path: '/payroll/settings',
    before: payroll(1),
    ours: payroll(2, {}, { personnelNumber: 7 }),
    theirs: payroll(3, {}, { personnelNumber: 8 }),
    saves: async (person: Person) => {
      await types(person, 'Personalnummer', '7')
      await presses(person, screen.getByRole('form', { name: 'Jonas Monteur' }), 'Speichern')
    },
  },
  {
    name: 'the chart of accounts',
    Screen: ChartScreen,
    path: '/settings/chart',
    before: chart(null),
    ours: chart('skr04'),
    theirs: chart('skr03'),
    saves: async (person: Person) => {
      await person.click(await screen.findByRole('radio', { name: 'SKR04' }))
      await presses(person, null, 'Speichern')
    },
  },
  {
    name: 'a number range',
    Screen: NumberRangesScreen,
    path: '/settings/number-ranges',
    before: [invoices],
    ours: [{ ...invoices, nextValue: 20, next: 'RE-2026-0020' }],
    // The next invoice was written: the sentence names a number that is gone.
    theirs: [{ ...invoices, nextValue: 21, next: 'RE-2026-0021' }],
    saves: async (person: Person) => {
      says('PUT', '/settings/number-ranges/invoice', {
        ...invoices,
        nextValue: 20,
        next: 'RE-2026-0020',
      })
      await types(person, 'Nächste Nummer der Rechnungen', '20')
      await presses(person, null, 'Rechnungen speichern')
    },
  },
] as readonly {
  readonly name: string
  readonly Screen: ComponentType
  readonly path?: string
  readonly before: unknown
  readonly ours: unknown
  readonly theirs: unknown
  readonly saves: (person: Person) => Promise<void>
}[])('$name, once it is saved', ({ Screen, path = '/settings/parameters', ...form }) => {
  const word = () => screen.queryByText(/^Gespeichert/)
  const opened = () => {
    says('GET', '/settings/mail', { configured: true, from: 'info@nord.example.de' })
    says('GET', '/settings/mail/server', { server: null })
    says('GET', '/settings/letterhead', letterhead)
    says('GET', path, form.before)

    return open(Screen)
  }
  /** Saves, and `now` is what stands by the time it is read. */
  const savesOver = async (now: unknown) => {
    const person = opened()
    const reads = () => calls.filter((call) => call.method === 'GET' && call.path === path).length

    // What stands before is there: the save goes by it.
    await waitFor(() => {
      expect(queries.isFetching()).toBe(0)
      expect(reads()).toBe(1)
    })

    const { fetch } = globalThis

    vi.stubGlobal('fetch', async (asked: string, init?: RequestInit) => {
      const answer = await fetch(asked, init)

      if ((init?.method ?? 'GET') !== 'GET') {
        says('GET', path, now)
      }

      return answer
    })
    await form.saves(person)
    await waitFor(() => {
      expect([written(), reads(), queries.isFetching(), queries.isMutating()]).toEqual([1, 2, 0, 0])
    })
  }

  it('is called so until somebody else sets something else', async () => {
    await savesOver(form.ours)
    await waitFor(() => {
      expect(word()).not.toBeNull()
    })
    // Read again with nothing new in it, it stays.
    await act(() => queries.invalidateQueries())
    expect(word()).not.toBeNull()
    says('GET', path, form.theirs)
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(word()).toBeNull()
    })
  })

  it('is not called so beside what somebody else has set at the same time', async () => {
    await savesOver(form.theirs)
    await waitFor(() => {
      expect(word()).toBeNull()
    })
  })
})

/** One sentence for the whole table, and each row is done on its own (#1417). */
it.each([
  { name: 'saved', status: 200, says: /^Gespeichert.*AN-2026-0005/ },
  { name: 'refused', status: 422, says: 'So nicht.' },
])(
  'keeps the word of a number range that was $name while another one is still read',
  async (second) => {
    const quotes = {
      ...invoices,
      key: 'quote',
      pattern: 'AN-{year}-{number:4}',
      nextValue: 1,
      next: 'AN-2026-0001',
    }
    const saved = {
      invoice: { ...invoices, nextValue: 20, next: 'RE-2026-0020' },
      quote: { ...quotes, nextValue: 5, next: 'AN-2026-0005' },
    }
    const done = second.status === 200

    says('GET', '/settings/number-ranges', [invoices, quotes])
    says('PUT', '/settings/number-ranges/invoice', saved.invoice)
    says(
      'PUT',
      '/settings/number-ranges/quote',
      done ? saved.quote : { message: 'So nicht.' },
      second.status,
    )

    const person = open(NumberRangesScreen)

    await types(person, 'Nächste Nummer der Rechnungen', '20')
    await types(person, 'Nächste Nummer der Angebote', '5')
    holding = (asked) => asked === '/settings/number-ranges'
    await presses(person, null, 'Rechnungen speichern')
    await screen.findByText(/^Gespeichert.*RE-2026-0020/)
    await presses(person, null, 'Angebote speichern')
    await screen.findByText(second.says)
    // An invoice was issued meanwhile: what the first row said is not true any more.
    says('GET', '/settings/number-ranges', [
      { ...saved.invoice, nextValue: 21, next: 'RE-2026-0021' },
      done ? saved.quote : quotes,
    ])
    holding = null
    letGo.forEach((go) => {
      go()
    })
    await waitFor(() => {
      expect([written(), queries.isFetching(), queries.isMutating()]).toEqual([2, 0, 0])
      expect(screen.getByLabelText<HTMLInputElement>('Nächste Nummer der Rechnungen').value).toBe(
        '21',
      )
    })
    expect(screen.getByText(second.says)).toBeTruthy()
    expect(screen.queryByText(/RE-2026-0020/)).toBeNull()

    // Its own row is another matter.
    says('GET', '/settings/number-ranges', [
      { ...saved.invoice, nextValue: 21, next: 'RE-2026-0021' },
      { ...saved.quote, nextValue: 6, next: 'AN-2026-0006' },
    ])
    await act(() => queries.invalidateQueries())
    await waitFor(() => {
      expect(screen.queryByText(second.says)).toBeNull()
    })
  },
)

/** The number has the year in it, and is another one from the first of January on (#1417). */
it('names no next number that is gone with the old year', async () => {
  says('GET', '/settings/number-ranges', [invoices])
  says('PUT', '/settings/number-ranges/invoice', {
    ...invoices,
    nextValue: 20,
    next: 'RE-2026-0020',
  })

  const person = open(NumberRangesScreen)

  await types(person, 'Nächste Nummer der Rechnungen', '20')
  says('GET', '/settings/number-ranges', [{ ...invoices, nextValue: 20, next: 'RE-2027-0020' }])
  await presses(person, null, 'Rechnungen speichern')
  await waitFor(() => {
    expect([written(), queries.isFetching(), queries.isMutating()]).toEqual([1, 0, 0])
  })
  expect(screen.queryByText(/^Gespeichert/)).toBeNull()
})

/** Without an answer the save may have come through all the same (#1417). */
it.each([
  {
    name: 'the payment term',
    Screen: PaymentTermScreen,
    path: '/settings/parameters',
    writes: ['POST', '/settings/parameters'],
    before: [parameter('invoice.payment_term_days', 21)],
    label: 'Tage',
    shown: '21',
    typed: '30',
    after: [parameter('invoice.payment_term_days', 30)],
  },
  {
    name: 'the markup on material',
    Screen: MarkupSettingScreen,
    path: '/settings/parameters',
    writes: ['POST', '/settings/parameters'],
    before: [parameter('material.markup_basis_points', 2_000)],
    label: 'Aufschlag',
    shown: '20',
    typed: '25',
    after: [parameter('material.markup_basis_points', 2_500)],
  },
  {
    name: 'the fields of the reports',
    Screen: ReportFieldsScreen,
    path: '/settings/report-fields',
    writes: ['PUT', '/settings/report-fields'],
    before: reportFields(2, 'Wetter'),
    label: 'Beschriftung',
    shown: 'Wetter',
    typed: 'Anfahrt',
    after: reportFields(3, 'Anfahrt'),
  },
  {
    name: 'a number range',
    Screen: NumberRangesScreen,
    path: '/settings/number-ranges',
    writes: ['PUT', '/settings/number-ranges/invoice'],
    before: [invoices],
    label: 'Nächste Nummer der Rechnungen',
    shown: '14',
    typed: '20',
    button: 'Rechnungen speichern',
    after: [{ ...invoices, nextValue: 20, next: 'RE-2026-0020' }],
  },
])('$name keeps what is set back after a lost answer', async (form) => {
  const [method = '', written = ''] = form.writes
  const field = () => screen.getAllByLabelText<HTMLInputElement>(form.label)[0] as HTMLInputElement

  says('GET', form.path, form.before)
  says(method, written, { message: 'Gerade nicht.' }, 503)

  const person = open(form.Screen)

  await screen.findAllByLabelText(form.label)
  await waitFor(() => {
    expect([field().value, held(field())]).toEqual([form.shown, false])
  })
  await person.clear(field())
  await person.type(field(), form.typed)
  await presses(person, null, form.button ?? 'Speichern')
  expect(await screen.findByRole('alert')).toBeTruthy()
  await waitFor(() => {
    expect([queries.isFetching(), held(field())]).toEqual([0, false])
  })
  await person.clear(field())
  await person.type(field(), form.shown)
  says('GET', form.path, form.after)
  await act(async () => {
    await queries.invalidateQueries()
    // What is read is drawn a moment later.
    await new Promise((resolve) => {
      setTimeout(resolve, 20)
    })
  })
  expect(queries.getQueriesData({}).some(([, read]) => read === undefined)).toBe(false)
  expect(field().value).toBe(form.shown)
})
