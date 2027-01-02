import 'fake-indexeddb/auto'

import type {
  AuditChange,
  InstanceLegalTextsView,
  InstanceLogPage,
} from '@opengewerk/platform-domain'
import { act, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { FileText, History } from 'lucide-react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { aTenant, inFrame, signedIn, standInServer } from '../in-frame.js'
import type { StandIn } from '../in-frame.js'
import { legalTextsQuery } from '../session/queries.js'
import { InstanceFrame } from './frame.js'
import type { InstanceEntry } from './frame.js'
import { InstanceLegalTextsScreen } from './legal-texts.js'
import { InstanceLogScreen } from './log.js'

/**
 * The legal texts of the instance (opengewerk-haustechnik#129), as the board
 * "Rechtstexte der Instanz" of the page "Bereich der Instanz" draws them: two
 * texts, each saved on its own, with when and by whom it was last changed,
 * and a word of warning while no legal notice is kept.
 *
 * The application here belongs to nobody (ADR 0010); for whom the legal
 * notice holds it says in its word for a tenant.
 */

let server: StandIn

const navigation: readonly InstanceEntry[] = [
  { to: '/instanz/rechtstexte', label: 'Rechtstexte', icon: FileText },
  { to: '/instanz/protokoll', label: 'Protokoll', icon: History },
]

async function area(at: string) {
  const frame = (): ReactNode => <InstanceFrame navigation={navigation} />

  return inFrame(frame, {
    at,
    screens: {
      '/': () => <h1>Regale</h1>,
      '/instanz/rechtstexte': () => <InstanceLegalTextsScreen />,
      '/instanz/protokoll': () => <InstanceLogScreen />,
    },
  })
}

function sent(method: string, path: string): unknown[] {
  return server.heard
    .filter((call) => call.method === method && call.path === path)
    .map((call) => call.body)
}

const kept: InstanceLegalTextsView = {
  imprint: {
    text: '**Probewerk GmbH**\nAm Probehang 4',
    changedAt: '2026-10-02T07:10:00.000Z',
    changedBy: 'Anna Abel',
  },
  privacy: { text: null, changedAt: null, changedBy: null },
}

/** The field of a text: the panel it stands in is called the same. */
function fieldOf(label: string): HTMLTextAreaElement {
  return screen.getByRole('textbox', { name: label }) as HTMLTextAreaElement
}

/** The panel a text stands in, found by its field. */
async function panelOf(label: string): Promise<HTMLElement> {
  return (await screen.findByRole('textbox', { name: label })).closest('form') as HTMLElement
}

beforeEach(() => {
  server = standInServer()
  signedIn(server, [aTenant({ name: 'Probewerk Nord' })])
  server.answer('GET', '/instance/access', { operator: true, secondFactor: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the legal texts of the instance', () => {
  it('show each text with when and by whom it was last changed, and where the legal notice stands', async () => {
    server.answer('GET', '/instance/legal-texts', kept)
    await area('/instanz/rechtstexte')

    const imprint = await panelOf('Impressum')

    expect(fieldOf('Impressum').value).toBe('**Probewerk GmbH**\nAm Probehang 4')
    expect(within(imprint).getByText('Zuletzt geändert am 02.10.2026 von Anna Abel.')).toBeTruthy()
    expect(
      within(imprint).getByText(
        'Steht im Fuß der Anmeldung und ist ohne Anmeldung unter /rechtliches zu lesen, die Datenschutzhinweise unter /rechtliches/datenschutz. Er gilt für alle Mandanten.',
      ),
    ).toBeTruthy()
    expect(
      within(await panelOf('Datenschutzhinweise')).getByText(
        'Ein leerer Text blendet den Link im Fuß aus.',
      ),
    ).toBeTruthy()
  })

  it('say so while no legal notice is kept', async () => {
    server.answer('GET', '/instance/legal-texts', {
      ...kept,
      imprint: { text: null, changedAt: null, changedBy: null },
    })
    await area('/instanz/rechtstexte')

    expect(
      within(await panelOf('Impressum')).getByText(
        'Noch ist kein Impressum hinterlegt, und im Fuß der Anmeldung fehlt der Link dazu.',
      ),
    ).toBeTruthy()
  })

  it('save one text on its own, and leave the other one out of the request', async () => {
    server.answer('GET', '/instance/legal-texts', kept)
    const saved = {
      ...kept,
      privacy: {
        text: 'Verantwortlich ist die Probewerk GmbH.',
        changedAt: '2026-10-14T08:00:00.000Z',
        changedBy: 'Anna Abel',
      },
    }

    server.answer('PUT', '/instance/legal-texts', saved)
    await area('/instanz/rechtstexte')
    const user = userEvent.setup()
    const privacy = await panelOf('Datenschutzhinweise')
    const save = within(privacy).getByRole('button', { name: 'Speichern' })

    // Nothing to save before anything was typed.
    expect((save as HTMLButtonElement).disabled).toBe(true)

    await user.type(fieldOf('Datenschutzhinweise'), 'Verantwortlich ist die Probewerk GmbH.')
    server.answer('GET', '/instance/legal-texts', saved)
    await user.click(save)

    expect(await within(privacy).findByText('Gespeichert.')).toBeTruthy()
    expect(sent('PUT', '/instance/legal-texts')).toEqual([
      { privacy: 'Verantwortlich ist die Probewerk GmbH.' },
    ])
  })

  it('keep the other text as its own save left it, where the answers come the wrong way round', async () => {
    const answered: ((body: unknown) => void)[] = []
    const heardBy = globalThis.fetch

    const privacy = {
      text: 'Alt',
      changedAt: '2026-10-02T07:10:00.000Z',
      changedBy: 'Anna Abel',
    }

    server.answer('GET', '/instance/legal-texts', { ...kept, privacy })
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            answered.push((body) => {
              resolve(
                new Response(JSON.stringify(body), {
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
            })
          })
        : heardBy(path, init),
    )
    await area('/instanz/rechtstexte')

    const user = userEvent.setup()

    for (const label of ['Impressum', 'Datenschutzhinweise']) {
      const panel = await panelOf(label)

      await user.type(fieldOf(label), ' neu')
      await user.click(within(panel).getByRole('button', { name: 'Speichern' }))
    }

    const imprint = { ...kept.imprint, text: `${kept.imprint.text ?? ''} neu` }

    // The second one knows both, the first only its own.
    const both = {
      imprint,
      privacy: { ...privacy, text: 'Alt neu', changedAt: '2026-10-14T08:00:00.000Z' },
    }

    server.answer('GET', '/instance/legal-texts', both)
    answered[1]?.(both)
    expect(
      await within(await panelOf('Datenschutzhinweise')).findByText('Gespeichert.'),
    ).toBeTruthy()
    // Read just as the other was saved: its moment, and the words from before.
    answered[0]?.({
      imprint,
      privacy: { ...privacy, changedAt: '2026-10-14T08:00:00.000Z' },
    })
    expect(await within(await panelOf('Impressum')).findByText('Gespeichert.')).toBeTruthy()
    expect(fieldOf('Datenschutzhinweise').value).toBe('Alt neu')
  })

  it('show the other text as somebody else has set it', async () => {
    server.answer('GET', '/instance/legal-texts', kept)

    const now = {
      imprint: {
        text: `${kept.imprint.text ?? ''} neu`,
        changedAt: '2026-10-14T08:00:00.000Z',
        changedBy: 'Anna Abel',
      },
      privacy: {
        text: 'Vom Kollegen',
        changedAt: '2026-10-14T07:00:00.000Z',
        changedBy: 'Bernd Blum',
      },
    }

    server.answer('PUT', '/instance/legal-texts', now)
    await area('/instanz/rechtstexte')

    const user = userEvent.setup()
    const imprint = await panelOf('Impressum')

    await user.type(fieldOf('Impressum'), ' neu')
    server.answer('GET', '/instance/legal-texts', now)
    await user.click(within(imprint).getByRole('button', { name: 'Speichern' }))
    expect(await within(imprint).findByText('Gespeichert.')).toBeTruthy()
    expect(fieldOf('Datenschutzhinweise').value).toBe('Vom Kollegen')
  })

  /**
   * The moment of a change is when it began: one that began first and had to wait may
   * well be the last one written.
   */
  it.each([
    ['later', '02'],
    ['earlier', '00'],
  ])('show what somebody else saved after us, also where that began %s', async (_, theirs) => {
    const heardBy = globalThis.fetch
    let answered: (() => void) | undefined

    server.answer('GET', '/instance/legal-texts', kept)
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        await new Promise<void>((resolve) => {
          answered = resolve
        })
      }

      return heardBy(path, init)
    })
    await area('/instanz/rechtstexte')

    const user = userEvent.setup()
    const panel = await panelOf('Impressum')
    const text = `${kept.imprint.text ?? ''} neu`
    const at = (minute: string) => `2026-10-14T08:${minute}:00.000Z`

    server.answer('PUT', '/instance/legal-texts', {
      ...kept,
      imprint: { ...kept.imprint, text, changedAt: at('01') },
    })
    await user.type(fieldOf('Impressum'), ' neu')
    await user.click(within(panel).getByRole('button', { name: 'Speichern' }))
    server.answer('GET', '/instance/legal-texts', {
      ...kept,
      imprint: { text: 'Von der Kollegin', changedAt: at(theirs), changedBy: 'Berta Blum' },
    })
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    // Read, while our answer is still on its way.
    await within(panel).findByText(/von Berta Blum/)
    answered?.()
    await waitFor(() => {
      expect(fieldOf('Impressum').value).toBe('Von der Kollegin')
      expect(fieldOf('Impressum').readOnly).toBe(false)
    })
    expect(within(panel).queryByText('Gespeichert.')).toBeNull()
  })

  it('keep a text set back after a lost answer (opengewerk#1417)', async () => {
    server.answer('GET', '/instance/legal-texts', kept)
    server.answer('PUT', '/instance/legal-texts', { message: 'Gerade nicht.' }, 503)

    const { queries } = await area('/instanz/rechtstexte')
    const user = userEvent.setup()
    const panel = await panelOf('Impressum')
    const before = fieldOf('Impressum').value

    // The foot of the sign in shows a link to them.
    queries.setQueryData(legalTextsQuery.queryKey, { imprint: null, privacy: null })
    await user.type(fieldOf('Impressum'), ' neu')
    await user.click(within(panel).getByRole('button', { name: 'Speichern' }))
    expect(await within(panel).findByRole('alert')).toBeTruthy()
    await waitFor(() => {
      expect(queries.getQueryState(legalTextsQuery.queryKey)?.isInvalidated).toBe(true)
    })
    await user.type(fieldOf('Impressum'), '{Backspace>4/}')
    // It came through all the same.
    server.answer('GET', '/instance/legal-texts', {
      ...kept,
      imprint: { ...kept.imprint, text: `${before} neu`, changedBy: 'Berta Blum' },
    })
    await act(() => queries.invalidateQueries({ queryKey: ['instance-legal-texts'] }))
    await within(panel).findByText(/von Berta Blum/)
    expect(fieldOf('Impressum').value).toBe(before)
  })

  it('take a text off when it is emptied, by sending it empty', async () => {
    server.answer('GET', '/instance/legal-texts', kept)
    const saved = {
      ...kept,
      imprint: { text: null, changedAt: '2026-10-14T08:00:00.000Z', changedBy: 'Anna Abel' },
    }

    server.answer('PUT', '/instance/legal-texts', saved)
    await area('/instanz/rechtstexte')
    const user = userEvent.setup()
    const imprint = await panelOf('Impressum')

    await user.clear(fieldOf('Impressum'))
    server.answer('GET', '/instance/legal-texts', saved)
    await user.click(within(imprint).getByRole('button', { name: 'Speichern' }))

    expect(await within(imprint).findByText('Gespeichert.')).toBeTruthy()
    expect(sent('PUT', '/instance/legal-texts')).toEqual([{ imprint: '' }])
  })

  it('show the text as the page will, as text and never as HTML', async () => {
    server.answer('GET', '/instance/legal-texts', {
      ...kept,
      imprint: { ...kept.imprint, text: '# Impressum\n\n<b>fett</b> und **fett**' },
    })
    await area('/instanz/rechtstexte')
    const user = userEvent.setup()
    const imprint = await panelOf('Impressum')

    await user.click(within(imprint).getByRole('button', { name: 'Vorschau' }))

    const preview = within(imprint).getByRole('region', { name: 'Vorschau: Impressum' })

    expect(within(preview).getByRole('heading', { name: 'Impressum' })).toBeTruthy()
    expect(within(preview).getByText('fett', { selector: 'strong' })).toBeTruthy()
    expect(preview.textContent).toContain('<b>fett</b>')
    expect(preview.querySelector('b')).toBeNull()
  })

  it('refuse a text that is too long before it is sent', async () => {
    server.answer('GET', '/instance/legal-texts', kept)
    await area('/instanz/rechtstexte')
    const privacy = await panelOf('Datenschutzhinweise')
    const field = fieldOf('Datenschutzhinweise')
    const user = userEvent.setup()

    await user.click(field)
    await user.paste('x'.repeat(40_001))

    expect(within(privacy).getByText('Höchstens 40.000 Zeichen.')).toBeTruthy()
    expect(
      (within(privacy).getByRole('button', { name: 'Speichern' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })
})

describe('a change of the legal texts in the log of the instance', () => {
  it('is named as the screen names them, with the way it was made', async () => {
    const change: AuditChange = {
      changeId: 'c-1',
      changedAt: '2026-10-02T07:10:00.000Z',
      operation: 'update',
      table: 'instance_settings',
      recordId: '1',
      userId: 'u-1',
      deviceId: null,
      reason: 'instance.legal',
      databaseRole: 'opengewerk_app',
      firstSequence: 0,
      lastSequence: 0,
      fields: [{ field: 'imprint', before: null, after: '**Probewerk GmbH**\nAm Probehang 4' }],
    }
    const log: InstanceLogPage = {
      changes: [change],
      next: null,
      titles: { '1': { table: 'instance_settings', field: null, title: null, kind: null } },
      people: { 'u-1': 'Anna Abel' },
      devices: {},
    }

    server.answer('GET', '/instance/log', log)
    await area('/instanz/protokoll')

    const table = await screen.findByRole('table', { name: 'Änderungen an der Instanz' })
    const row = within(table).getAllByRole('row')[1]

    expect(row?.textContent).toContain('Rechtstexte der Instanz')
    expect(row?.textContent).toContain('Impressum neu')
    expect(row?.textContent).toContain('Rechtstexte ändern')
  })
})
