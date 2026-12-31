import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InRouter } from '../../app/in-router.js'
import { useMay } from '../../app/queries.js'
import { saveFile } from '../../app/save-file.js'
import {
  invoiceMailboxKey,
  mailboxFilesKey,
  type MailboxFile,
  type MailboxView,
} from '../../session/invoice-mailbox.js'
import { receivedInvoicesKey } from '../../session/received-invoices.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { InvoiceMailboxScreen } from './invoice-mailbox.js'
import { MailboxFiles } from './mailbox-files.js'

/** The mailbox for invoices (#339), on the screen: its settings, and what came and waits. */

vi.mock('../../app/save-file.js', () => ({ saveFile: vi.fn() }))

const kept: MailboxView = {
  host: 'imap.example.de',
  port: 993,
  security: 'tls',
  username: 'rechnung@nord.example.de',
  folder: 'INBOX',
  password: 'set',
  problem: null,
  stopped: false,
}
const waiting: MailboxFile = {
  id: 'f-1',
  fileName: 'Rechnung 4711.pdf',
  problem: null,
  sender: 'Großhandel <rechnung@gh.example>',
  subject: 'Ihre Rechnung',
  receivedOn: '2026-12-19' as never,
  receivedInvoiceId: null,
  invoiceNumber: null,
}

let role: string
let mailbox: MailboxView | null
let files: readonly MailboxFile[]
/** Whether more wait than the server lists. */
let more: boolean
/** Whether the mailbox is being read right now. */
let reading: boolean
let held: Promise<void> | null
let pass: unknown
let refused: string | null
let broken: boolean
/** With what the server answers a question for the settings instead of its content. */
let failing: number | null
let queries: QueryClient
let calls: { readonly method: string; readonly path: string; readonly body: unknown }[]

/** Something the bookkeeping may, so that it stands there once the role is loaded. */
const RightsAreThere = () => (useMay('journal.read') ? <p>Rechte geladen</p> : null)

const open = (page: ReactNode) => {
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={queries}>
      <InRouter>{page}</InRouter>
    </QueryClientProvider>,
  )
}
const sent = () =>
  calls.filter((each) => each.method !== 'GET').map((each) => [each.method, each.path, each.body])

beforeEach(() => {
  vi.mocked(saveFile).mockClear()
  role = 'owner'
  mailbox = kept
  files = [waiting]
  more = false
  reading = false
  pass = { state: 'read', invoices: 0, files: 0, refused: 0 }
  refused = null
  broken = false
  held = null
  failing = null
  calls = []
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    calls.push({
      method,
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    })

    if (failing !== null && method === 'GET' && path === '/settings/invoice-mailbox') {
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Das geht gerade nicht.' }), { status: failing }),
      )
    }

    if (broken && path === '/mailbox-files') {
      return Promise.resolve(new Response('{}', { status: 500 }))
    }

    if (path.endsWith('/file')) {
      return Promise.resolve(
        new Response('%PDF-1.7', { headers: { 'content-type': 'application/pdf' } }),
      )
    }

    if (method === 'PUT' && refused !== null) {
      return Promise.resolve(new Response(JSON.stringify({ message: refused }), { status: 422 }))
    }

    if (method === 'DELETE' && path.startsWith('/mailbox-files/')) {
      files = files.filter((each) => path !== `/mailbox-files/${each.id}`)
    }

    if (path === '/mailbox-files/notices/put-away') {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] }

      files = files.filter((each) => !ids.includes(each.id))
    }

    if (method === 'PUT' || method === 'DELETE' || path.endsWith('/put-away')) {
      return Promise.resolve(new Response(null, { status: 204 }))
    }

    const answers: Readonly<Record<string, unknown>> = {
      '/api/auth/get-session': {
        user: { id: 'u-1', email: 'moritz@nord.example.de', name: 'Moritz Meister' },
        session: { activeTenantId: 't-1' },
      },
      '/auth/tenants': [aTenantChoice([role])],
      '/settings/invoice-mailbox': { mailbox, lookedAt: '2026-12-20T05:00:00Z' },
      '/settings/invoice-mailbox/pass': pass,
      '/mailbox-files': {
        mailbox:
          mailbox === null ? null : { problem: mailbox.problem, stopped: mailbox.stopped, reading },
        files,
        more,
      },
    }

    const answer = new Response(JSON.stringify(answers[path] ?? {}), { status: 200 })

    return held !== null && path === '/mailbox-files'
      ? held.then(() => answer)
      : Promise.resolve(answer)
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the settings of the mailbox', () => {
  it('are sent as typed, with the port of the encryption, and without a password nobody typed', async () => {
    open(<InvoiceMailboxScreen />)
    await userEvent.selectOptions(await screen.findByLabelText('Verschlüsselung'), 'starttls')

    for (const [label, typed] of [
      ['Server', 'mail.nord.example.de'],
      ['Benutzername', 'eingang@nord.example.de'],
      ['Ordner', 'Rechnungen'],
    ] as const) {
      await userEvent.clear(screen.getByLabelText(label))
      await userEvent.type(screen.getByLabelText(label), typed)
    }

    await userEvent.click(screen.getByRole('button', { name: 'Prüfen und speichern' }))
    await waitFor(() => {
      expect(sent()).toEqual([
        [
          'PUT',
          '/settings/invoice-mailbox',
          {
            host: 'mail.nord.example.de',
            port: 143,
            security: 'starttls',
            username: 'eingang@nord.example.de',
            folder: 'Rechnungen',
            password: null,
          },
        ],
      ])
    })
  })

  it('say why the mail server refused them, and keep what was typed', async () => {
    mailbox = null
    refused = 'Nicht gespeichert. Der Mailserver lehnt die Anmeldung ab.'
    open(<InvoiceMailboxScreen />)
    await userEvent.type(await screen.findByLabelText('Server'), 'imap.example.de')
    await userEvent.type(screen.getByLabelText('Benutzername'), 'rechnung@nord.example.de')
    await userEvent.type(screen.getByLabelText('Passwort'), 'falsch')
    await userEvent.click(screen.getByRole('button', { name: 'Prüfen und speichern' }))
    expect(await screen.findByText(refused)).toBeTruthy()
    expect(sent()).toMatchObject([['PUT', expect.any(String), { password: 'falsch' }]])

    for (const [label, typed] of [
      ['Server', 'imap.example.de'],
      ['Benutzername', 'rechnung@nord.example.de'],
      ['Passwort', 'falsch'],
    ] as const) {
      expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe(typed)
    }

    await userEvent.type(screen.getByLabelText('Passwort'), 'es')
    expect(screen.queryByText(refused)).toBeNull()
  })

  it('keep what somebody types when only the last pass changed, and no password once saved', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <InRouter>
          <InvoiceMailboxScreen />
        </InRouter>
      </QueryClientProvider>,
    )
    await userEvent.type(await screen.findByLabelText('Passwort'), 'neu')
    mailbox = { ...kept, problem: 'Der Mailserver antwortet gerade nicht.' }
    await client.invalidateQueries()
    expect(await screen.findByText(/alle fünf Minuten wieder/)).toBeTruthy()
    expect((screen.getByLabelText('Passwort') as HTMLInputElement).value).toBe('neu')
    await userEvent.click(screen.getByRole('button', { name: 'Prüfen und speichern' }))
    await waitFor(() => {
      expect((screen.getByLabelText('Passwort') as HTMLInputElement).value).toBe('')
    })
  })

  it('say that it stopped and what helps, and are taken away only after a question', async () => {
    mailbox = { ...kept, problem: 'Die Anmeldung stimmt nicht.', stopped: true }
    open(<InvoiceMailboxScreen />)
    expect(await screen.findByText(/Von selbst versucht es OpenGewerk nicht wieder/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Entfernen' }))
    expect(sent()).toEqual([])
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Entfernen' }),
    )
    await waitFor(() => {
      expect(sent()).toEqual([['DELETE', '/settings/invoice-mailbox', null]])
    })
  })

  it('are not asked for where somebody may not read them', async () => {
    role = 'bookkeeping'
    open(
      <>
        <InvoiceMailboxScreen />
        <RightsAreThere />
      </>,
    )
    // Before the role is there nobody may, and the screen says the same.
    expect(await screen.findByText('Rechte geladen')).toBeTruthy()
    expect(screen.getByText('Das Rechnungspostfach richtet der Inhaber ein.')).toBeTruthy()
    expect(calls.map((each) => each.path)).not.toContain('/settings/invoice-mailbox')
  })
})

describe('the settings read anew and not answered', () => {
  const again = 'Noch einmal laden'
  const server = () => screen.getByLabelText<HTMLInputElement>(/^Server/)
  /** Whether nothing can be changed or sent, by the browser and not by a look of the fields. */
  const held = () => server().closest('fieldset')?.disabled

  it('leave what is typed, and take no change until they are read anew', async () => {
    open(<InvoiceMailboxScreen />)
    await screen.findByLabelText(/^Server/)
    await userEvent.type(server(), '.neu')
    expect(held()).toBe(false)
    failing = 500
    await act(() => queries.invalidateQueries({ queryKey: invoiceMailboxKey }))
    expect(await screen.findByText(/Ändern lässt es sich erst wieder/)).toBeTruthy()
    expect(held()).toBe(true)
    failing = null
    await userEvent.click(screen.getByRole('button', { name: again }))
    await waitFor(() => {
      expect(held()).toBe(false)
    })
    expect(server().value).toBe('imap.example.de.neu')
  })

  it('stay locked once saved until they show what was saved', async () => {
    open(<InvoiceMailboxScreen />)
    await screen.findByLabelText(/^Server/)
    await userEvent.type(server(), '.neu')
    failing = 500
    await userEvent.click(screen.getByRole('button', { name: 'Prüfen und speichern' }))
    await userEvent.click(await screen.findByRole('button', { name: again }))
    expect(server().readOnly).toBe(true)
    failing = null
    mailbox = { ...kept, host: 'imap.example.de.neu' }
    await userEvent.click(await screen.findByRole('button', { name: again }))
    await waitFor(() => {
      expect(server().readOnly).toBe(false)
    })
    expect(server().value).toBe('imap.example.de.neu')
  })

  it('leave no question open in front of it once taken away', async () => {
    open(<InvoiceMailboxScreen />)
    await userEvent.click(await screen.findByRole('button', { name: 'Entfernen' }))
    failing = 500
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Entfernen' }),
    )
    expect(await screen.findByRole('button', { name: again })).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('are gone where the server says no to them now', async () => {
    open(<InvoiceMailboxScreen />)
    await screen.findByLabelText(/^Server/)
    failing = 403
    await act(() => queries.invalidateQueries({ queryKey: invoiceMailboxKey }))
    expect(await screen.findByText('Das geht gerade nicht.')).toBeTruthy()
    expect(screen.queryByLabelText(/^Server/)).toBeNull()
  })
})

describe('what came by mail', () => {
  it('is opened, entered or put away, the last only after a question', async () => {
    open(<MailboxFiles />)
    expect(
      (
        await screen.findByRole('link', {
          name: 'Rechnung 4711.pdf als Eingangsrechnung erfassen',
        })
      ).getAttribute('href'),
    ).toBe('/eingangsrechnungen/neu?postfach=f-1')
    await userEvent.click(screen.getByRole('button', { name: 'Rechnung 4711.pdf öffnen' }))
    await waitFor(() => {
      expect(saveFile).toHaveBeenCalledWith(expect.anything(), 'Rechnung 4711.pdf')
    })
    expect(calls.map((each) => `${each.method} ${each.path}`)).toContain(
      'GET /mailbox-files/f-1/file',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Rechnung 4711.pdf weglegen' }))
    expect(sent()).toEqual([])
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Weglegen' }),
    )
    await waitFor(() => {
      expect(sent()).toEqual([['DELETE', '/mailbox-files/f-1', null]])
    })
    // Gone from the list as well, without anybody asking for it anew.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Rechnung 4711.pdf öffnen' })).toBeNull()
    })
  })

  it('says that more wait than it lists', async () => {
    files = [waiting, { ...waiting, id: 'f-2' }]
    open(<MailboxFiles />)
    expect(await screen.findAllByRole('button', { name: /weglegen/ })).toHaveLength(2)
    expect(screen.queryByText(/kommen noch mehr/)).toBeNull()
    more = true
    await queries.invalidateQueries()
    expect(
      await screen.findByText(
        /Die Liste zeigt 2 Einträge, zuerst die wartenden Dateien. Dahinter kommen noch mehr/,
      ),
    ).toBeTruthy()
  })

  it('says why a file was not kept, and offers nothing to open of it', async () => {
    files = [{ ...waiting, problem: 'Der Virenscanner hat Schadsoftware gefunden.' }]
    open(<MailboxFiles />)
    expect(await screen.findByText(/Schadsoftware/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /öffnen/ })).toBeNull()
    expect(screen.queryByRole('link', { name: /erfassen/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Rechnung 4711.pdf weglegen' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('steht der Grund dabei')
  })

  it('is fetched at once where somebody asks, and says what came of it', async () => {
    pass = { state: 'read', invoices: 1, files: 2, refused: 0 }
    open(<MailboxFiles />)
    await userEvent.click(await screen.findByRole('button', { name: 'Jetzt abholen' }))
    expect(await screen.findByText('Übernommen: eine E-Rechnung und 2 Dateien.')).toBeTruthy()
    expect(sent().map(([method, path]) => [method, path])).toEqual([
      ['POST', '/settings/invoice-mailbox/pass'],
    ])
  })

  it('does not call taken in what was left out', async () => {
    pass = { state: 'read', invoices: 0, files: 0, refused: 1 }
    open(<MailboxFiles />)

    const now = await screen.findByRole('button', { name: 'Jetzt abholen' })

    await userEvent.click(now)
    expect(
      await screen.findByText('Übernommen wurde nichts. Der Grund steht in der Liste.'),
    ).toBeTruthy()
    pass = { state: 'read', invoices: 1, files: 0, refused: 2 }
    await userEvent.click(now)
    expect(
      await screen.findByText(
        'Übernommen: eine E-Rechnung. Nicht alles ließ sich übernehmen, der Grund steht in der Liste.',
      ),
    ).toBeTruthy()
  })

  it('says that the mailbox is still being read, and shows by itself what came', async () => {
    files = []
    pass = { state: 'running' }
    open(<MailboxFiles />)

    const now = await screen.findByRole('button', { name: 'Jetzt abholen' })
    // Locked under the focus, it keeps it and says so instead.
    const locked = () => now.matches(':disabled, [aria-disabled="true"]')

    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      reading = true
      await userEvent.click(now)
      expect(await screen.findByText(/wird gerade gelesen/)).toBeTruthy()
      expect(locked()).toBe(true)
      files = [waiting]

      // The e-invoices come one by one as well, and not all at the end.
      const invoices = vi.spyOn(queries, 'invalidateQueries')

      await act(() => vi.advanceTimersByTimeAsync(5_000))
      expect(await screen.findByRole('button', { name: /4711.pdf weglegen/ })).toBeTruthy()
      expect(invoices).toHaveBeenCalledWith({ queryKey: receivedInvoicesKey })

      // Read to the end: the list says what it always says, and those of the
      // e-invoices are asked for a last time.
      invoices.mockClear()
      reading = false
      await act(() => vi.advanceTimersByTimeAsync(5_000))
      await waitFor(() => {
        expect(screen.queryByText(/wird gerade gelesen/)).toBeNull()
      })
      expect(locked()).toBe(false)
      expect(invoices).toHaveBeenCalledWith({ queryKey: receivedInvoicesKey })

      const asked = calls.length

      await act(() => vi.advanceTimersByTimeAsync(20_000))
      expect(calls).toHaveLength(asked)
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks for the e-invoices only once it knows whether the mailbox is still being read', async () => {
    let goOn = () => {}

    pass = { state: 'running' }
    open(<MailboxFiles />)

    const now = await screen.findByRole('button', { name: 'Jetzt abholen' })
    const looked = () => calls.filter((each) => each.path === '/mailbox-files').length
    const before = looked()
    const invoices = vi.spyOn(queries, 'invalidateQueries')

    held = new Promise((resolve) => {
      goOn = resolve
    })
    await userEvent.click(now)
    await waitFor(() => {
      expect(looked()).toBe(before + 1)
    })
    // The pass may end while this answer is on its way.
    expect(invoices).not.toHaveBeenCalledWith({ queryKey: receivedInvoicesKey })
    goOn()
    await waitFor(() => {
      expect(invoices).toHaveBeenCalledWith({ queryKey: receivedInvoicesKey })
    })
  })

  it('does not ask again and again for whoever only looks, and says so', async () => {
    role = 'tax_adviser'
    files = [waiting]
    reading = true
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      open(
        <>
          <MailboxFiles />
          <RightsAreThere />
        </>,
      )
      expect(await screen.findByText('Rechte geladen')).toBeTruthy()
      expect(await screen.findByText(/steht nach dem Neuladen hier/)).toBeTruthy()

      const looked = () => calls.filter((each) => each.path === '/mailbox-files').length
      const before = looked()

      expect(before).toBeGreaterThan(0)
      await act(() => vi.advanceTimersByTimeAsync(20_000))
      expect(looked()).toBe(before)
    } finally {
      vi.useRealTimers()
    }
  })

  it('puts all it only tells away at once, after a question, and no file that waits', async () => {
    const told = (id: string) => ({ ...waiting, id, fileName: `${id}.pdf`, problem: 'Leer.' })

    files = [waiting, told('n-1')]
    open(<MailboxFiles />)
    expect(await screen.findByRole('button', { name: 'n-1.pdf weglegen' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Hinweise weglegen' })).toBeNull()
    files = [waiting, told('n-1'), told('n-2')]
    await act(() => queries.invalidateQueries({ queryKey: mailboxFilesKey }))
    await userEvent.click(await screen.findByRole('button', { name: 'Hinweise weglegen' }))

    // One more comes behind the question: it was not seen, and is not meant.
    files = [...files, told('n-3')]
    await act(() => queries.invalidateQueries({ queryKey: mailboxFilesKey }))

    const question = await screen.findByRole('alertdialog')

    expect(question.textContent).toContain('2 Hinweise verschwinden')
    expect(sent()).toEqual([])
    await userEvent.click(within(question).getByRole('button', { name: 'Weglegen' }))
    await waitFor(() => {
      expect(sent()).toEqual([['POST', '/mailbox-files/notices/put-away', { ids: ['n-1', 'n-2'] }]])
    })
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'n-1.pdf weglegen' })).toBeNull()
    })
    expect(screen.getByRole('button', { name: 'n-3.pdf weglegen' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Rechnung 4711.pdf weglegen' })).toBeTruthy()
  })

  it('says that the list did not load, and loads it again', async () => {
    broken = true
    open(<MailboxFiles />)
    expect(await screen.findByText(/ließ sich nicht laden/)).toBeTruthy()
    broken = false
    await userEvent.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    expect(await screen.findByRole('button', { name: 'Rechnung 4711.pdf weglegen' })).toBeTruthy()
  })

  it('keeps the list where it did not load again, and says so', async () => {
    open(<MailboxFiles />)
    expect(await screen.findByRole('button', { name: 'Rechnung 4711.pdf weglegen' })).toBeTruthy()
    broken = true
    await act(() => queries.invalidateQueries({ queryKey: mailboxFilesKey }))
    expect(await screen.findByRole('button', { name: 'Noch einmal laden' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Rechnung 4711.pdf weglegen' })).toBeTruthy()
  })

  it('says that nothing comes any more, and shows nothing at all without a mailbox', async () => {
    mailbox = { ...kept, problem: 'Der Mailserver antwortet nicht.' }
    open(<MailboxFiles />)
    expect(await screen.findByText(/Aus dem Rechnungspostfach kommt gerade nichts/)).toBeTruthy()
    cleanup()
    mailbox = null
    files = []
    calls = []
    open(<MailboxFiles />)
    await waitFor(() => {
      expect(queries.getQueryState(mailboxFilesKey)?.status).toBe('success')
    })
    // The answer is told to the screen a moment after it is kept.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(screen.queryByText('Aus dem Postfach')).toBeNull()
  })
})
