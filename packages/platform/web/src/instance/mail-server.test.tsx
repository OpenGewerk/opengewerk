import 'fake-indexeddb/auto'

import type { InstanceMailServerView } from '@opengewerk/platform-domain'
import { act, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { Settings } from 'lucide-react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { holdAnswer } from '../hold-answer.js'
import { aTenant, inFrame, signedIn, standInServer } from '../in-frame.js'
import type { StandIn } from '../in-frame.js'
import { InstanceFrame } from './frame.js'
import { InstanceSettingsScreen } from './settings.js'

/**
 * The mail server of the instance among its settings
 * (opengewerk-haustechnik#81), as the board "Instanz: Einstellungen" draws
 * it: what goes to an account goes out through it. The card says so in the
 * words of the application, sends what was typed and the password only
 * where one was typed, and asks before it removes anything. Saving and
 * removing send nothing before the confirmation with the password
 * (opengewerk-haustechnik#360).
 */

let server: StandIn

const kept: InstanceMailServerView = {
  host: 'smtp.example.de',
  port: 587,
  security: 'starttls',
  username: 'instanz@example.de',
  fromAddress: 'instanz@example.de',
  password: 'set',
  passwordSetAt: '2026-10-02T09:00:00.000Z',
}

async function settings() {
  const frame = (): ReactNode => (
    <InstanceFrame
      navigation={[{ to: '/instanz/einstellungen', label: 'Einstellungen', icon: Settings }]}
    />
  )

  await inFrame(frame, {
    at: '/instanz/einstellungen',
    screens: { '/instanz/einstellungen': () => <InstanceSettingsScreen /> },
  })

  return userEvent.setup()
}

/** The form of the card, once it is there. */
async function form(): Promise<HTMLFormElement> {
  return (await screen.findByLabelText('Absenderadresse')).closest('form') as HTMLFormElement
}

function sent(method: string, path: string): unknown[] {
  return server.heard
    .filter((call) => call.method === method && call.path === path)
    .map((call) => call.body)
}

/** The confirmation under the card, once a change waits for it. */
async function confirmation() {
  return within(await screen.findByRole('region', { name: 'Mailserver der Instanz bestätigen' }))
}

/** Confirms with the password of the account, and sends nothing of the mail server before. */
async function confirm(user: ReturnType<typeof userEvent.setup>) {
  const confirming = await confirmation()

  expect(sent('PUT', '/instance/mail-server')).toEqual([])
  expect(sent('DELETE', '/instance/mail-server')).toEqual([])

  await user.type(confirming.getByLabelText('Passwort'), 'ein-ordentlich-langes-passwort')
  await user.click(confirming.getByRole('button', { name: 'Weiter' }))
}

/** What the field of the port shows: nothing for the usual one. */
const portShown = () => screen.getByLabelText<HTMLInputElement>('Port').value

/** Somebody else has set this server, and the page reads it as it comes back to the front. */
async function readsAgain(set: InstanceMailServerView) {
  server.answer('GET', '/instance/mail-server', { sends: true, server: set })
  await act(async () => {
    window.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
  })
}

/** What was read is there, and the form shows what was sent, held until the answer. */
async function isStill() {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 20)
    })
  })
  expect(portShown()).toBe('')
  expect(screen.getByLabelText<HTMLInputElement>('Port').readOnly).toBe(true)
}

beforeEach(() => {
  server = standInServer()
  signedIn(server, [aTenant({ name: 'Probewerk Nord' })])
  server.answer('GET', '/instance/access', { operator: true, secondFactor: true })
  server.answer('GET', '/instance/settings', {
    mailInternalHosts: [],
    backupTime: '02:30',
    takenOverAt: null,
  })
  server.answer('POST', '/api/auth/reconfirm', { reconfirmedUntil: '2026-10-20T10:10:00.000Z' })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the mail server of the instance among its settings', () => {
  it('says what goes out through it in the words of the application, and what is missing while there is none', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: null })
    await settings()

    const card = (await form()).closest('section') as HTMLElement

    expect(
      within(card).getByText(
        'Mails an ein Konto gehen über diesen Server und über den keines Mandanten.',
      ),
    ).toBeTruthy()
    expect(within(card).getByRole('note').textContent).toBe(
      'Ohne ihn bekommt niemand einen Link zu einem neuen Passwort.',
    )
    // Nothing to remove, and the name the instance writes under is the application's.
    expect(within(card).queryByRole('button', { name: 'Mailserver entfernen' })).toBeNull()
    expect(within(card).getByText('Davor steht der Name der Anwendung.')).toBeTruthy()
  })

  it('sends what was typed, the port only where one was, and says what the mail server took', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: null })
    server.answer('PUT', '/instance/mail-server', { server: kept, check: { outcome: 'ready' } })

    const user = await settings()
    const card = await form()

    await user.type(within(card).getByLabelText('Server'), 'smtp.example.de')
    await user.type(within(card).getByLabelText('Benutzername'), 'instanz@example.de')
    await user.type(within(card).getByLabelText('Passwort'), 'postfach-4711')
    await user.type(within(card).getByLabelText('Absenderadresse'), 'instanz@example.de')
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })
    await user.click(within(card).getByRole('button', { name: 'Speichern' }))
    await confirm(user)

    expect(
      await screen.findByText(
        'Gespeichert. Die Verbindung zum Mailserver funktioniert, die Anmeldung wurde angenommen.',
      ),
    ).toBeTruthy()
    // Drawn anew, it has the focus where it was (opengewerk#1422).
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(
          screen.getByLabelText('Absenderadresse').closest('form') as HTMLFormElement,
        ).getByRole('button', { name: 'Speichern' }),
      )
    })
    expect(sent('POST', '/api/auth/reconfirm')).toEqual([
      { password: 'ein-ordentlich-langes-passwort' },
    ])
    expect(sent('PUT', '/instance/mail-server')).toEqual([
      {
        host: 'smtp.example.de',
        port: null,
        security: 'starttls',
        username: 'instanz@example.de',
        password: 'postfach-4711',
        fromAddress: 'instanz@example.de',
      },
    ])
    // The form begins again with what is kept, and the password is in no field of it.
    await waitFor(() => {
      expect(
        screen.getByText(/Gespeichert am 02.10.2026. Leer lassen, um es zu behalten./),
      ).toBeTruthy()
    })
    expect((screen.getByLabelText('Passwort') as HTMLInputElement).value).toBe('')
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('keeps the password there is where the field stays empty', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })
    server.answer('PUT', '/instance/mail-server', {
      server: { ...kept, fromAddress: 'konten@example.de' },
      check: { outcome: 'unreachable', reason: 'Der Mailserver antwortet nicht.' },
    })

    const user = await settings()
    const card = await form()
    const from = within(card).getByLabelText('Absenderadresse')

    await user.clear(from)
    await user.type(from, 'konten@example.de')
    server.answer('GET', '/instance/mail-server', {
      sends: true,
      server: { ...kept, fromAddress: 'konten@example.de' },
    })
    await user.click(within(card).getByRole('button', { name: 'Speichern' }))
    await confirm(user)

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Gespeichert, aber der Mailserver lässt sich gerade nicht erreichen: Der Mailserver antwortet nicht.',
    )
    expect(sent('PUT', '/instance/mail-server')).toEqual([
      {
        host: 'smtp.example.de',
        port: null,
        security: 'starttls',
        username: 'instanz@example.de',
        fromAddress: 'konten@example.de',
      },
    ])
  })

  it('saves nothing where the confirmation is called off', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })

    const user = await settings()
    const card = await form()

    await user.click(within(card).getByRole('button', { name: 'Speichern' }))
    await user.click((await confirmation()).getByRole('button', { name: 'Abbrechen' }))

    expect(screen.queryByRole('region', { name: 'Mailserver der Instanz bestätigen' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Speichern' })).toHaveProperty(
      'disabled',
      false,
    )
    expect(sent('POST', '/api/auth/reconfirm')).toEqual([])
    expect(sent('PUT', '/instance/mail-server')).toEqual([])
  })

  it('does not come back with the question once the form was gone, and begins with what stands then', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })

    const user = await settings()
    const readsNow = (body: unknown) => {
      server.answer('GET', '/instance/mail-server', body)
      act(() => {
        window.dispatchEvent(new Event('visibilitychange'))
      })
    }

    await user.click(within(await form()).getByRole('button', { name: 'Speichern' }))
    await confirmation()
    readsNow({ sends: false, server: null })
    expect(await screen.findByText(/Diese Instanz verschickt keine E-Mails/)).toBeTruthy()
    readsNow({ sends: true, server: { ...kept, port: 2525 } })
    expect(await screen.findByDisplayValue('2525')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Mailserver der Instanz bestätigen' })).toBeNull()
  })

  it('tries a connection without saving it, and says what the mail server said', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })
    server.answer('POST', '/instance/mail-server/check', {
      outcome: 'refused',
      reason: 'Der Mailserver smtp.example.de:587 lehnt die Anmeldung ab.',
    })

    const user = await settings()
    const card = await form()

    await user.type(within(card).getByLabelText('Passwort'), 'falsch-geraten')
    await user.click(within(card).getByRole('button', { name: 'Verbindung prüfen' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Der Mailserver smtp.example.de:587 lehnt die Anmeldung ab.',
    )
    expect(sent('POST', '/instance/mail-server/check')).toEqual([
      {
        host: 'smtp.example.de',
        port: null,
        security: 'starttls',
        username: 'instanz@example.de',
        password: 'falsch-geraten',
        fromAddress: 'instanz@example.de',
      },
    ])
    expect(sent('PUT', '/instance/mail-server')).toEqual([])
  })

  it('puts no password typed for one server beside another that somebody else sets (opengewerk#1460)', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })

    const user = await settings()
    const password = async () => within(await form()).getByLabelText<HTMLInputElement>(/^Passwort/)

    await user.type(await password(), 'geheim')
    server.answer('GET', '/instance/mail-server', {
      sends: true,
      server: { ...kept, host: 'smtp.fremd.example', port: 2525 },
    })
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    expect(await screen.findByText(/inzwischen geändert/)).toBeTruthy()
    expect((await password()).value).toBe('geheim')
    expect(screen.getByDisplayValue(kept.host)).toBeTruthy()
    expect(screen.queryByDisplayValue('smtp.fremd.example')).toBeNull()
    expect(screen.queryByDisplayValue('2525')).toBeNull()
  })

  it('does not leave the word of a check beside a server somebody else has set since', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })
    server.answer('POST', '/instance/mail-server/check', {
      outcome: 'refused',
      reason: 'Der Mailserver lehnt die Anmeldung ab.',
    })

    const user = await settings()

    await user.click(within(await form()).getByRole('button', { name: 'Verbindung prüfen' }))
    expect(await screen.findByText('Der Mailserver lehnt die Anmeldung ab.')).toBeTruthy()
    server.answer('GET', '/instance/mail-server', { sends: true, server: { ...kept, port: 2525 } })
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    expect(await screen.findByDisplayValue('2525')).toBeTruthy()
    expect(screen.queryByText('Der Mailserver lehnt die Anmeldung ab.')).toBeNull()
  })

  /** Somebody else sets another server while ours is on its way: what became of ours is said all the same. */
  it.each([
    {
      name: 'that saving was refused',
      press: 'Speichern',
      method: 'PUT',
      answer: { message: 'So nimmt ihn niemand.' },
      status: 400,
      after: { ...kept, port: 2525 },
      says: 'So nimmt ihn niemand.',
    },
    {
      name: 'that the saved one does not answer',
      press: 'Speichern',
      method: 'PUT',
      answer: {
        server: { ...kept, port: 2626 },
        check: { outcome: 'refused', reason: 'Er schweigt.' },
      },
      status: 200,
      after: { ...kept, port: 2626 },
      says: /^Gespeichert, aber .* Er schweigt\.$/,
    },
    {
      name: 'that removing was refused',
      press: 'Entfernen',
      method: 'DELETE',
      answer: { message: 'Er bleibt.' },
      status: 400,
      after: { ...kept, port: 2525 },
      says: 'Er bleibt.',
    },
    {
      name: 'that it is removed',
      press: 'Entfernen',
      method: 'DELETE',
      answer: {},
      status: 200,
      after: null,
      says: /^Der Mailserver ist entfernt, samt Anmeldung\./,
    },
  ])('says $name, also where another server was read meanwhile', async (one) => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })
    server.answer(one.method, '/instance/mail-server', one.answer, one.status)
    const user = await settings()
    const release = holdAnswer(one.method, '/instance/mail-server')

    if (one.press === 'Entfernen') {
      await user.click(within(await form()).getByRole('button', { name: 'Mailserver entfernen' }))
      await user.click(await screen.findByRole('button', { name: 'Entfernen' }))
    } else {
      await user.click(within(await form()).getByRole('button', { name: 'Speichern' }))
    }
    await confirm(user)

    await readsAgain({ ...kept, port: 2525 })
    await isStill()
    server.answer('GET', '/instance/mail-server', { sends: true, server: one.after })
    // What stands after it is read only once the word on it is drawn.
    const read = holdAnswer('GET', '/instance/mail-server')

    release()
    expect(await screen.findByText(one.says)).toBeTruthy()
    read()
    await waitFor(() => {
      expect(portShown()).toBe(one.after === null ? '' : String(one.after.port))
      expect(screen.getByLabelText<HTMLInputElement>('Port').readOnly).toBe(false)
    })
    expect(screen.getByText(one.says)).toBeTruthy()
    // The next change is not ours any more.
    await readsAgain({ ...kept, port: 4000 })
    expect(await screen.findByDisplayValue('4000')).toBeTruthy()
    expect(screen.queryByText(one.says)).toBeNull()
  })

  it('begins anew, and says nothing of its save, where somebody else has set the old server again', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })
    server.answer('PUT', '/instance/mail-server', {
      server: { ...kept, port: 2626 },
      check: { outcome: 'ready' },
    })
    const user = await settings()
    const port = within(await form()).getByLabelText<HTMLInputElement>('Port')
    const before = port.value

    await user.clear(port)
    await user.type(port, '2626')

    const release = holdAnswer('PUT', '/instance/mail-server')

    await user.click(within(await form()).getByRole('button', { name: 'Speichern' }))
    await confirm(user)
    release()
    await waitFor(() => {
      expect(sent('PUT', '/instance/mail-server')).toHaveLength(1)
      expect(portShown()).toBe(before)
      expect(screen.getByLabelText<HTMLInputElement>('Port').readOnly).toBe(false)
    })
    expect(screen.queryByText(/^Gespeichert\. Die Verbindung/)).toBeNull()
  })

  it.each([
    ['refused by it', 200],
    ['that never came about', 503],
  ])('says nothing of a check %s where the server no longer stands there', async (_, status) => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })
    server.answer(
      'POST',
      '/instance/mail-server/check',
      status === 200 ? { outcome: 'refused', reason: 'Er lehnt ab.' } : { message: 'Er lehnt ab.' },
      status,
    )
    const user = await settings()
    const release = holdAnswer('POST', '/instance/mail-server/check')

    await user.click(within(await form()).getByRole('button', { name: 'Verbindung prüfen' }))
    await readsAgain({ ...kept, port: 2525 })
    await isStill()
    await act(async () => {
      release()
      await new Promise((resolve) => {
        setTimeout(resolve, 20)
      })
    })
    expect(portShown()).toBe('2525')
    expect(screen.queryByText('Er lehnt ab.')).toBeNull()
  })

  it('takes a save that changed nothing back as well, once somebody else changes the server', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })
    server.answer('PUT', '/instance/mail-server', { server: kept, check: { outcome: 'ready' } })
    const user = await settings()
    await user.click(within(await form()).getByRole('button', { name: 'Speichern' }))
    await confirm(user)

    expect(await screen.findByText(/^Gespeichert\. Die Verbindung/)).toBeTruthy()
    const again = await form()

    await waitFor(() => {
      expect(within(again).getByRole('button', { name: 'Speichern' })).toHaveProperty(
        'disabled',
        false,
      )
    })
    await readsAgain({ ...kept, port: 2525 })
    expect(await screen.findByDisplayValue('2525')).toBeTruthy()
    expect(screen.queryByText(/^Gespeichert\. Die Verbindung/)).toBeNull()
  })

  it('asks before it removes the mail server, and says what does not go out after', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })
    server.answer('DELETE', '/instance/mail-server', { removed: true })

    const user = await settings()
    const card = await form()

    await user.click(within(card).getByRole('button', { name: 'Mailserver entfernen' }))

    const question = await screen.findByRole('alertdialog', { name: 'Mailserver entfernen?' })

    expect(question.textContent).toContain('auch kein Link zu einem neuen Passwort')
    expect(sent('DELETE', '/instance/mail-server')).toEqual([])

    server.answer('GET', '/instance/mail-server', { sends: true, server: null })
    await user.click(within(question).getByRole('button', { name: 'Entfernen' }))
    await confirm(user)

    expect(await screen.findByText('Der Mailserver ist entfernt, samt Anmeldung.')).toBeTruthy()
    expect(sent('DELETE', '/instance/mail-server')).toHaveLength(1)
    expect(await screen.findByRole('note')).toBeTruthy()
  })

  it('takes the question back where somebody else sets another one meanwhile (opengewerk#1460)', async () => {
    server.answer('GET', '/instance/mail-server', { sends: true, server: kept })

    const user = await settings()

    await user.click(within(await form()).getByRole('button', { name: 'Mailserver entfernen' }))
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
    await readsAgain({ ...kept, host: 'smtp.neu.example' })
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull()
    })
    expect(sent('DELETE', '/instance/mail-server')).toHaveLength(0)
  })

  it('says that a kept password no longer opens, at the field it belongs in', async () => {
    server.answer('GET', '/instance/mail-server', {
      sends: true,
      server: { ...kept, password: 'unreadable' },
    })
    await settings()

    expect(
      within(await form()).getByText(
        'Das gespeicherte Passwort lässt sich nicht mehr lesen. Es muss neu eingegeben werden.',
      ),
    ).toBeTruthy()
  })

  it('offers no form on an instance that sends no mail, and says why', async () => {
    server.answer('GET', '/instance/mail-server', { sends: false, server: null })
    await settings()

    expect(await screen.findByText(/Diese Instanz verschickt keine E-Mails/)).toBeTruthy()
    expect(screen.queryByLabelText('Absenderadresse')).toBeNull()
    // The other settings of the instance stand as before.
    expect(screen.getByLabelText('Freigegebene Mailserver')).toBeTruthy()
  })
})
