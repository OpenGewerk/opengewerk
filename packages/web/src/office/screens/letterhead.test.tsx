import { defaultLetterPaperLayout, type LetterPaperLayout, type RoleKey } from '@opengewerk/domain'
import { holdAnswer } from '@opengewerk/platform-web/testing'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { LetterheadScreen } from './letterhead.js'
import { aTab } from '../../app/test-tab.js'
import { aTenantChoice } from '../../session/test-tenants.js'

/**
 * The letterhead screen. Two people meet it: the owner, who changes it, and
 * the office, which reads it because it writes the documents it ends up on.
 * The second one must see the same letterhead and have nothing to press.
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

const stored = {
  companyName: null,
  street: 'Hafenstraße',
  houseNumber: '12',
  postalCode: '20457',
  city: 'Hamburg',
  country: 'DE',
  phone: null,
  email: null,
  website: null,
  taxNumber: '22/815/08154',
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

function signedInAs(...roles: RoleKey[]) {
  serverSays('GET', '/api/auth/get-session', {
    user: { id: 'u-1', email: 'chefin@nord.example.de', name: 'Christa Chefin' },
    session: { activeTenantId: 't-1' },
  })
  serverSays('GET', '/auth/tenants', [aTenantChoice(roles)])
}

beforeEach(() => {
  calls = []
  answers = new Map()

  serverSays('GET', '/settings/letterhead', stored)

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

describe('the letterhead screen for the owner', () => {
  it('starts from what is stored, with the name of the business in view', async () => {
    signedInAs('owner')
    render(inQueries(<LetterheadScreen />))

    const street = await screen.findByLabelText('Straße')
    expect((street as HTMLInputElement).value).toBe('Hafenstraße')

    // An empty name prints the name of the business, and the placeholder
    // says so before anybody wonders.
    const name = screen.getByLabelText('Name auf den Belegen') as HTMLInputElement
    expect(name.value).toBe('')
    expect(name.placeholder).toBe('Elektro Nord GmbH')

    const business = screen.getByLabelText('Name des Betriebs') as HTMLInputElement
    expect(business.value).toBe('Elektro Nord GmbH')
    expect(business.readOnly).toBe(false)
  })

  it('sends the whole letterhead when it is saved, and says that it was', async () => {
    signedInAs('owner')
    serverSays('PUT', '/settings/letterhead', { ...stored, iban: 'DE89 3704 0044 0532 0130 00' })
    render(inQueries(<LetterheadScreen />))

    const person = userEvent.setup()
    await person.type(await screen.findByLabelText('IBAN'), 'DE89 3704 0044 0532 0130 00')
    serverSays('GET', '/settings/letterhead', { ...stored, iban: 'DE89 3704 0044 0532 0130 00' })
    await person.click(await screen.findByRole('button', { name: 'Briefkopf speichern' }))

    expect(await screen.findByText('Gespeichert.')).toBeTruthy()

    const sent = calls.find((call) => call.method === 'PUT')?.body as Record<string, string>
    expect(sent['iban']).toBe('DE89 3704 0044 0532 0130 00')
    expect(sent['street']).toBe('Hafenstraße')
    expect(sent['companyName']).toBe('')
    expect(sent['businessName']).toBe('Elektro Nord GmbH')
  })

  /**
   * The name of the business, which only the first run wrote before (#276).
   * After saving, the list of memberships is asked again, because the top bar
   * and "Betrieb wählen" read the name from there.
   */
  it('renames the business, and asks for the list the top bar shows again', async () => {
    signedInAs('owner')
    serverSays('PUT', '/settings/letterhead', { ...stored, businessName: 'Elektro Nord' })
    render(inQueries(<LetterheadScreen />))

    const person = userEvent.setup()
    const business = await screen.findByLabelText('Name des Betriebs')
    await person.clear(business)
    await person.type(business, 'Elektro Nord')

    // The name for the documents falls back to it, and says so as it is typed.
    const printed = screen.getByLabelText('Name auf den Belegen') as HTMLInputElement
    expect(printed.placeholder).toBe('Elektro Nord')

    const asked = () =>
      calls.filter((call) => call.method === 'GET' && call.path === '/auth/tenants').length
    const before = asked()

    serverSays('GET', '/settings/letterhead', { ...stored, businessName: 'Elektro Nord' })
    await person.click(screen.getByRole('button', { name: 'Briefkopf speichern' }))
    expect(await screen.findByText('Gespeichert.')).toBeTruthy()

    const sent = calls.find((call) => call.method === 'PUT')?.body as Record<string, string>
    expect(sent['businessName']).toBe('Elektro Nord')
    await vi.waitFor(() => {
      expect(asked()).toBeGreaterThan(before)
    })
  })

  it('shows what was saved, also where a reading from before comes after it (#1365)', async () => {
    signedInAs('owner')
    render(inQueries(<LetterheadScreen />))

    const user = userEvent.setup()
    const street = () => screen.getByLabelText<HTMLInputElement>('Straße')

    await screen.findByLabelText('Straße')

    const read = () =>
      calls.filter(({ method, path }) => method === 'GET' && path === '/settings/letterhead').length
    const before = read()
    const release = holdAnswer('GET', '/settings/letterhead')

    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => {
      expect(read()).toBe(before + 1)
    })
    await user.clear(street())
    await user.type(street(), 'Werftweg')
    serverSays('PUT', '/settings/letterhead', { ...stored, street: 'Werftweg' })
    serverSays('GET', '/settings/letterhead', { ...stored, street: 'Werftweg' })
    await user.click(screen.getByRole('button', { name: 'Briefkopf speichern' }))
    expect(await screen.findByText('Gespeichert.')).toBeTruthy()
    release()
    await waitFor(() => {
      expect(street().readOnly).toBe(false)
    })
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20)
      })
    })
    expect(street().value).toBe('Werftweg')
  })

  it('shows what was saved, also where the answer to a logo from before comes after it (#1365)', async () => {
    const logo = { fileName: 'logo.png' }

    signedInAs('owner')
    serverSays('GET', '/settings/letterhead', { ...stored, logo })
    render(inQueries(<LetterheadScreen />))

    const user = userEvent.setup()
    const street = () => screen.getByLabelText<HTMLInputElement>('Straße')

    await screen.findByLabelText('Straße')
    serverSays('DELETE', '/settings/letterhead/logo', stored)

    const release = holdAnswer('DELETE', '/settings/letterhead/logo')

    await user.click(screen.getByRole('button', { name: /Logo entfernen|^Entfernen/ }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Entfernen' }),
    )
    serverSays('PUT', '/settings/letterhead', { ...stored, street: 'Werftweg' })
    serverSays('GET', '/settings/letterhead', { ...stored, street: 'Werftweg' })
    fireEvent.change(street(), { target: { value: 'Werftweg' } })
    fireEvent.click(screen.getByText('Briefkopf speichern'))
    expect(await screen.findByText('Gespeichert.')).toBeTruthy()
    await waitFor(() => {
      expect(street().readOnly).toBe(false)
    })
    release()
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20)
      })
    })
    expect(street().value).toBe('Werftweg')
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('takes the question about the logo back where somebody else sets another one (#1460)', async () => {
    const logo = { mediaType: 'image/png', sizeBytes: 100 }

    signedInAs('owner')
    serverSays('GET', '/settings/letterhead', { ...stored, logo })
    render(inQueries(<LetterheadScreen />))

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /Logo entfernen|^Entfernen/ }))
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
    serverSays('GET', '/settings/letterhead', { ...stored, logo: { ...logo, sizeBytes: 200 } })
    await act(async () => {
      window.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull()
    })
    expect(calls.filter((call) => call.method === 'DELETE')).toEqual([])
  })

  it('keeps what is typed while somebody else saves another field, and sends theirs along (#1460)', async () => {
    signedInAs('owner')
    render(inQueries(<LetterheadScreen />))

    const user = userEvent.setup()

    await user.type(await screen.findByLabelText('IBAN'), 'DE02')
    serverSays('GET', '/settings/letterhead', { ...stored, phone: '040 1234' })
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    expect(await screen.findByDisplayValue('040 1234')).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('IBAN').value).toBe('DE02')

    await user.click(screen.getByRole('button', { name: 'Briefkopf speichern' }))
    await waitFor(() => {
      expect(calls.find(({ method }) => method === 'PUT')?.body).toMatchObject({
        iban: 'DE02',
        phone: '040 1234',
      })
    })
  })

  it('says at the field that the name is missing, and sends nothing without one', async () => {
    signedInAs('owner')
    render(inQueries(<LetterheadScreen />))

    const person = userEvent.setup()
    await person.clear(await screen.findByLabelText('Name des Betriebs'))

    expect(await screen.findByText('Der Name des Betriebs fehlt.')).toBeTruthy()

    await person.click(screen.getByRole('button', { name: 'Briefkopf speichern' }))

    expect(calls.some((call) => call.method === 'PUT')).toBe(false)
  })

  it('shows the reason the server gives when it refuses', async () => {
    signedInAs('owner')
    serverSays(
      'PUT',
      '/settings/letterhead',
      { message: 'Die IBAN stimmt nicht, ihre Länge oder ihre Prüfziffern passen nicht.' },
      400,
    )
    render(inQueries(<LetterheadScreen />))

    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Briefkopf speichern' }))

    expect((await screen.findByRole('alert')).textContent).toContain('Prüfziffern')
  })
})

describe('the letterhead screen for the office', () => {
  it('shows the same letterhead, and nothing that would change it', async () => {
    signedInAs('office')
    render(inQueries(<LetterheadScreen />))

    const street = (await screen.findByLabelText('Straße')) as HTMLInputElement
    expect(street.value).toBe('Hafenstraße')
    expect(street.readOnly).toBe(true)

    const business = screen.getByLabelText('Name des Betriebs') as HTMLInputElement
    expect(business.value).toBe('Elektro Nord GmbH')
    expect(business.readOnly).toBe(true)

    expect(await screen.findByText('Ändern kann den Briefkopf nur der Inhaber.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Briefkopf speichern' })).toBeNull()
    expect(screen.queryByText('Logo wählen')).toBeNull()
  })
})

/**
 * The letter paper (#1411): what is uploaded or changed is a draft, and every
 * button sends along the picture and the layout it was pressed for.
 */
describe('the letter paper', () => {
  const laidOut = (layout: Partial<LetterPaperLayout> = {}): LetterPaperLayout => ({
    ...defaultLetterPaperLayout,
    ...layout,
  })
  const paper = (letter: string, layout: Partial<LetterPaperLayout> = {}) => ({
    sha256: letter.repeat(64),
    mediaType: 'image/png',
    sizeBytes: 1000,
    layout: laidOut(layout),
  })
  const withPaper = (active: unknown, draft: unknown) => ({ ...stored, paper: { active, draft } })
  const seen = (letter: string, layout: Partial<LetterPaperLayout> = {}) => ({
    seen: { sha256: letter.repeat(64), layout: laidOut(layout) },
  })
  /** Every setting away from what a letter paper starts with. */
  const elsewhere = {
    pages: 'first',
    followingPagesTopMm: 52,
    senderLine: false,
    footerRaiseMm: 8,
  } as const
  const root = '/settings/letterhead/paper'

  const show = async (view: unknown, ...roles: RoleKey[]) => {
    signedInAs(...(roles.length > 0 ? roles : (['owner'] as const)))
    serverSays('GET', '/settings/letterhead', view)
    render(inQueries(<LetterheadScreen />))
    await screen.findByRole('region', { name: 'Eigenes Briefpapier' })

    return userEvent.setup()
  }
  /** The answer to a change, and what is read from then on. */
  const becomes = (method: string, path: string, view: unknown) => {
    serverSays(method, path, view)
    serverSays('GET', '/settings/letterhead', view)
  }
  const button = (name: string) => screen.queryByRole('button', { name })
  const locked = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name }).disabled
  const picker = () => screen.getByLabelText<HTMLInputElement>('Bild des Briefpapiers')
  const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name)
  const top = () => field('Raum oben auf Folgeseiten')
  const raise = () => field('Fußzeile höher setzen')
  /** The four settings as somebody reads them off the screen. */
  const onScreen = () => ({
    pages: field('Nur Seite 1').checked ? 'first' : 'all',
    followingPagesTopMm: Number(top().value),
    senderLine: field('Drucken').checked,
    footerRaiseMm: Number(raise().value),
  })

  it('offers only to choose one while there is none', async () => {
    await show(stored)

    expect(await screen.findByRole('button', { name: 'Briefpapier wählen' })).toBeTruthy()
    expect(screen.getByText('Noch kein Briefpapier.')).toBeTruthy()

    for (const name of [
      'Aktivieren',
      'Entwurf verwerfen',
      'Briefpapier entfernen',
      'Vorschau öffnen',
    ]) {
      expect(button(name)).toBeNull()
    }
  })

  it('uploads a picture as a draft, and turns one over 2 MB away before it is sent', async () => {
    const person = await show(stored)

    await screen.findByRole('button', { name: 'Briefpapier wählen' })
    becomes('PUT', `${root}/draft`, withPaper(null, paper('a')))

    await person.upload(
      picker(),
      new File([new Uint8Array(2_000_001)], 'gross.png', { type: 'image/png' }),
    )
    expect((await screen.findByRole('alert')).textContent).toContain('größer als 2 MB')
    expect(calls.some((call) => call.method === 'PUT')).toBe(false)

    await person.upload(
      picker(),
      new File([new Uint8Array(2_000_000)], 'passt.png', { type: 'image/png' }),
    )
    expect(await screen.findByText('Entwurf, noch nicht aktiv')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('activates the draft that is shown, after asking', async () => {
    const person = await show(withPaper(paper('a'), paper('b', { followingPagesTopMm: 60 })))

    becomes('POST', `${root}/activate`, withPaper(paper('b', { followingPagesTopMm: 60 }), null))
    await person.click(await screen.findByRole('button', { name: 'Aktivieren' }))

    const dialog = await screen.findByRole('alertdialog')

    expect(calls.some((call) => call.method === 'POST')).toBe(false)
    await person.click(within(dialog).getByRole('button', { name: 'Aktivieren' }))
    await vi.waitFor(() => {
      expect(screen.queryByText('Entwurf, noch nicht aktiv')).toBeNull()
    })
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      path: `${root}/activate`,
      body: seen('b', { followingPagesTopMm: 60 }),
    })
  })

  it('drops the draft, and takes the paper in use away, each for the one it shows', async () => {
    const person = await show(withPaper(paper('a'), paper('b')))

    becomes('POST', `${root}/discard`, withPaper(paper('a'), null))

    await person.click(await screen.findByRole('button', { name: 'Entwurf verwerfen' }))
    await person.click(await screen.findByRole('button', { name: 'Verwerfen' }))
    await vi.waitFor(() => {
      expect(button('Entwurf verwerfen')).toBeNull()
    })
    await vi.waitFor(() => {
      expect(locked('Briefpapier entfernen')).toBe(false)
    })

    becomes('POST', `${root}/remove`, stored)
    await person.click(screen.getByRole('button', { name: 'Briefpapier entfernen' }))
    await person.click(await screen.findByRole('button', { name: 'Entfernen' }))
    expect(await screen.findByText('Noch kein Briefpapier.')).toBeTruthy()

    expect(calls.filter((call) => call.method === 'POST')).toMatchObject([
      { path: `${root}/discard`, body: seen('b') },
      { path: `${root}/remove`, body: seen('a') },
    ])
  })

  it('takes a room of 15 to 80 mm, and says that a change of the paper in use is a draft', async () => {
    const person = await show(withPaper(paper('a'), null))
    const room = await screen.findByLabelText('Raum oben auf Folgeseiten')

    expect(await screen.findByText(/Eine Änderung wird zuerst ein Entwurf/)).toBeTruthy()
    becomes('PUT', `${root}/layout`, withPaper(paper('a'), paper('a', { followingPagesTopMm: 80 })))

    for (const refused of ['14', '81', 'viel']) {
      await person.clear(room)
      await person.type(room, refused)
      expect(screen.getByText(/zwischen 15 und 80 mm/)).toBeTruthy()
    }

    await person.clear(room)
    await person.type(room, '80')
    await person.click(screen.getByRole('button', { name: 'Einstellungen übernehmen' }))
    expect(await screen.findByText('Entwurf, noch nicht aktiv')).toBeTruthy()
    expect(calls.filter((call) => call.method === 'PUT')).toMatchObject([
      {
        path: `${root}/layout`,
        body: { ...seen('a'), layout: laidOut({ followingPagesTopMm: 80 }) },
      },
    ])
  })

  it('keeps all four settings with one button', async () => {
    const person = await show(withPaper(null, paper('a')))

    await screen.findByLabelText('Raum oben auf Folgeseiten')
    expect(onScreen()).toEqual({
      pages: 'all',
      followingPagesTopMm: 45,
      senderLine: true,
      footerRaiseMm: 0,
    })
    expect(button('Einstellungen übernehmen')).toBeNull()

    becomes('PUT', `${root}/layout`, withPaper(null, paper('a', elsewhere)))
    await person.clear(top())
    await person.type(top(), '52')
    await person.click(field('Nur Seite 1'))
    await person.click(field('Weglassen'))
    await person.clear(raise())
    await person.type(raise(), '8')
    await person.click(screen.getByRole('button', { name: 'Einstellungen übernehmen' }))

    await vi.waitFor(() => {
      expect(button('Einstellungen übernehmen')).toBeNull()
    })
    expect(calls.filter((call) => call.method === 'PUT')).toMatchObject([
      { path: `${root}/layout`, body: { ...seen('a'), layout: laidOut(elsewhere) } },
    ])
    expect(onScreen()).toEqual(elsewhere)
    // Held for a moment more, until the change is through.
    await waitFor(() => {
      expect(locked('Aktivieren')).toBe(false)
    })
  })

  it('takes a footer 0 to 20 mm further up, and neither keeps nor shows anything else', async () => {
    const person = await show(withPaper(null, paper('a', { footerRaiseMm: 5 })))

    await screen.findByLabelText('Fußzeile höher setzen')

    for (const refused of ['-1', '21', '4,5', 'viel', '']) {
      await person.clear(raise())

      if (refused !== '') {
        await person.type(raise(), refused)
      }

      expect(screen.getByText(/um 0 bis 20 mm höher setzen/), refused).toBeTruthy()
      expect(raise().getAttribute('aria-invalid')).toBe('true')
      expect(locked('Einstellungen übernehmen')).toBe(true)
      expect(locked('Vorschau öffnen')).toBe(true)
      expect(locked('Aktivieren')).toBe(true)
      await person.type(raise(), '{Enter}')
    }

    expect(calls.some((call) => call.method === 'PUT')).toBe(false)

    for (const fine of ['0', '20']) {
      await person.clear(raise())
      await person.type(raise(), fine)
      expect(screen.queryByText(/um 0 bis 20 mm höher setzen/)).toBeNull()
      expect(locked('Einstellungen übernehmen')).toBe(false)
      expect(locked('Vorschau öffnen')).toBe(false)
    }
  })

  it('locks the room with the first page alone, and puts back one that could not be kept', async () => {
    const person = await show(withPaper(null, paper('a', { followingPagesTopMm: 52 })))

    await screen.findByLabelText('Raum oben auf Folgeseiten')

    // One that is wrong or missing goes back to the one that is kept.
    for (const refused of ['14', '']) {
      await person.clear(top())

      if (refused !== '') {
        await person.type(top(), refused)
      }

      expect(locked('Einstellungen übernehmen')).toBe(true)
      await person.click(field('Nur Seite 1'))
      expect(top().value).toBe('52')
      expect(top().disabled).toBe(true)
      expect(screen.getByText(/Gilt nur mit Briefpapier auf allen Seiten/)).toBeTruthy()
      expect(locked('Einstellungen übernehmen')).toBe(false)
      await person.click(field('Alle Seiten'))
      expect(top().disabled).toBe(false)
    }

    // One that is fine stays, there and back.
    await person.clear(top())
    await person.type(top(), '60')
    await person.click(field('Nur Seite 1'))
    expect(top().value).toBe('60')
    await person.click(field('Alle Seiten'))
    expect(top().value).toBe('60')
  })

  it('names what waits for the settings, and activating only with a draft', async () => {
    const said = () => screen.getByText(/Erst übernehmen/).textContent
    const person = await show(withPaper(paper('a'), null))

    await person.click(await screen.findByLabelText('Weglassen'))
    expect(button('Aktivieren')).toBeNull()
    expect(said()).not.toContain('Aktivieren')
    expect(said()).toContain('Daraus wird ein Entwurf')
    expect(said()).toContain('Ein anderes Bild wählen geht, sobald')

    // Somebody else begins a draft, and what waits is that as well.
    serverSays('GET', '/settings/letterhead', withPaper(paper('a'), paper('b')))
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    await screen.findByRole('button', { name: 'Aktivieren' })
    expect(field('Weglassen').checked).toBe(true)
    expect(said()).toContain('Aktivieren und ein anderes Bild wählen geht, sobald')
  })

  it('previews what is on the screen, and lets nothing go on without it', async () => {
    const person = await show(withPaper(paper('a'), paper('b')))
    const tab = aTab()

    vi.stubGlobal('open', () => tab)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:vorschau')
    await screen.findByLabelText('Weglassen')
    expect(locked('Aktivieren')).toBe(false)
    expect(locked('Anderes Bild wählen')).toBe(false)
    expect(screen.queryByText(/Erst übernehmen/)).toBeNull()

    await person.click(field('Weglassen'))
    expect(
      screen.getAllByRole('status').some((said) => said.textContent.includes('Erst übernehmen')),
    ).toBe(true)
    expect(locked('Aktivieren')).toBe(true)
    expect(locked('Anderes Bild wählen')).toBe(true)
    expect(picker().disabled).toBe(true)

    await person.click(screen.getByRole('button', { name: 'Vorschau öffnen' }))
    await vi.waitFor(() => {
      expect(tab.location.href).toBe('blob:vorschau')
    })

    const asked = new URLSearchParams(
      calls.find((call) => call.path.startsWith(`${root}/preview`))?.path.split('?')[1],
    )

    expect(JSON.parse(asked.get('layout') ?? '')).toEqual(laidOut({ senderLine: false }))
    // For the draft that is shown, as it is kept.
    expect({ seen: JSON.parse(asked.get('seen') ?? '') as unknown }).toEqual(seen('b'))
    expect(calls.some((call) => call.method !== 'GET')).toBe(false)

    // Put back by hand, there is nothing left to keep.
    await person.click(field('Drucken'))
    expect(locked('Aktivieren')).toBe(false)
    expect(locked('Anderes Bild wählen')).toBe(false)
  })

  it.each([
    ['pages', 'first'],
    ['followingPagesTopMm', 60],
    ['senderLine', false],
    ['footerRaiseMm', 9],
  ] as const)(
    'shows what somebody else set meanwhile, beside what is typed: %s',
    async (name, value) => {
      const person = await show(withPaper(null, paper('a')))

      await screen.findByLabelText('Fußzeile höher setzen')
      await person.clear(raise())
      await person.type(raise(), '3')

      // The answer to a button is where the screen learns of it.
      serverSays('POST', `${root}/discard`, { message: 'Es wurde inzwischen geändert.' }, 409)
      serverSays('GET', '/settings/letterhead', withPaper(null, paper('a', { [name]: value })))
      await person.click(screen.getByRole('button', { name: 'Entwurf verwerfen' }))
      await person.click(await screen.findByRole('button', { name: 'Verwerfen' }))

      await vi.waitFor(() => {
        const { version: _, ...now } = laidOut({ [name]: value, footerRaiseMm: 3 })

        expect(onScreen()).toEqual(now)
      })
      expect(button('Einstellungen übernehmen')).toBeTruthy()
    },
  )

  const readsAnew = async (view: unknown) => {
    serverSays('GET', '/settings/letterhead', view)
    await act(async () => {
      window.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
  }

  it('keeps what is typed where somebody else changes the draft, and keeps both (#1460)', async () => {
    const person = await show(withPaper(null, paper('a')))

    await screen.findByLabelText('Fußzeile höher setzen')
    await typeOver(person, raise(), '8')
    await readsAnew(withPaper(null, paper('a', { senderLine: false })))
    await waitFor(() => {
      expect(field('Weglassen').checked).toBe(true)
    })
    expect(raise().value).toBe('8')

    becomes(
      'PUT',
      `${root}/layout`,
      withPaper(null, paper('a', { senderLine: false, footerRaiseMm: 8 })),
    )
    await person.click(screen.getByRole('button', { name: 'Einstellungen übernehmen' }))
    await waitFor(() => {
      expect(button('Einstellungen übernehmen')).toBeNull()
    })
    expect(calls.filter((call) => call.method === 'PUT')).toMatchObject([
      {
        body: {
          ...seen('a', { senderLine: false }),
          layout: laidOut({ senderLine: false, footerRaiseMm: 8 }),
        },
      },
    ])
  })

  it('is not stuck where somebody else locks the room over a length half typed', async () => {
    const person = await show(withPaper(null, paper('a', { followingPagesTopMm: 52 })))

    await screen.findByLabelText('Raum oben auf Folgeseiten')
    await typeOver(person, top(), '6')
    expect(locked('Vorschau öffnen')).toBe(true)
    await readsAnew(withPaper(null, paper('a', { followingPagesTopMm: 52, pages: 'first' })))
    await waitFor(() => {
      expect(field('Nur Seite 1').checked).toBe(true)
    })
    expect(top().value).toBe('52')
    expect(locked('Vorschau öffnen')).toBe(false)
    expect(locked('Aktivieren')).toBe(false)
  })

  it('keeps a length set back after an answer got lost (#1460)', async () => {
    const person = await show(withPaper(null, paper('a')))

    await screen.findByLabelText('Fußzeile höher setzen')
    await typeOver(person, raise(), '8')
    serverSays('PUT', `${root}/layout`, null, 502)
    await person.click(screen.getByRole('button', { name: 'Einstellungen übernehmen' }))
    await screen.findByRole('alert')
    await typeOver(person, raise(), '0')
    // It came through all the same.
    await readsAnew(withPaper(null, paper('a', { footerRaiseMm: 8 })))
    expect(await screen.findByRole('button', { name: 'Einstellungen übernehmen' })).toBeTruthy()
    expect(raise().value).toBe('0')
  })

  it.each([
    ['Aktivieren', paper('b'), paper('c')],
    ['Entwurf verwerfen', paper('b'), paper('a', { senderLine: false })],
    ['Briefpapier entfernen', paper('c'), paper('a')],
  ])(
    'takes a question back where somebody else sets another one: %s (#1460)',
    async (name, active, draft) => {
      const person = await show(withPaper(paper('b'), paper('a')))

      await person.click(await screen.findByRole('button', { name }))
      expect(await screen.findByRole('alertdialog')).toBeTruthy()
      await readsAnew(withPaper(active, draft))
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).toBeNull()
      })
      expect(calls.some((call) => call.method === 'POST')).toBe(false)
    },
  )

  it('takes nothing typed into a draft over to the paper in use, also where both look alike', async () => {
    const person = await show(withPaper(paper('a'), paper('a')))

    await screen.findByLabelText('Fußzeile höher setzen')
    await person.clear(raise())
    await person.type(raise(), '3')
    becomes('POST', `${root}/discard`, withPaper(paper('a'), null))
    await person.click(screen.getByRole('button', { name: 'Entwurf verwerfen' }))
    await person.click(await screen.findByRole('button', { name: 'Verwerfen' }))

    await vi.waitFor(() => {
      expect(button('Entwurf verwerfen')).toBeNull()
    })
    expect(onScreen().footerRaiseMm).toBe(laidOut().footerRaiseMm)
    expect(button('Einstellungen übernehmen')).toBeNull()
  })

  /** Keeps back every answer to a change until it is let through. */
  const holdChanges = () => {
    const server = fetch
    let letThrough = () => undefined as void
    const held = new Promise<void>((resolve) => {
      letThrough = resolve
    })

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const answer = await server(path, init)

      if ((init?.method ?? 'GET') !== 'GET') {
        await held
      }

      return answer
    })

    return () => {
      letThrough()
    }
  }
  /** Types over what is there; `clear` refuses a field that is only read. */
  const typeOver = (
    person: ReturnType<typeof userEvent.setup>,
    into: HTMLInputElement,
    typed: string,
  ) =>
    person.type(into, typed, {
      initialSelectionStart: 0,
      initialSelectionEnd: into.value.length,
    })
  /** Tries all four settings while a change is on its way, and loses none of them to its answer. */
  const losesNothing = async (
    person: ReturnType<typeof userEvent.setup>,
    letThrough: () => void,
  ) => {
    await typeOver(person, top(), '60')
    await typeOver(person, raise(), '12')
    await person.click(field(field('Drucken').checked ? 'Weglassen' : 'Drucken'))
    await person.click(field('Nur Seite 1'))

    const before = onScreen()

    letThrough()
    await vi.waitFor(() => {
      expect(locked('Anderes Bild wählen')).toBe(false)
    })
    expect(onScreen()).toEqual(before)

    // Answered, the settings are open again, and what is typed waits to be kept.
    await typeOver(person, raise(), '12')
    expect(raise().value).toBe('12')
    expect(locked('Aktivieren')).toBe(true)
    await person.click(field('Nur Seite 1'))
    expect(field('Nur Seite 1').checked).toBe(true)
  }

  it('takes no other setting while the settings are being kept', async () => {
    const person = await show(withPaper(null, paper('a')))

    await person.click(await screen.findByLabelText('Weglassen'))
    becomes('PUT', `${root}/layout`, withPaper(null, paper('a', { senderLine: false })))

    const letThrough = holdChanges()

    await person.click(screen.getByRole('button', { name: 'Einstellungen übernehmen' }))
    await losesNothing(person, letThrough)
  })

  it('takes no other setting while a picture is being uploaded', async () => {
    const person = await show(withPaper(null, paper('a')))

    await screen.findByLabelText('Weglassen')
    becomes('PUT', `${root}/draft`, withPaper(null, paper('b')))

    const letThrough = holdChanges()

    await person.upload(picker(), new File(['b'], 'neu.png', { type: 'image/png' }))
    await screen.findByRole('button', { name: 'Wird geprüft' })
    await losesNothing(person, letThrough)
  })

  it('leaves the focus in the length whose Enter kept the settings', async () => {
    const person = await show(withPaper(null, paper('a')))

    await screen.findByLabelText('Weglassen')
    becomes('PUT', `${root}/layout`, withPaper(null, paper('a', { footerRaiseMm: 8 })))

    const letThrough = holdChanges()

    await typeOver(person, raise(), '8{Enter}')
    await vi.waitFor(() => {
      expect(raise().readOnly).toBe(true)
    })
    expect(document.activeElement).toBe(raise())
    letThrough()
    await vi.waitFor(() => {
      expect(raise().readOnly).toBe(false)
    })
    expect(document.activeElement).toBe(raise())
  })

  /** Every button and field that would change something, as it can be used. */
  const open = () =>
    ['Aktivieren', 'Entwurf verwerfen', 'Anderes Bild wählen', 'Briefpapier entfernen'].filter(
      (name) => !screen.getByRole('button', { name }).matches(':disabled'),
    )
  const reads = () =>
    calls.filter(({ method, path }) => method === 'GET' && path === '/settings/letterhead').length

  it('is held until the state after a change is read, and writes once (#1365)', async () => {
    const person = await show(withPaper(paper('a'), paper('b')))

    await person.click(await screen.findByLabelText('Weglassen'))
    becomes('PUT', `${root}/layout`, withPaper(paper('a'), paper('b', { senderLine: false })))

    const before = reads()
    const release = holdAnswer('GET', '/settings/letterhead')

    await person.click(screen.getByRole('button', { name: 'Einstellungen übernehmen' }))
    await waitFor(() => {
      expect(reads()).toBe(before + 1)
    })
    expect(open()).toEqual([])
    expect(raise().readOnly).toBe(true)
    // It is kept by now, and the page does not ask for that once more.
    expect(screen.getByText(/Die Einstellungen sind übernommen/)).toBeTruthy()
    expect(screen.queryByText(/Erst übernehmen/)).toBeNull()
    await person.click(screen.getByRole('button', { name: 'Einstellungen übernehmen' }))
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1)

    release()
    await waitFor(() => {
      expect(open()).toHaveLength(4)
    })
    expect(field('Weglassen').checked).toBe(true)
    expect(button('Einstellungen übernehmen')).toBeNull()
    expect(screen.queryByText(/Die Einstellungen sind übernommen/)).toBeNull()
  })

  it('stays as it was, held, where the new state cannot be read, until it can (#1365)', async () => {
    const person = await show(withPaper(paper('a'), paper('b')))

    await person.click(await screen.findByRole('button', { name: 'Aktivieren' }))
    serverSays('POST', `${root}/activate`, withPaper(paper('b'), null))
    serverSays('GET', '/settings/letterhead', { message: 'Gerade nicht.' }, 503)
    await person.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Aktivieren' }),
    )

    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByText('Entwurf, noch nicht aktiv')).toBeTruthy()
    expect(open()).toEqual([])
    expect(raise().closest('fieldset[disabled]')).not.toBeNull()

    serverSays('GET', '/settings/letterhead', withPaper(paper('b'), null))
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(screen.queryByText('Entwurf, noch nicht aktiv')).toBeNull()
    })
    await waitFor(() => {
      expect(locked('Briefpapier entfernen')).toBe(false)
    })
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('shows what stands and not what was answered, where somebody else came after it (#1365)', async () => {
    const person = await show(withPaper(null, paper('a')))

    await person.click(await screen.findByLabelText('Weglassen'))
    // Set back by somebody else before it is read: it looks as if nothing had changed.
    serverSays('PUT', `${root}/layout`, withPaper(null, paper('a', { senderLine: false })))
    await person.click(screen.getByRole('button', { name: 'Einstellungen übernehmen' }))

    await waitFor(() => {
      expect(field('Drucken').checked).toBe(true)
    })
    expect(button('Einstellungen übernehmen')).toBeNull()
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
  })

  it('is held as well for whoever left the page during a change and came back (#1365)', async () => {
    signedInAs('owner')
    serverSays('GET', '/settings/letterhead', withPaper(paper('a'), paper('b')))

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const page = (
      <QueryClientProvider client={client}>
        <InRouter>
          <LetterheadScreen />
        </InRouter>
      </QueryClientProvider>
    )
    const left = render(page)
    const person = userEvent.setup()

    await person.click(await screen.findByRole('button', { name: 'Entwurf verwerfen' }))
    serverSays('POST', `${root}/discard`, withPaper(paper('a'), null))

    const release = holdAnswer('POST', `${root}/discard`)

    await person.click(await screen.findByRole('button', { name: 'Verwerfen' }))
    left.unmount()
    render(page)
    await screen.findByRole('button', { name: 'Entwurf verwerfen' })
    expect(open()).toEqual([])
    // The letterhead beside it is another form, and is not saved.
    expect(field('Straße').readOnly).toBe(false)

    serverSays('GET', '/settings/letterhead', withPaper(paper('a'), null))
    release()
    await waitFor(() => {
      expect(button('Entwurf verwerfen')).toBeNull()
    })
    await waitFor(() => {
      expect(locked('Briefpapier entfernen')).toBe(false)
    })
  })

  it('keeps what is typed for the draft when the paper in use goes', async () => {
    const person = await show(withPaper(paper('a'), paper('b')))

    await person.click(await screen.findByLabelText('Weglassen'))
    becomes('POST', `${root}/remove`, withPaper(null, paper('b')))
    await person.click(screen.getByRole('button', { name: 'Briefpapier entfernen' }))
    await person.click(await screen.findByRole('button', { name: 'Entfernen' }))
    await waitFor(() => {
      expect(button('Briefpapier entfernen')).toBeNull()
    })
    expect(field('Weglassen').checked).toBe(true)
    expect(button('Einstellungen übernehmen')).toBeTruthy()
  })

  it('keeps what is typed for a draft that came while the question was open', async () => {
    const person = await show(withPaper(paper('a'), null))

    await person.click(await screen.findByLabelText('Weglassen'))
    await person.click(screen.getByRole('button', { name: 'Briefpapier entfernen' }))
    await screen.findByRole('alertdialog')
    await readsAnew(withPaper(paper('a'), paper('b')))
    expect(await screen.findByText('Entwurf, noch nicht aktiv')).toBeTruthy()
    becomes('POST', `${root}/remove`, withPaper(null, paper('b')))
    await person.click(await screen.findByRole('button', { name: 'Entfernen' }))
    await waitFor(() => {
      expect(button('Briefpapier entfernen')).toBeNull()
    })
    await waitFor(() => {
      expect(locked('Entwurf verwerfen')).toBe(false)
    })
    expect(field('Weglassen').checked).toBe(true)
  })

  it('begins anew with the next one once the paper in use is gone', async () => {
    const person = await show(withPaper(paper('a'), null))

    await person.click(await screen.findByLabelText('Weglassen'))
    becomes('POST', `${root}/remove`, stored)
    await person.click(screen.getByRole('button', { name: 'Briefpapier entfernen' }))
    await person.click(await screen.findByRole('button', { name: 'Entfernen' }))
    await screen.findByText('Noch kein Briefpapier.')
    await readsAnew(withPaper(null, paper('b')))
    expect(((await screen.findByLabelText('Drucken')) as HTMLInputElement).checked).toBe(true)
  })

  it('says on which pages it lies', async () => {
    const person = await show(withPaper(paper('a'), paper('b', { pages: 'first' })))

    expect(
      await screen.findByText(/Neue Belege tragen dieses Briefpapier auf jeder Seite/),
    ).toBeTruthy()
    await person.click(await screen.findByRole('button', { name: 'Aktivieren' }))
    expect((await screen.findByRole('alertdialog')).textContent).toContain('tragen es auf Seite 1')
  })

  it('keeps what is typed in the letterhead when the paper changes', async () => {
    const person = await show(withPaper(null, paper('a')))

    becomes('POST', `${root}/discard`, stored)
    await person.type(await screen.findByLabelText('IBAN'), 'DE89')
    await person.click(await screen.findByRole('button', { name: 'Entwurf verwerfen' }))
    await person.click(await screen.findByRole('button', { name: 'Verwerfen' }))
    expect(await screen.findByText('Noch kein Briefpapier.')).toBeTruthy()

    expect(screen.getByLabelText<HTMLInputElement>('IBAN').value).toBe('DE89')
  })

  it('says why nothing was activated, and shows what is there now', async () => {
    const person = await show(withPaper(null, paper('a')))

    serverSays('POST', `${root}/activate`, { message: 'Es wurde inzwischen geändert.' }, 409)
    await person.click(await screen.findByRole('button', { name: 'Aktivieren' }))
    serverSays('GET', '/settings/letterhead', withPaper(null, paper('b')))
    await person.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Aktivieren' }),
    )

    expect((await screen.findByRole('alert')).textContent).toContain('inzwischen geändert')
    await vi.waitFor(() => {
      expect(screen.getByAltText<HTMLImageElement>('Der Entwurf des Briefpapiers').src).toContain(
        'b'.repeat(64),
      )
    })
  })

  const previewOf = (letter: string) =>
    `${root}/preview?seen=${encodeURIComponent(JSON.stringify(seen(letter).seen))}` +
    `&layout=${encodeURIComponent(JSON.stringify(laidOut()))}`

  it('closes the tab of a preview for a paper that is another by now, and shows that one', async () => {
    const person = await show(withPaper(null, paper('a')))
    const tab = aTab()

    vi.stubGlobal('open', () => tab)
    await screen.findByRole('button', { name: 'Vorschau öffnen' })
    serverSays('GET', previewOf('a'), { message: 'Es wurde inzwischen geändert.' }, 409)
    serverSays('GET', '/settings/letterhead', withPaper(null, paper('b')))
    await person.click(screen.getByRole('button', { name: 'Vorschau öffnen' }))

    expect((await screen.findByRole('alert')).textContent).toContain('inzwischen geändert')
    expect(tab.close).toHaveBeenCalled()
    expect(tab.location.href).toBe('')
    await waitFor(() => {
      expect(screen.getByAltText<HTMLImageElement>('Der Entwurf des Briefpapiers').src).toContain(
        'b'.repeat(64),
      )
    })
  })

  it('opens the preview in a tab, and closes it again with the reason when there is none', async () => {
    const person = await show(withPaper(null, paper('a')))
    const tab = aTab()

    vi.stubGlobal('open', () => tab)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:vorschau')

    await person.click(await screen.findByRole('button', { name: 'Vorschau öffnen' }))
    await vi.waitFor(() => {
      expect(tab.location.href).toBe('blob:vorschau')
    })
    expect(tab.close).not.toHaveBeenCalled()

    serverSays('GET', previewOf('a'), { message: 'Der Renderer antwortet nicht.' }, 503)
    await person.click(await screen.findByRole('button', { name: 'Vorschau öffnen' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Der Renderer antwortet nicht')
    expect(tab.close).toHaveBeenCalled()
  })

  it('still says why nothing was activated when a preview from before arrives', async () => {
    const person = await show(withPaper(null, paper('a')))
    const tab = aTab()

    vi.stubGlobal('open', () => tab)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:vorschau')
    await screen.findByRole('button', { name: 'Vorschau öffnen' })

    const release = holdAnswer('GET', previewOf('a'))

    await person.click(screen.getByRole('button', { name: 'Vorschau öffnen' }))
    serverSays('POST', `${root}/activate`, { message: 'Gerade nicht.' }, 503)
    await person.click(screen.getByRole('button', { name: 'Aktivieren' }))
    await person.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Aktivieren' }),
    )
    expect((await screen.findByRole('alert')).textContent).toBe('Gerade nicht.')
    release()
    await waitFor(() => {
      expect(tab.location.href).toBe('blob:vorschau')
    })
    await waitFor(() => {
      expect(locked('Vorschau öffnen')).toBe(false)
    })
    expect(screen.getByRole('alert').textContent).toBe('Gerade nicht.')
  })

  it('is shown to the office with nothing to press', async () => {
    await show(withPaper(paper('a'), paper('b', elsewhere)), 'office')

    expect(await screen.findByText('Ändern kann den Briefkopf nur der Inhaber.')).toBeTruthy()
    expect(screen.getByAltText('Das aktive Briefpapier')).toBeTruthy()
    expect(onScreen()).toEqual(elsewhere)
    expect(top().disabled).toBe(true)
    expect(raise().readOnly).toBe(true)

    for (const name of ['Alle Seiten', 'Nur Seite 1', 'Drucken', 'Weglassen']) {
      expect(field(name).closest('fieldset')?.disabled).toBe(true)
    }

    for (const name of [
      'Aktivieren',
      'Entwurf verwerfen',
      'Einstellungen übernehmen',
      'Vorschau öffnen',
      'Anderes Bild wählen',
      'Briefpapier entfernen',
    ]) {
      expect(button(name)).toBeNull()
    }
  })
})
