import { createHash } from 'node:crypto'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../in-router.js'
import { InProbe } from '../probe-application.js'
import type { PersonFile } from '../session/people.js'
import {
  hoursOf,
  minutesOf,
  OwnFilePanel,
  type PeopleScreenProps,
  PeopleScreen,
  PersonScreen,
} from './people.js'

/**
 * The files of the people as the foundation draws them (ADR 0016,
 * opengewerk#287): the list with what runs out, one file with its working
 * times and qualifications, what may be changed and by whom, and the own
 * file under "Konto". The names of the roles and the sentences about who
 * reads the files are the application's.
 */

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
}

let queries: QueryClient
let calls: Call[]
let answers: Map<string, { status: number; body: unknown }>

function serverSays(method: string, path: string, body: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body })
}

function sent(method: string, path: string): unknown[] {
  return calls.filter((call) => call.method === method && call.path === path).map((c) => c.body)
}

function inQueries(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  queries = client

  return (
    <QueryClientProvider client={client}>
      <InProbe>
        <InRouter>{node}</InRouter>
      </InProbe>
    </QueryClientProvider>
  )
}

const screenProps: Omit<PeopleScreenProps, 'mayWrite'> = {
  words: {
    role: (key) => (key === 'technician' ? 'Monteur' : key),
    whoReads: 'Die Akten liest, wer das Recht dazu hat.',
    beforeExpiry: 'Vor dem Ablauf entsteht eine Frist.',
  },
  paths: {
    people: '/mitarbeiter',
    person: (id) => `/mitarbeiter/${id}`,
    newPerson: '/mitarbeiter/neu',
  },
}

const week = (minutes: readonly number[]) => ({
  mondayMinutes: minutes[0] ?? 0,
  tuesdayMinutes: minutes[1] ?? 0,
  wednesdayMinutes: minutes[2] ?? 0,
  thursdayMinutes: minutes[3] ?? 0,
  fridayMinutes: minutes[4] ?? 0,
  saturdayMinutes: minutes[5] ?? 0,
  sundayMinutes: minutes[6] ?? 0,
})

const anna: PersonFile = {
  id: 'anna',
  name: 'Anna Weber',
  userId: 'u-anna',
  joinedOn: '2023-03-01',
  leftOn: null,
  standing: 'employed',
  account: {
    userId: 'u-anna',
    name: 'Anna Weber',
    email: 'a.weber@example.de',
    roles: ['technician'],
  },
  leadDays: 60,
  workingTimes: [
    {
      id: 't-later',
      validFrom: '2099-01-01',
      ...week([450, 450, 450, 450]),
      weekMinutes: 1800,
      holdsToday: false,
      begun: false,
    },
    {
      id: 't-now',
      validFrom: '2023-03-01',
      ...week([480, 480, 480, 480, 480]),
      weekMinutes: 2400,
      holdsToday: true,
      begun: true,
    },
  ],
  qualifications: [
    {
      id: 'q-height',
      kindKey: 'core.work_at_height',
      ownKindId: null,
      validUntil: '2026-11-30',
      note: null,
      certificateSha256: null,
      certificateName: null,
      kindLabel: 'Höhenarbeit',
      kindLevel: 'instructed_person',
      standing: 'expiring',
    },
    {
      id: 'q-licence',
      kindKey: 'core.driving_licence',
      ownKindId: null,
      validUntil: null,
      note: 'Klasse BE',
      certificateSha256: 'b'.repeat(64),
      certificateName: 'fuehrerschein.pdf',
      kindLabel: 'Führerschein',
      kindLevel: 'instructed_person',
      standing: 'valid',
    },
  ],
}

beforeEach(() => {
  calls = []
  answers = new Map()
  serverSays('GET', '/people', [
    {
      id: 'anna',
      name: 'Anna Weber',
      userId: 'u-anna',
      joinedOn: '2023-03-01',
      leftOn: null,
      standing: 'employed',
      account: anna.account,
      weekMinutes: 2400,
      qualifications: { valid: 3, expiring: 1, expired: 1 },
    },
    {
      id: 'tim',
      name: 'Tim Schäfer',
      userId: null,
      joinedOn: '2026-10-01',
      leftOn: null,
      standing: 'employed',
      account: null,
      weekMinutes: 1500,
      qualifications: { valid: 1, expiring: 0, expired: 0 },
    },
    {
      id: 'sabine',
      name: 'Sabine Roth',
      userId: null,
      joinedOn: '2020-01-01',
      leftOn: '2026-08-31',
      standing: 'left',
      account: null,
      weekMinutes: 2400,
      qualifications: { valid: 0, expiring: 0, expired: 0 },
    },
  ])
  serverSays('GET', '/people/anna', anna)
  serverSays('GET', '/qualification-kinds', {
    catalogue: [{ key: 'core.work_at_height', label: 'Höhenarbeit', level: 'instructed_person' }],
    own: [],
  })

  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      path,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    })

    const answer = answers.get(`${method} ${path}`) ?? { status: 200, body: {} }

    return Promise.resolve(
      new Response(answer.body === null ? '' : JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('hours as typed', () => {
  it('turn into whole minutes, with a comma, and back', () => {
    expect(minutesOf('7,5')).toBe(450)
    expect(minutesOf('8')).toBe(480)
    expect(minutesOf('')).toBe(0)
    expect(minutesOf('25')).toBeNull()
    expect(minutesOf('acht')).toBeNull()
    expect(hoursOf(450)).toBe('7,5')
  })
})

describe('the list of the files', () => {
  it('shows who works here with their access, the hours of the week and what runs out', async () => {
    render(inQueries(<PeopleScreen {...screenProps} mayWrite />))

    const table = await screen.findByRole('table')
    const annaRow = (await within(table).findByRole('link', { name: 'Anna Weber' })).closest(
      'tr',
    ) as HTMLElement
    const timRow = within(table)
      .getByRole('link', { name: 'Tim Schäfer' })
      .closest('tr') as HTMLElement

    expect(within(annaRow).getByText('Monteur')).toBeTruthy()
    expect(within(annaRow).getByText('40 Std.')).toBeTruthy()
    expect(within(annaRow).getByText('1 abgelaufen')).toBeTruthy()
    expect(within(annaRow).getByText('1 läuft bald ab')).toBeTruthy()
    expect(within(timRow).getByText('Kein Zugang')).toBeTruthy()
    // Who left stands under "Ausgetreten".
    expect(within(table).queryByRole('link', { name: 'Sabine Roth' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Neue Akte' })).toBeTruthy()
  })

  it('offers no new file to whoever may not keep the files', async () => {
    render(inQueries(<PeopleScreen {...screenProps} mayWrite={false} />))

    await screen.findByRole('link', { name: 'Anna Weber' })
    expect(screen.queryByRole('link', { name: 'Neue Akte' })).toBeNull()
  })
})

describe('a file', () => {
  it('changes a working time still to come and none that holds already', async () => {
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    await screen.findByText('Gilt heute')
    expect(screen.getByRole('button', { name: 'Arbeitszeit ab 01.01.2099 ändern' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Arbeitszeit ab 01.03.2023 ändern' })).toBeNull()
  })

  it('offers nothing to change to whoever may only read', async () => {
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite={false} />))

    await screen.findByText('Gilt heute')
    expect(screen.queryByRole('button', { name: 'Neue Arbeitszeit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Qualifikation hinzufügen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Bearbeiten' })).toBeNull()
    expect(screen.queryByRole('button', { name: /ändern$/ })).toBeNull()
  })

  it('sends a new working time as minutes of each weekday', async () => {
    serverSays('POST', '/people/anna/working-times', { id: 't-new' }, 201)
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    await userEvent.click(await screen.findByRole('button', { name: 'Neue Arbeitszeit' }))

    const dialog = screen.getByRole('dialog')
    const date = within(dialog).getByLabelText('Gültig ab')

    await userEvent.clear(date)
    await userEvent.type(date, '2099-06-01')

    for (const day of ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag']) {
      const field = within(dialog).getByLabelText(day)

      await userEvent.clear(field)
      await userEvent.type(field, '7,5')
    }

    const friday = within(dialog).getByLabelText('Freitag')

    await userEvent.clear(friday)
    await userEvent.type(friday, '0')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(sent('POST', '/people/anna/working-times')).toEqual([
        { validFrom: '2099-06-01', ...week([450, 450, 450, 450]) },
      ])
    })
  })
})

/**
 * The certificate of a qualification (opengewerk#802): chosen in the dialog,
 * stored by its hash before the qualification names it, and shown in the
 * file by its name, as a way to open it.
 */
describe('the certificate of a qualification', () => {
  const bytes = Buffer.from('%PDF-1.7\n% Nachweis\n%%EOF\n')
  const hash = createHash('sha256').update(bytes).digest('hex')

  it('is shown by its name and opened at its qualification, and named missing where there is none', async () => {
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    const link = await screen.findByRole('link', { name: 'fuehrerschein.pdf' })

    expect(link.getAttribute('href')).toBe('/people/anna/qualifications/q-licence/certificate')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(screen.getByText('Kein Nachweis')).toBeTruthy()
  })

  it('is opened from its box on a phone, where the note and a way to change it are as well', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    const boxes = await screen.findByRole('list', { name: 'Qualifikationen' })
    const licence = within(boxes).getByText('Führerschein').closest('li') as HTMLElement

    expect(
      within(licence).getByRole('link', { name: 'fuehrerschein.pdf' }).getAttribute('href'),
    ).toBe('/people/anna/qualifications/q-licence/certificate')
    expect(within(licence).getByText('Klasse BE')).toBeTruthy()
    expect(within(licence).getByRole('button', { name: 'Führerschein ändern' })).toBeTruthy()
  })

  it('says under the file what the application has to say about it (opengewerk#1284)', async () => {
    render(
      inQueries(
        <PersonScreen
          {...screenProps}
          personId="anna"
          mayWrite
          fileNote={<span>Nichts prüft diese Datei.</span>}
        />,
      ),
    )

    await userEvent.click(await screen.findByRole('button', { name: 'Qualifikation hinzufügen' }))

    expect(within(screen.getByRole('dialog')).getByText('Nichts prüft diese Datei.')).toBeTruthy()
  })

  it('leaves the note in the table, under the kind', async () => {
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    const table = await screen.findByRole('table', { name: 'Qualifikationen' })
    const row = within(table).getByText('Führerschein').closest('tr') as HTMLElement

    expect(within(row).getByText('Klasse BE')).toBeTruthy()
  })

  it('is stored by its hash and then named by the qualification', async () => {
    serverSays('POST', '/people/anna/qualifications', { id: 'q-new' }, 201)
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    await userEvent.click(await screen.findByRole('button', { name: 'Qualifikation hinzufügen' }))

    const dialog = screen.getByRole('dialog')

    await userEvent.selectOptions(within(dialog).getByLabelText(/^Art/), 'key:core.work_at_height')
    await userEvent.upload(
      within(dialog).getByLabelText('Datei des Nachweises'),
      new File([bytes], 'unterweisung-psaga-2026.pdf', { type: 'application/pdf' }),
    )

    expect(within(dialog).getByText(/^unterweisung-psaga-2026\.pdf, /)).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Andere Datei' })).toBeTruthy()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Hinzufügen' }))

    await waitFor(() => {
      expect(sent('POST', '/people/anna/qualifications')).toEqual([
        expect.objectContaining({
          kindKey: 'core.work_at_height',
          certificateSha256: hash,
          certificateName: 'unterweisung-psaga-2026.pdf',
        }),
      ])
    })
    // The bytes before the qualification that names them.
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(
      expect.arrayContaining([`PUT /files/${hash}`]),
    )
    expect(
      calls.findIndex((call) => call.method === 'PUT' && call.path === `/files/${hash}`),
    ).toBeLessThan(calls.findIndex((call) => call.method === 'POST'))
  })

  it('is stored and named once when the button is pressed again while it travels', async () => {
    serverSays('POST', '/people/anna/qualifications', { id: 'q-new' }, 201)
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    await userEvent.click(await screen.findByRole('button', { name: 'Qualifikation hinzufügen' }))

    const dialog = screen.getByRole('dialog')

    await userEvent.selectOptions(within(dialog).getByLabelText(/^Art/), 'key:core.work_at_height')
    await userEvent.upload(
      within(dialog).getByLabelText('Datei des Nachweises'),
      new File([bytes], 'unterweisung-psaga-2026.pdf', { type: 'application/pdf' }),
    )

    const add = within(dialog).getByRole('button', { name: 'Hinzufügen' })

    // Twice before React has drawn the first press.
    add.click()
    add.click()

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(sent('POST', '/people/anna/qualifications')).toHaveLength(1)
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
  })

  it('is replaced together with its name, also by a file of the same name', async () => {
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    await userEvent.click(await screen.findByRole('button', { name: 'Führerschein ändern' }))

    const dialog = screen.getByRole('dialog')

    await userEvent.upload(
      within(dialog).getByLabelText('Datei des Nachweises'),
      new File([bytes], 'fuehrerschein.pdf', { type: 'application/pdf' }),
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(sent('PATCH', '/people/anna/qualifications/q-licence')).toEqual([
        { certificateSha256: hash, certificateName: 'fuehrerschein.pdf' },
      ])
    })
  })

  it('is taken off without the qualification, and sends that it names none', async () => {
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    await userEvent.click(await screen.findByRole('button', { name: 'Führerschein ändern' }))

    const dialog = screen.getByRole('dialog')

    await userEvent.click(within(dialog).getByRole('button', { name: 'Abnehmen' }))

    expect(within(dialog).getByText('Kein Nachweis mehr')).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: 'Abnehmen' })).toBeNull()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(sent('PATCH', '/people/anna/qualifications/q-licence')).toEqual([
        { certificateSha256: null, certificateName: null },
      ])
    })
    expect(calls.some((call) => call.method === 'PUT')).toBe(false)
  })

  it('keeps the one there when no other is chosen, and sends none', async () => {
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    await userEvent.click(await screen.findByRole('button', { name: 'Führerschein ändern' }))

    const dialog = screen.getByRole('dialog')

    expect(within(dialog).getByText('fuehrerschein.pdf')).toBeTruthy()
    // Nor anything else that was not changed: it may be another one by now.
    await userEvent.type(within(dialog).getByLabelText('Notiz'), ' geprüft')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(sent('PATCH', '/people/anna/qualifications/q-licence')).toHaveLength(1)
    })
    expect(sent('PATCH', '/people/anna/qualifications/q-licence')).toEqual([
      { note: 'Klasse BE geprüft' },
    ])
    expect(calls.some((call) => call.method === 'PUT')).toBe(false)
  })

  it('takes no file larger than the store keeps, and says so', async () => {
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    await userEvent.click(await screen.findByRole('button', { name: 'Qualifikation hinzufügen' }))

    const dialog = screen.getByRole('dialog')
    const large = new File([bytes], 'riesig.pdf', { type: 'application/pdf' })

    Object.defineProperty(large, 'size', { value: 26_000_000 })
    await userEvent.upload(within(dialog).getByLabelText('Datei des Nachweises'), large)

    expect(within(dialog).queryByText(/^riesig\.pdf, /)).toBeNull()
    expect(within(dialog).getByText(/^Die Datei ist größer als 25 MB/)).toBeTruthy()
  })
})

describe('the own file under "Konto"', () => {
  it('shows the own working time and qualifications, read only', async () => {
    serverSays('GET', '/people/mine', anna)
    render(inQueries(<OwnFilePanel />))

    expect(await screen.findByText('Meine Akte')).toBeTruthy()
    expect(screen.getByText('Höhenarbeit')).toBeTruthy()
    expect(screen.getByText('Läuft bald ab')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    // That there is a certificate, and where (opengewerk#802); no way to open it here.
    expect(screen.getByText('läuft nicht ab · Nachweis')).toBeTruthy()
    expect(screen.getByText(/Einen Nachweis gibt es dort\./)).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('is not there for somebody without a file', async () => {
    serverSays('GET', '/people/mine', null)
    const { container } = render(inQueries(<OwnFilePanel />))

    await waitFor(() => {
      expect(calls.some((call) => call.path === '/people/mine')).toBe(true)
    })
    expect(container.textContent).not.toContain('Meine Akte')
  })
})

describe('the details of a person', () => {
  beforeEach(() => {
    serverSays('GET', '/people/accounts', [])
  })

  it('send only what was changed, for the rest may be another one by now', async () => {
    serverSays('PATCH', '/people/anna', {})
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Bearbeiten' }))
    // Renamed by somebody else while the dialog is open.
    serverSays('GET', '/people/anna', { ...anna, name: 'Anna Weber-Ruiz' })
    await act(() => queries.invalidateQueries())
    expect(await screen.findByRole('heading', { name: 'Anna Weber-Ruiz' })).toBeTruthy()

    const dialog = within(screen.getByRole('dialog'))

    await person.clear(dialog.getByLabelText('Eintritt'))
    await person.type(dialog.getByLabelText('Eintritt'), '2023-04-01')
    await person.click(dialog.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(sent('PATCH', '/people/anna')).toEqual([{ joinedOn: '2023-04-01' }])
  })

  it('go out for a working time day by day', async () => {
    serverSays('PATCH', '/people/anna/working-times/t-later', {})
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

    const person = userEvent.setup()

    await person.click(
      await screen.findByRole('button', { name: 'Arbeitszeit ab 01.01.2099 ändern' }),
    )

    const friday = within(screen.getByRole('dialog')).getByLabelText('Freitag')

    await person.clear(friday)
    await person.type(friday, '4')
    await person.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Speichern' }),
    )
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(sent('PATCH', '/people/anna/working-times/t-later')).toEqual([{ fridayMinutes: 240 }])
  })

  /** The answer got lost, and the server may have it: what is set back goes out as well. */
  it.each([
    ['Bearbeiten', 'Name', 'Anna W.', '/people/anna', { name: 'Anna Weber' }],
    [
      'Arbeitszeit ab 01.01.2099 ändern',
      'Freitag',
      '4',
      '/people/anna/working-times/t-later',
      { fridayMinutes: 0 },
    ],
    [
      'Führerschein ändern',
      'Notiz',
      'Klasse C',
      '/people/anna/qualifications/q-licence',
      { note: 'Klasse BE' },
    ],
  ])(
    'send a field set back after a lost answer (%s, opengewerk#1431)',
    async (button, label, typed, address, body) => {
      serverSays('PATCH', address, { message: 'Bad gateway' }, 502)
      render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

      const person = userEvent.setup()

      await person.click(await screen.findByRole('button', { name: button }))

      const dialog = within(screen.getByRole('dialog'))
      const field = dialog.getByLabelText<HTMLInputElement>(label)
      const before = field.value
      const says = async (text: string) => {
        await person.clear(field)
        await person.type(field, text)
        await person.click(dialog.getByRole('button', { name: 'Speichern' }))
      }

      await says(typed)
      await waitFor(() => {
        expect(sent('PATCH', address)).toHaveLength(1)
      })
      expect(await dialog.findByRole('alert')).toBeTruthy()
      serverSays('PATCH', address, {})
      await says(before)
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
      })

      const [first, second] = sent('PATCH', address) as object[]

      expect(Object.keys(second ?? {})).toEqual(Object.keys(first ?? {}))
      expect(second).not.toEqual(first)
      expect(second).toEqual(body)
    },
  )

  it('send the certificate there was once another one is not taken after a lost answer (opengewerk#1431)', async () => {
    const address = '/people/anna/qualifications/q-licence'

    serverSays('PATCH', address, { message: 'Bad gateway' }, 502)
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))
    await userEvent.click(await screen.findByRole('button', { name: 'Führerschein ändern' }))

    const dialog = within(screen.getByRole('dialog'))
    const choose = (file: File) =>
      userEvent.upload(dialog.getByLabelText('Datei des Nachweises'), file)
    const save = () => userEvent.click(dialog.getByRole('button', { name: 'Speichern' }))
    const large = new File(['x'], 'riesig.pdf', { type: 'application/pdf' })

    Object.defineProperty(large, 'size', { value: 26_000_000 })
    await choose(new File(['y'], 'neu.pdf', { type: 'application/pdf' }))
    await save()
    await waitFor(() => {
      expect(sent('PATCH', address)).toHaveLength(1)
    })
    serverSays('PATCH', address, {})
    // Nothing is chosen any more, and the dialog names the one there was.
    await choose(large)
    expect(dialog.getByText('fuehrerschein.pdf')).toBeTruthy()
    await save()
    await waitFor(() => {
      expect(sent('PATCH', address)[1]).toEqual({
        certificateSha256: 'b'.repeat(64),
        certificateName: 'fuehrerschein.pdf',
      })
    })
  })

  it.each(['Bearbeiten', 'Arbeitszeit ab 01.01.2099 ändern', 'Führerschein ändern'])(
    'send nothing where nothing was changed (%s)',
    async (name) => {
      serverSays('GET', '/people/anna', {
        ...anna,
        // Nothing noted, which the form shows as an empty field.
        qualifications: anna.qualifications.map((each) => ({ ...each, note: null })),
      })
      render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))

      const person = userEvent.setup()

      await person.click(await screen.findByRole('button', { name }))
      await person.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Speichern' }),
      )
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
      })
      expect(calls.filter(({ method }) => method !== 'GET')).toEqual([])
    },
  )
})

describe('a file that could not be read (opengewerk#1365)', () => {
  it.each([
    [404, 'Diese Akte gibt es nicht oder nicht mehr.'],
    // Not theirs to see says nothing about whether it is there.
    [403, 'Diese Akte ließ sich nicht laden.'],
    [503, 'Diese Akte ließ sich nicht laden.'],
  ])('says so in its own words (%i)', async (status, words) => {
    serverSays('GET', '/people/anna', { message: 'Nein.' }, status)
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))
    expect(await screen.findByText(words)).toBeTruthy()
  })

  it('stays on the screen where only reading it anew failed, and goes where it is gone', async () => {
    render(inQueries(<PersonScreen {...screenProps} personId="anna" mayWrite />))
    await screen.findByRole('heading', { name: 'Anna Weber' })
    serverSays('GET', '/people/anna', { message: 'Gerade nicht.' }, 503)
    await act(() => queries.invalidateQueries())
    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Anna Weber' })).toBeTruthy()
    serverSays('GET', '/people/anna', { message: 'Nein.' }, 404)
    await act(() => queries.invalidateQueries())
    expect(await screen.findByText('Diese Akte gibt es nicht oder nicht mehr.')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Anna Weber' })).toBeNull()
  })
})
