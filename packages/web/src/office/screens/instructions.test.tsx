import type { RoleKey } from '@opengewerk/domain'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import type { InstructionView } from '../../session/instructions.js'
import { InstructionsScreen } from './instructions.js'
import { aTenantChoice } from '../../session/test-tenants.js'

/**
 * The screen "Belehrungen": the shipped instruction on withdrawal, its form
 * and the sheet for an early start, the business's own, and what changing a
 * model costs. Changed by the owner, seen by the office.
 */

interface Call {
  readonly path: string
  readonly method: string
  readonly body: unknown
}

let calls: Call[]
let answers: Map<string, { status: number; body: unknown }>

function serverSays(method: string, path: string, body: unknown, status = 200): void {
  answers.set(`${method} ${path}`, { status, body })
}

function inQueries(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  // In a router, for the links at the side of every settings screen (#219).
  return (
    <QueryClientProvider client={client}>
      <InRouter>{node}</InRouter>
    </QueryClientProvider>
  )
}

function signedInAs(...roles: RoleKey[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'chefin@nord.example.de', name: 'Christa Chefin' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(roles)])
}

const model = {
  validFrom: '2026-06-19',
  source: 'Anlage 1 zu Art. 246a § 1 Abs. 2 Satz 2 EGBGB',
  text: '# Widerrufsrecht\n\nSie haben das Recht, binnen vierzehn Tagen ohne Angabe von Gründen diesen Vertrag zu widerrufen.',
}

const withdrawal: InstructionView = {
  id: 'i-1',
  template: 'withdrawal',
  title: 'Widerrufsbelehrung',
  body: model.text,
  changed: false,
  model,
  newerModel: null,
  kinds: ['quote'],
  requiredWith: ['quote'],
  consumersOnly: true,
  withDocument: true,
  position: 1,
  graphic: null,
  fixedWording: false,
  onlyForGoods: false,
  requiredFrom: null,
}

const form: InstructionView = {
  ...withdrawal,
  id: 'i-2',
  template: 'withdrawal_form',
  title: 'Muster-Widerrufsformular',
  body: '- An {name}:\n___',
  model: { ...model, source: 'Anlage 2', text: '- An {name}:\n___' },
  position: 2,
}

const earlyStart: InstructionView = {
  ...withdrawal,
  id: 'i-3',
  template: 'early_start',
  title: 'Verlangen auf vorzeitigen Leistungsbeginn',
  body: 'Ich verlange ausdrücklich den Beginn.',
  model: { ...model, source: 'kein Muster', text: 'Ich verlange ausdrücklich den Beginn.' },
  requiredWith: [],
  withDocument: false,
  position: 3,
}

const own: InstructionView = {
  id: 'i-4',
  template: null,
  title: 'Hinweise zur Wartung',
  body: 'Bitte jährlich prüfen lassen.',
  changed: false,
  model: null,
  newerModel: null,
  kinds: ['final_invoice'],
  requiredWith: [],
  consumersOnly: false,
  withDocument: true,
  position: 4,
  graphic: null,
  fixedWording: false,
  onlyForGoods: false,
  requiredFrom: null,
}

// The harmonised notice on the legal guarantee (#431): a page, not words.
const notice: InstructionView = {
  ...withdrawal,
  id: 'i-5',
  template: 'guarantee_notice',
  title: 'Mitteilung zur gesetzlichen Gewährleistung',
  body: 'Die harmonisierte Mitteilung der Europäischen Union zur gesetzlichen Gewährleistung für Waren.',
  model: {
    validFrom: '2026-09-27',
    source: 'Anhang I der Durchführungsverordnung (EU) 2025/1960',
    text: 'Die harmonisierte Mitteilung der Europäischen Union zur gesetzlichen Gewährleistung für Waren.',
  },
  position: 5,
  graphic: 'guarantee-notice-de-2025-09-25',
  fixedWording: true,
  onlyForGoods: true,
  requiredFrom: '2026-09-27',
}

function listed(...entries: InstructionView[]) {
  serverSays('GET', '/settings/instructions', entries)
}

beforeEach(() => {
  calls = []
  answers = new Map()

  listed(withdrawal, form, earlyStart)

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

function section(name: string) {
  return screen.getByRole('region', { name })
}

describe('the instructions, as the owner keeps them', () => {
  it('lists the shipped ones with where they are proposed and whether they go out', async () => {
    signedInAs('owner')
    render(inQueries(<InstructionsScreen />))

    const first = within(await screen.findByRole('region', { name: 'Widerrufsbelehrung' }))

    expect(first.getByText('Mitgeliefertes Muster, Fassung ab 19.06.2026')).toBeTruthy()
    expect(
      first.getByText(/Vorgeschlagen für Angebot, nur an Kunden, die kein Unternehmen sind\./),
    ).toBeTruthy()
    expect(first.getByText(/Geht mit dem Beleg hinaus/)).toBeTruthy()
    expect(
      within(section('Verlangen auf vorzeitigen Leistungsbeginn')).getByText(
        /Liegt am Beleg als eigenes Blatt zum Ausdrucken bereit\./,
      ),
    ).toBeTruthy()
    // The sheet is no model of the law, and the screen does not call it one.
    expect(
      within(section('Verlangen auf vorzeitigen Leistungsbeginn')).getByText(
        'Rechtsgrundlage: kein Muster',
      ),
    ).toBeTruthy()
    expect(first.getByText(/^Fundstelle des Musters: Anlage 1/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Belehrung anlegen' })).toBeTruthy()
  })

  it('keeps the quote ticked for a model it belongs to, and keeps it going out', async () => {
    signedInAs('owner')
    render(inQueries(<InstructionsScreen />))

    const first = within(await screen.findByRole('region', { name: 'Widerrufsbelehrung' }))

    expect(first.getByText(/Pflicht an jedem Angebot an einen Verbraucher\./)).toBeTruthy()

    await userEvent.setup().click(first.getByRole('button', { name: 'Bearbeiten' }))

    const quote = first.getByLabelText('Angebot') as HTMLInputElement
    const goesOut = first.getByLabelText('Geht mit dem Beleg hinaus') as HTMLInputElement

    expect([quote.checked, quote.disabled]).toEqual([true, true])
    expect([goesOut.checked, goesOut.disabled]).toEqual([true, true])
    expect((first.getByLabelText('Auftragsbestätigung') as HTMLInputElement).disabled).toBe(false)
  })

  it('keeps an open form where reading the list anew fails once (#1460)', async () => {
    signedInAs('owner')
    listed(withdrawal, own)
    render(inQueries(<InstructionsScreen />))

    const user = userEvent.setup()
    const entry = async () =>
      within(await screen.findByRole('region', { name: 'Hinweise zur Wartung' }))

    await user.click((await entry()).getByRole('button', { name: 'Bearbeiten' }))
    await user.type((await entry()).getByLabelText('Überschrift'), ' am Zähler')
    serverSays('GET', '/settings/instructions', null, 502)
    window.dispatchEvent(new Event('visibilitychange'))
    expect(await screen.findByText(/^Der neue Stand ließ sich nicht laden/)).toBeTruthy()
    expect(screen.getByDisplayValue('Hinweise zur Wartung am Zähler')).toBeTruthy()
  })

  it('sends nothing back that somebody else changed while its form is open (#1460)', async () => {
    signedInAs('owner')
    listed(withdrawal, own)
    serverSays('PATCH', '/settings/instructions/i-4', null, 502)
    render(inQueries(<InstructionsScreen />))

    const user = userEvent.setup()
    const entry = within(await screen.findByRole('region', { name: 'Hinweise zur Wartung' }))
    const sent = () => calls.filter((call) => call.method === 'PATCH').map((call) => call.body)
    const save = async (times: number) => {
      await user.click(entry.getByRole('button', { name: 'Speichern' }))
      await waitFor(() => {
        expect(sent()).toHaveLength(times)
      })
      await entry.findByRole('alert')
    }

    await user.click(entry.getByRole('button', { name: 'Bearbeiten' }))
    await user.type(entry.getByLabelText('Überschrift'), ' am Zähler')
    listed(withdrawal, { ...own, body: 'Alle zwei Jahre prüfen lassen.', consumersOnly: true })
    window.dispatchEvent(new Event('visibilitychange'))
    expect(await entry.findByDisplayValue('Alle zwei Jahre prüfen lassen.')).toBeTruthy()
    await save(1)
    expect(sent()[0]).toEqual({
      title: 'Hinweise zur Wartung am Zähler',
      kinds: ['final_invoice'],
      consumersOnly: true,
      withDocument: true,
    })

    // Words set back after an answer got lost go out again: the server may have them.
    await user.type(entry.getByLabelText('Wortlaut'), '!')
    await save(2)
    await user.type(entry.getByLabelText('Wortlaut'), '{Backspace}')
    await save(3)
    expect(sent()[2]).toMatchObject({ body: 'Alle zwei Jahre prüfen lassen.' })

    // And not once they are read: sent again they would count as looked at.
    await user.type(entry.getByLabelText('Wortlaut'), '!')
    await save(4)
    listed(withdrawal, {
      ...own,
      body: 'Alle zwei Jahre prüfen lassen.!',
      consumersOnly: true,
      withDocument: false,
    })
    window.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => {
      expect(entry.getByLabelText<HTMLInputElement>('Geht mit dem Beleg hinaus').checked).toBe(
        false,
      )
    })
    await save(5)
    expect(sent()[3]).toMatchObject({ body: 'Alle zwei Jahre prüfen lassen.!' })
    expect(sent()[4]).not.toHaveProperty('body')

    // Nor where somebody else then puts back what stood there before.
    listed(withdrawal, { ...own, body: 'Alle zwei Jahre prüfen lassen.', consumersOnly: true })
    window.dispatchEvent(new Event('visibilitychange'))
    expect(await entry.findByDisplayValue('Alle zwei Jahre prüfen lassen.')).toBeTruthy()
    await save(6)
    expect(sent()[5]).not.toHaveProperty('body')
  })

  it('says what a changed model costs as soon as the words leave it, and saves them marked', async () => {
    signedInAs('owner')
    serverSays('PATCH', '/settings/instructions/i-1', { ...withdrawal, changed: true })
    render(inQueries(<InstructionsScreen />))

    const first = within(await screen.findByRole('region', { name: 'Widerrufsbelehrung' }))
    const user = userEvent.setup()
    await user.click(first.getByRole('button', { name: 'Bearbeiten' }))

    expect(first.queryByLabelText('Überschrift')).toBeNull()
    expect(first.queryByRole('note')).toBeNull()

    await user.type(first.getByLabelText('Wortlaut'), ' Ergänzt.')

    expect(first.getByRole('note').textContent).toContain('Art. 246a § 1 Abs. 2 Satz 2 EGBGB')

    await user.click(first.getByRole('button', { name: 'Geändert speichern' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PATCH')).toEqual({
        path: '/settings/instructions/i-1',
        method: 'PATCH',
        body: {
          kinds: ['quote'],
          consumersOnly: true,
          withDocument: true,
          body: `${model.text} Ergänzt.`,
        },
      })
    })
  })

  it('marks a changed model, offers the original back and says when the law moved on', async () => {
    signedInAs('owner')
    listed(
      {
        ...withdrawal,
        body: 'Eigene Fassung.',
        changed: true,
        newerModel: { validFrom: '2026-06-19', source: 'Anlage 1' },
      },
      form,
    )
    serverSays('POST', '/settings/instructions/i-1/restore', withdrawal)
    render(inQueries(<InstructionsScreen />))

    const first = within(await screen.findByRole('region', { name: 'Widerrufsbelehrung' }))

    expect(
      first.getByText('Mitgeliefertes Muster, vom Betrieb geändert, Fassung ab 19.06.2026'),
    ).toBeTruthy()
    expect(first.getByText('Geändertes Muster')).toBeTruthy()
    expect(
      first.getByText(/eine neue Fassung des Musters erschienen, gültig ab 19\.06\.2026/),
    ).toBeTruthy()

    await userEvent.setup().click(first.getByRole('button', { name: 'Original wiederherstellen' }))

    await waitFor(() => {
      expect(calls.some((call) => call.method === 'POST' && call.path.endsWith('/restore'))).toBe(
        true,
      )
    })
  })

  it('writes an instruction of its own, with its heading and the kinds it is for', async () => {
    signedInAs('owner')
    serverSays('POST', '/settings/instructions', own)
    render(inQueries(<InstructionsScreen />))

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Belehrung anlegen' }))

    const card = within(section('Neue Belehrung'))
    await user.type(card.getByLabelText('Überschrift'), 'Hinweise zur Wartung')
    await user.type(card.getByLabelText('Wortlaut'), 'Bitte jährlich prüfen lassen.')
    await user.click(card.getByLabelText('Rechnung'))
    await user.click(card.getByRole('button', { name: 'Belehrung anlegen' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
        kinds: ['final_invoice'],
        consumersOnly: false,
        withDocument: true,
        title: 'Hinweise zur Wartung',
        body: 'Bitte jährlich prüfen lassen.',
      })
    })
  })

  it('removes one of its own after asking, and keeps the shipped ones', async () => {
    signedInAs('owner')
    listed(withdrawal, own)
    serverSays('DELETE', '/settings/instructions/i-4', { removed: 'i-4' })
    render(inQueries(<InstructionsScreen />))

    const mine = within(await screen.findByRole('region', { name: 'Hinweise zur Wartung' }))

    expect(
      within(section('Widerrufsbelehrung')).queryByRole('button', { name: /entfernen/i }),
    ).toBeNull()

    const user = userEvent.setup()
    await user.click(mine.getByRole('button', { name: 'Hinweise zur Wartung entfernen' }))
    await user.click(screen.getByRole('button', { name: 'Entfernen' }))

    await waitFor(() => {
      expect(calls.some((call) => call.method === 'DELETE')).toBe(true)
    })
  })

  it('says why the server refused', async () => {
    signedInAs('owner')
    serverSays(
      'PATCH',
      '/settings/instructions/i-3',
      { message: 'Diesen Platzhalter kennt OpenGewerk nicht: {adresse}.' },
      400,
    )
    render(inQueries(<InstructionsScreen />))

    const third = within(
      await screen.findByRole('region', { name: 'Verlangen auf vorzeitigen Leistungsbeginn' }),
    )
    const user = userEvent.setup()
    await user.click(third.getByRole('button', { name: 'Bearbeiten' }))
    await user.click(third.getByRole('button', { name: 'Speichern' }))

    expect((await third.findByRole('alert')).textContent).toBe(
      'Diesen Platzhalter kennt OpenGewerk nicht: {adresse}.',
    )
  })
})

describe('the instructions, as the office sees them', () => {
  it('are shown with nothing to press', async () => {
    signedInAs('office')
    render(inQueries(<InstructionsScreen />))

    await screen.findByRole('region', { name: 'Widerrufsbelehrung' })

    expect(screen.queryByRole('button', { name: 'Bearbeiten' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Belehrung anlegen' })).toBeNull()
  })
})

describe('the notice on the legal guarantee', () => {
  it('shows the page of the EU, and says that nobody changes it', async () => {
    signedInAs('owner')
    listed(withdrawal, notice)
    render(inQueries(<InstructionsScreen />))

    const entry = within(await screen.findByRole('region', { name: notice.title }))

    expect(entry.getByText('Amtliche Mitteilung der EU, Fassung ab 27.09.2026')).toBeTruthy()
    expect(entry.getByText(/^Gestaltung und Wortlaut gibt die EU vor/)).toBeTruthy()
    expect(
      entry.getByText(
        'Vorgeschlagen für Angebot, nur an Kunden, die kein Unternehmen sind, wenn der Vertrag ' +
          'Waren liefert, auch bei Arbeiten mit Material. Geht mit dem Beleg hinaus, als letzte ' +
          'Seite im PDF und damit auch in der E-Mail. Pflicht an jedem solchen Angebot an einen ' +
          'Verbraucher.',
      ),
    ).toBeTruthy()
    expect(entry.getByText('Mitteilung ansehen')).toBeTruthy()
    // The picture comes from the server's own origin, described for whoever cannot see it.
    expect(entry.getByAltText(notice.body).getAttribute('src')).toBe(
      '/settings/instructions/graphics/guarantee-notice-de-2025-09-25',
    )
    expect(entry.queryByRole('button', { name: 'Original wiederherstellen' })).toBeNull()
  })

  it('edits where it is proposed, never its words', async () => {
    signedInAs('owner')
    listed(notice)
    render(inQueries(<InstructionsScreen />))

    const entry = within(await screen.findByRole('region', { name: notice.title }))

    await userEvent.setup().click(entry.getByRole('button', { name: 'Bearbeiten' }))

    expect(entry.queryByLabelText('Wortlaut')).toBeNull()
    expect(entry.getByText(/, das Waren liefert, deshalb bleiben/)).toBeTruthy()
  })
})
