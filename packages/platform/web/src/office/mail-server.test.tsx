import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { holdAnswer } from '../hold-answer.js'
import { InRouter } from '../in-router.js'
import { InProbe } from '../probe-application.js'
import type { MailServer } from '../session/mail.js'
import {
  MailServerSection,
  type MailServerWords,
  MailStatusSection,
  type MailStatusWords,
  SignaturePreviews,
} from './mail-server.js'

/**
 * The mail server of a tenant as the foundation draws it
 * (opengewerk-haustechnik#126): the form for whoever may see it, and one
 * sentence for everybody else. What goes out through it, where the name of
 * the sender comes from and what a signature may hold are the application's
 * and come in as words; the form sends what was typed, the password only
 * where one was typed, and asks before it removes anything.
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

function sent(method: string, path: string): unknown[] {
  return calls.filter((call) => call.method === method && call.path === path).map((c) => c.body)
}

function inQueries(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return (
    <QueryClientProvider client={client}>
      <InProbe>
        <InRouter>{node}</InRouter>
      </InProbe>
    </QueryClientProvider>
  )
}

/** A signature of the probe: one placeholder, and the template shown as it is handed over. */
const words: MailServerWords = {
  what: 'Über diesen Mailserver gehen die Briefe des Probewerks hinaus.',
  senderName: 'Davor steht der Name am Regal.',
  signature: {
    placeholder: 'Gruß\n{regal}',
    hint: 'Steht unter jedem Brief. {regal} ist das Regal.',
    problem: (template) =>
      template.includes('{kiste}') ? 'Unbekannt: {kiste}. Möglich ist {regal}.' : undefined,
    Previews: ({ template }) => (
      <SignaturePreviews cases={[{ title: 'Vom Regal aus', text: template ?? 'Regal 4' }]} />
    ),
  },
}

const statusWords: MailStatusWords = {
  set: (from) => `Das Probewerk schreibt von ${from}.`,
  missing: 'Das Probewerk schreibt niemandem.',
}

const kept: MailServer = {
  host: 'smtp.example.de',
  port: 587,
  security: 'starttls',
  username: 'werk@example.de',
  fromAddress: 'werk@example.de',
  signature: null,
  password: 'set',
  passwordSetAt: '2026-10-02T09:00:00.000Z',
}

async function theForm(): Promise<HTMLFormElement> {
  return (await screen.findByLabelText('Absenderadresse')).closest('form') as HTMLFormElement
}

/** What the field of the port shows: nothing for the usual one. */
const portShown = () => screen.getByLabelText<HTMLInputElement>('Port').value

/** Somebody else has set this server, and the page reads it as it comes back to the front. */
async function readsAgain(set: MailServer) {
  serverSays('GET', '/settings/mail/server', { server: set })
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
  calls = []
  answers = new Map()
  serverSays('GET', '/settings/mail/server', { server: null })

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

describe('whether a tenant sends mail, for whoever may not see the mail server', () => {
  it('names the address in the sentence of the application', async () => {
    serverSays('GET', '/settings/mail', { configured: true, from: 'werk@example.de' })
    render(inQueries(<MailStatusSection words={statusWords} />))

    expect(await screen.findByText('Das Probewerk schreibt von werk@example.de.')).toBeTruthy()
    // The server itself is not asked for: this card is for whoever may not read it.
    expect(sent('GET', '/settings/mail/server')).toHaveLength(0)
  })

  it('says in the sentence of the application that there is none', async () => {
    serverSays('GET', '/settings/mail', { configured: false, from: null })
    render(inQueries(<MailStatusSection words={statusWords} />))

    expect(await screen.findByText('Das Probewerk schreibt niemandem.')).toBeTruthy()
  })
})

describe('the mail server of a tenant, for whoever may see it', () => {
  it('says what goes out through it and whose name stands in front, in the words of the application', async () => {
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const form = await theForm()
    const card = form.closest('section') as HTMLElement

    expect(
      within(card).getByText(
        'Über diesen Mailserver gehen die Briefe des Probewerks hinaus. Die Angaben stehen beim E-Mail-Anbieter, meist unter „SMTP“ oder „Postausgangsserver“.',
      ),
    ).toBeTruthy()
    expect(
      within(form).getByText(
        'Von dieser Adresse gehen die E-Mails hinaus. Davor steht der Name am Regal.',
      ),
    ).toBeTruthy()
    expect(within(form).getByText('Steht unter jedem Brief. {regal} ist das Regal.')).toBeTruthy()
    // Nothing kept, nothing to remove.
    expect(within(form).queryByRole('button', { name: 'Mailserver entfernen' })).toBeNull()
  })

  it('sends what was typed, the port only where one was, and the password with it', async () => {
    serverSays('PUT', '/settings/mail/server', { server: kept, check: { outcome: 'ready' } })
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()
    const form = await theForm()

    await user.type(within(form).getByLabelText('Server'), 'smtp.example.de')
    await user.type(within(form).getByLabelText('Benutzername'), 'werk@example.de')
    await user.type(within(form).getByLabelText('Passwort'), 'geheim-und-lang')
    await user.type(within(form).getByLabelText('Absenderadresse'), 'werk@example.de')
    serverSays('GET', '/settings/mail/server', { server: kept })
    await user.click(within(form).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(sent('PUT', '/settings/mail/server')).toEqual([
        {
          host: 'smtp.example.de',
          port: null,
          security: 'starttls',
          username: 'werk@example.de',
          password: 'geheim-und-lang',
          fromAddress: 'werk@example.de',
          signature: null,
        },
      ])
    })
    expect(
      await screen.findByText(
        'Gespeichert. Die Verbindung zum Mailserver funktioniert, die Anmeldung wurde angenommen.',
      ),
    ).toBeTruthy()
    // Drawn anew, it has the focus where it was (opengewerk#1422).
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Speichern' }))
    })
  })

  it('keeps the password there is where the field stays empty', async () => {
    serverSays('GET', '/settings/mail/server', { server: kept })
    serverSays('PUT', '/settings/mail/server', { server: kept, check: { outcome: 'ready' } })
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()
    const form = await theForm()

    expect((within(form).getByLabelText('Passwort') as HTMLInputElement).value).toBe('')
    expect(within(form).getByText(/Leer lassen, um es zu behalten\./)).toBeTruthy()

    await user.click(within(form).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(sent('PUT', '/settings/mail/server')).toHaveLength(1)
    })
    expect(sent('PUT', '/settings/mail/server')[0]).not.toHaveProperty('password')
  })

  it('shows the signature as the application reads it, and saves nothing while it names something unknown', async () => {
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()
    const form = await theForm()
    const signature = within(form).getByLabelText('Signatur')

    // Empty, the application is handed no template and prints what it prints by itself.
    expect(within(form).getByText('Vom Regal aus')).toBeTruthy()
    expect(within(form).getByText(/Regal 4/)).toBeTruthy()

    await user.type(signature, 'Gruß aus dem Lager')
    expect(within(form).getByText(/Gruß aus dem Lager/, { selector: 'pre' })).toBeTruthy()

    await user.type(signature, ' {{kiste}')
    expect(within(form).getByText('Unbekannt: {kiste}. Möglich ist {regal}.')).toBeTruthy()
    expect(
      (within(form).getByRole('button', { name: 'Speichern' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('follows another server as a whole beside a signature typed here (opengewerk#1460)', async () => {
    serverSays('GET', '/settings/mail/server', { server: kept })
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()

    await theForm()
    await user.type(within(document.body).getByLabelText('Signatur'), 'Bis bald')
    serverSays('GET', '/settings/mail/server', { server: { ...kept, port: 2525 } })
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    expect(await screen.findByDisplayValue('2525')).toBeTruthy()
    expect(within(document.body).getByLabelText<HTMLTextAreaElement>('Signatur').value).toContain(
      'Bis bald',
    )
    expect(screen.queryByText(/inzwischen geändert/)).toBeNull()
  })

  it('puts no password typed for one server beside another that somebody else sets (opengewerk#1460)', async () => {
    serverSays('GET', '/settings/mail/server', { server: kept })
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()
    const password = () => within(document.body).getByLabelText<HTMLInputElement>(/^Passwort/)

    await theForm()
    await user.type(password(), 'geheim')
    serverSays('GET', '/settings/mail/server', {
      server: { ...kept, host: 'smtp.fremd.example', port: 2525 },
    })
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    expect(await screen.findByText(/inzwischen geändert/)).toBeTruthy()
    expect(password().value).toBe('geheim')
    expect(screen.getByDisplayValue(kept.host)).toBeTruthy()
    expect(screen.queryByDisplayValue('smtp.fremd.example')).toBeNull()
    expect(screen.queryByDisplayValue('2525')).toBeNull()
  })

  it('takes the own server for no other one after an answer got lost (opengewerk#1460)', async () => {
    serverSays('GET', '/settings/mail/server', { server: kept })
    serverSays('PUT', '/settings/mail/server', null, 502)
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()
    const host = within(await theForm()).getByLabelText('Server')

    await user.clear(host)
    // As the server does not keep it: with a space, and the port that goes without saying.
    await user.type(host, ' smtp.neu.example')
    await user.type(screen.getByLabelText('Port'), '587')
    await user.type(within(document.body).getByLabelText(/^Passwort/), 'geheim')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByRole('alert')

    // Stored all the same.
    const read = calls.filter((call) => call.method === 'GET').length

    serverSays('GET', '/settings/mail/server', { server: { ...kept, host: 'smtp.neu.example' } })
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => {
      expect(calls.filter((call) => call.method === 'GET').length).toBeGreaterThan(read)
    })
    await act(() => Promise.resolve())
    expect(within(document.body).getByLabelText<HTMLInputElement>('Server').value.trim()).toBe(
      'smtp.neu.example',
    )
    expect(screen.queryByText(/inzwischen geändert/)).toBeNull()

    // Nor once something else is typed after it.
    await user.type(within(document.body).getByLabelText(/^Benutzername/), 'x')
    expect(screen.queryByText(/inzwischen geändert/)).toBeNull()
  })

  it('does not leave the word of a check beside a server somebody else has set since', async () => {
    serverSays('GET', '/settings/mail/server', { server: kept })
    serverSays('POST', '/settings/mail/server/check', {
      outcome: 'refused',
      reason: 'Der Mailserver lehnt die Anmeldung ab.',
    })
    render(inQueries(<MailServerSection mayWrite words={words} />))

    await userEvent.click(
      within(await theForm()).getByRole('button', { name: 'Verbindung prüfen' }),
    )
    expect(await screen.findByText('Der Mailserver lehnt die Anmeldung ab.')).toBeTruthy()
    serverSays('GET', '/settings/mail/server', { server: { ...kept, port: 2525 } })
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
    serverSays('GET', '/settings/mail/server', { server: kept })
    serverSays(one.method, '/settings/mail/server', one.answer, one.status)
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()
    const release = holdAnswer(one.method, '/settings/mail/server')

    if (one.press === 'Entfernen') {
      await user.click(
        within(await theForm()).getByRole('button', { name: 'Mailserver entfernen' }),
      )
      await user.click(await screen.findByRole('button', { name: 'Entfernen' }))
    } else {
      await user.click(within(await theForm()).getByRole('button', { name: 'Speichern' }))
    }

    await readsAgain({ ...kept, port: 2525 })
    await isStill()
    serverSays('GET', '/settings/mail/server', { server: one.after })
    // What stands after it is read only once the word on it is drawn.
    const read = holdAnswer('GET', '/settings/mail/server')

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
    serverSays('GET', '/settings/mail/server', { server: kept })
    serverSays('PUT', '/settings/mail/server', {
      server: { ...kept, port: 2626 },
      check: { outcome: 'ready' },
    })
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()
    const port = within(await theForm()).getByLabelText<HTMLInputElement>('Port')
    const before = port.value

    await user.clear(port)
    await user.type(port, '2626')

    const release = holdAnswer('PUT', '/settings/mail/server')

    await user.click(within(await theForm()).getByRole('button', { name: 'Speichern' }))
    release()
    await waitFor(() => {
      expect(sent('PUT', '/settings/mail/server')).toHaveLength(1)
      expect(portShown()).toBe(before)
      expect(screen.getByLabelText<HTMLInputElement>('Port').readOnly).toBe(false)
    })
    expect(screen.queryByText(/^Gespeichert\. Die Verbindung/)).toBeNull()
  })

  it.each([
    ['refused by it', 200],
    ['that never came about', 503],
  ])('says nothing of a check %s where the server no longer stands there', async (_, status) => {
    serverSays('GET', '/settings/mail/server', { server: kept })
    serverSays(
      'POST',
      '/settings/mail/server/check',
      status === 200 ? { outcome: 'refused', reason: 'Er lehnt ab.' } : { message: 'Er lehnt ab.' },
      status,
    )
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()
    const release = holdAnswer('POST', '/settings/mail/server/check')

    await user.click(within(await theForm()).getByRole('button', { name: 'Verbindung prüfen' }))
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
    serverSays('GET', '/settings/mail/server', { server: kept })
    serverSays('PUT', '/settings/mail/server', { server: kept, check: { outcome: 'ready' } })
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()
    await user.click(within(await theForm()).getByRole('button', { name: 'Speichern' }))

    expect(await screen.findByText(/^Gespeichert\. Die Verbindung/)).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Speichern' })).toHaveProperty('disabled', false)
    })
    await readsAgain({ ...kept, port: 2525 })
    expect(await screen.findByDisplayValue('2525')).toBeTruthy()
    expect(screen.queryByText(/^Gespeichert\. Die Verbindung/)).toBeNull()
  })

  it('is held as well for whoever leaves the page and comes back before the answer', async () => {
    const shown = inQueries(<MailServerSection mayWrite words={words} />)

    serverSays('GET', '/settings/mail/server', { server: kept })
    serverSays('PUT', '/settings/mail/server', { message: 'So nimmt ihn niemand.' }, 400)
    render(shown)

    const release = holdAnswer('PUT', '/settings/mail/server')

    await userEvent.click(within(await theForm()).getByRole('button', { name: 'Speichern' }))
    cleanup()
    render(shown)

    const port = async () => within(await theForm()).getByLabelText<HTMLInputElement>('Port')

    expect((await port()).readOnly).toBe(true)
    release()
    await waitFor(async () => {
      expect((await port()).readOnly).toBe(false)
    })
  })

  it('asks before it removes the mail server', async () => {
    serverSays('GET', '/settings/mail/server', { server: kept })
    serverSays('DELETE', '/settings/mail/server', {})
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()
    const form = await theForm()

    await user.click(within(form).getByRole('button', { name: 'Mailserver entfernen' }))

    const question = await screen.findByRole('alertdialog', { name: 'Mailserver entfernen?' })

    expect(sent('DELETE', '/settings/mail/server')).toHaveLength(0)
    serverSays('GET', '/settings/mail/server', { server: null })

    await user.click(within(question).getByRole('button', { name: 'Entfernen' }))

    await waitFor(() => {
      expect(sent('DELETE', '/settings/mail/server')).toHaveLength(1)
    })
    expect(await screen.findByText(/Der Mailserver ist entfernt, samt Anmeldung\./)).toBeTruthy()
  })

  it('takes the question back where somebody else sets another one meanwhile (opengewerk#1460)', async () => {
    serverSays('GET', '/settings/mail/server', { server: kept })
    render(inQueries(<MailServerSection mayWrite words={words} />))

    const user = userEvent.setup()

    await user.click(within(await theForm()).getByRole('button', { name: 'Mailserver entfernen' }))
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
    await readsAgain({ ...kept, host: 'smtp.neu.example' })
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull()
    })
    expect(sent('DELETE', '/settings/mail/server')).toHaveLength(0)
  })

  it('shows whoever may only read it the settings and nothing to press', async () => {
    serverSays('GET', '/settings/mail/server', { server: kept })
    render(inQueries(<MailServerSection mayWrite={false} words={words} />))

    const form = await theForm()

    expect((within(form).getByLabelText('Server') as HTMLInputElement).value).toBe(
      'smtp.example.de',
    )
    expect(form.querySelector('fieldset')?.disabled).toBe(true)
    expect(within(form).queryByRole('button')).toBeNull()
  })
})
