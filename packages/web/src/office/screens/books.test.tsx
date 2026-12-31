import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InApplication } from '../../app/in-application.js'
import type { AccessEntry, BookDocument, Inquiry } from '../../session/books.js'
import { aTenantChoice } from '../../session/test-tenants.js'
import { AccessLogScreen } from './books.js'
import { DocumentList } from './document-list.js'
import { DocumentScreen } from './documents.js'
import { InquiriesScreen, InquiryPanel } from './inquiries.js'

/** The documents of the tax adviser, the questions about them and the log (#326), on the screen. */

vi.mock('@opengewerk/platform-web/sync', async (original) => ({
  ...(await original<typeof import('@opengewerk/platform-web/sync')>()),
  useRecord: () => undefined,
  useRecords: () => [],
}))

const invoice: BookDocument = {
  id: 'd-1',
  kind: 'final_invoice',
  number: 'RE-2026-0042',
  documentDate: '2026-11-03' as never,
  recipient: 'Familie Berg',
  grossCents: 119_000,
  restricted: false,
  inquiries: 2,
}

const question = (change: Partial<Inquiry> = {}): Inquiry => ({
  id: 'q-1',
  subject: 'document',
  subjectId: 'd-1',
  about: 'RE-2026-0042',
  body: 'Wofür war das?',
  state: 'open',
  askedBy: 'Karla Kanzlei',
  askedAt: '2026-11-05T09:00:00.000Z',
  mine: false,
  closable: false,
  answers: [],
  ...change,
})

let answers: Map<string, unknown>
/** With what the server answers instead of the content, for the inquiries unless said otherwise. */
let failing: number | null
let failingUnder: string
let queries: QueryClient
let asked: string[]
let sent: { readonly method: string; readonly path: string; readonly body: unknown }[]

function signedInAs(role: string) {
  answers.set('/api/auth/get-session', {
    user: { id: 'u-1', email: 'karla@kanzlei.example', name: 'Karla Kanzlei' },
    session: { activeTenantId: 't-1' },
  })
  answers.set('/auth/tenants', [aTenantChoice([role])])
}

function open(at: string) {
  const root = createRootRoute({ component: Outlet })
  const route = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component })
  const router = createRouter({
    routeTree: root.addChildren([
      route('/belege', DocumentList),
      route('/belege/$documentId', DocumentScreen),
      route('/rueckfragen', InquiriesScreen),
      route('/einstellungen/zugriffe', AccessLogScreen),
      route('/rechnung', () => <InquiryPanel subject="document" id="d-1" quiet />),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  })

  render(
    <QueryClientProvider client={queries}>
      <InApplication>
        <RouterProvider router={router as never} />
      </InApplication>
    </QueryClientProvider>,
  )

  return router
}

beforeEach(() => {
  asked = []
  sent = []
  failing = null
  failingUnder = '/inquiries'
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  answers = new Map<string, unknown>([
    ['/books/documents?page=0', { documents: [invoice], more: false }],
    ['/books/documents/d-1', invoice],
    ['/inquiries?about=d-1', [question({ mine: true, closable: true })]],
    ['/inquiries?show=open', [question()]],
  ])
  signedInAs('tax_adviser')
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'

    if (method !== 'GET') {
      sent.push({ method, path, body: JSON.parse(String(init?.body)) as unknown })

      return Promise.resolve(new Response(null, { status: 204 }))
    }

    asked.push(path)

    if (failing !== null && path.startsWith(failingUnder)) {
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Das geht gerade nicht.' }), { status: failing }),
      )
    }

    return Promise.resolve(
      new Response(JSON.stringify(answers.get(path) ?? {}), {
        status: answers.has(path) ? 200 : 404,
      }),
    )
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the documents of the tax adviser', () => {
  it('are the issued invoices of the server, each with the questions still open', async () => {
    open('/belege')

    const row = (await screen.findByRole('row', { name: /RE-2026-0042/ })).textContent

    expect(row).toContain('Familie Berg')
    expect(row).toContain('2 offen')
  })

  it('lead back from a page behind the last one', async () => {
    answers.set('/books/documents?page=0', { documents: [invoice], more: true })
    answers.set('/books/documents?page=1', { documents: [], more: false })
    open('/belege')
    await userEvent.click(await screen.findByRole('button', { name: 'Älter' }))
    expect(await screen.findByText('Ältere gibt es nicht mehr.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Neuer' }))
    expect(await screen.findByRole('row', { name: /RE-2026-0042/ })).toBeTruthy()
  })

  it('open with their questions, where another is asked', async () => {
    open('/belege/d-1')
    expect(await screen.findByRole('heading', { level: 1, name: /RE-2026-0042/ })).toBeTruthy()
    expect(await screen.findByText('Wofür war das?')).toBeTruthy()

    // Nothing is sent without a text.
    await userEvent.click(screen.getByRole('button', { name: 'Rückfrage stellen' }))
    expect(screen.getByText('Es fehlt der Text.')).toBeTruthy()
    await userEvent.type(screen.getByLabelText('Neue Rückfrage'), 'Und die Anfahrt?')
    await userEvent.click(screen.getByRole('button', { name: 'Rückfrage stellen' }))
    await waitFor(() => {
      expect(sent).toEqual([
        {
          method: 'POST',
          path: '/inquiries',
          body: { subject: 'document', id: 'd-1', body: 'Und die Anfahrt?' },
        },
      ])
    })
  })

  it('keep a question half written to its own document', async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const about = (id: string) => (
      <QueryClientProvider client={queries}>
        <InApplication>
          <InquiryPanel subject="document" id={id} />
        </InApplication>
      </QueryClientProvider>
    )

    answers.set('/inquiries?about=d-2', [])

    const { rerender } = render(about('d-1'))

    await userEvent.type(await screen.findByLabelText('Neue Rückfrage'), 'Und die Anfahrt?')
    rerender(about('d-2'))
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLTextAreaElement>('Neue Rückfrage').value).toBe('')
    })
  })

  it('are not shown any more once the customer is restricted', async () => {
    answers.set('/books/documents/d-1', { ...invoice, recipient: '', restricted: true })
    open('/belege/d-1')
    expect(await screen.findByText(/nach einer Löschanfrage gesperrt/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'PDF' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'E-Rechnung' })).toBeNull()
    expect(screen.queryByLabelText('Neue Rückfrage')).toBeNull()
  })

  it('take no word to a question while it is being closed, and close none while one is sent', async () => {
    const waiting: (() => void)[] = []
    const answered = globalThis.fetch

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method !== undefined) {
        await new Promise<void>((done) => {
          waiting.push(done)
        })
      }

      return answered(path, init)
    })
    open('/belege/d-1')

    const close = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Als erledigt abschließen',
    })
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Nachtrag senden' })

    await userEvent.type(screen.getByLabelText('Nachtrag'), 'Und die Anfahrt?')
    await userEvent.click(send)
    expect(close.disabled).toBe(true)
    waiting.shift()?.()
    await waitFor(() => {
      expect(close.disabled).toBe(false)
    })
    await userEvent.click(close)
    expect(send.disabled).toBe(true)
    waiting.shift()?.()
    await waitFor(() => {
      expect(sent.map(({ path }) => path)).toEqual([
        '/inquiries/q-1/answers',
        '/inquiries/q-1/closed',
      ])
    })
  })

  it('hold an addition and another question somebody began, each by itself', async () => {
    open('/belege/d-1')
    await userEvent.type(await screen.findByLabelText('Nachtrag'), 'Und die Anfahrt?')
    await userEvent.type(screen.getByLabelText('Neue Rückfrage'), 'Wer zahlt?')
    expect(screen.getByLabelText<HTMLTextAreaElement>('Nachtrag').value).toBe('Und die Anfahrt?')
    expect(screen.getByLabelText<HTMLTextAreaElement>('Neue Rückfrage').value).toBe('Wer zahlt?')
  })

  it('let whoever asked close a question', async () => {
    open('/belege/d-1')
    await userEvent.click(await screen.findByRole('button', { name: 'Als erledigt abschließen' }))
    await waitFor(() => {
      expect(sent.map(({ method, path }) => [method, path])).toEqual([
        ['PUT', '/inquiries/q-1/closed'],
      ])
    })
  })
})

describe('the questions in the office', () => {
  it('lead to the document and are answered there or here, and closed by nobody else', async () => {
    signedInAs('office')
    open('/rueckfragen')

    const one = within(
      await screen.findByRole('article', { name: 'Rückfrage von Karla Kanzlei zu RE-2026-0042' }),
    )

    expect(one.getByRole('link').getAttribute('href')).toBe('/belege/d-1')
    expect(one.queryByRole('button', { name: 'Als erledigt abschließen' })).toBeNull()
    await userEvent.type(one.getByLabelText('Antwort'), 'Ein Zählerschrank.')
    await userEvent.click(one.getByRole('button', { name: 'Antworten' }))
    await waitFor(() => {
      expect(sent).toEqual([
        { method: 'POST', path: '/inquiries/q-1/answers', body: { body: 'Ein Zählerschrank.' } },
      ])
    })
  })
})

describe('an answer somebody began', () => {
  const closed = question({ id: 'q-2', state: 'closed', askedBy: 'Kurt Kanzlei' })
  const theAnswer = async () =>
    within(
      await screen.findByRole('article', { name: /^Rückfrage von Karla Kanzlei/ }),
    ).getByLabelText<HTMLTextAreaElement>('Antwort')
  const turnTo = async (name: string) => {
    await userEvent.click(screen.getByRole('button', { name }))
  }

  /** Holds whatever is sent until it is let through. */
  const held = () => {
    const waiting: (() => void)[] = []
    const answered = globalThis.fetch

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method !== undefined) {
        await new Promise<void>((done) => {
          waiting.push(done)
        })
      }

      return answered(path, init)
    })

    return () => waiting.shift()?.()
  }

  beforeEach(() => {
    signedInAs('office')
    answers.set('/inquiries?show=all', [question(), closed])
    open('/rueckfragen')
  })

  it('stays when the questions already done are asked for as well', async () => {
    await userEvent.type(await theAnswer(), 'Ein Zähler')
    await turnTo('Auch erledigte')
    expect(await screen.findByRole('article', { name: /^Rückfrage von Kurt Kanzlei/ })).toBeTruthy()
    expect((await theAnswer()).value).toBe('Ein Zähler')
  })

  it('stays when those could not be loaded', async () => {
    await userEvent.type(await theAnswer(), 'Ein Zähler')
    failing = 500
    failingUnder = '/inquiries?show=all'
    await turnTo('Auch erledigte')
    expect(await screen.findByText('Das geht gerade nicht.')).toBeTruthy()
    await turnTo('Nur offene')
    expect((await theAnswer()).value).toBe('Ein Zähler')
  })

  it('stays when those were read before its question was asked', async () => {
    answers.set('/inquiries?show=all', [closed])
    await theAnswer()
    await turnTo('Auch erledigte')
    await screen.findByRole('article', { name: /^Rückfrage von Kurt Kanzlei/ })
    await turnTo('Nur offene')
    await userEvent.type(await theAnswer(), 'Ein Zähler')
    answers.set('/inquiries?show=all', [question(), closed])
    await turnTo('Auch erledigte')
    expect((await theAnswer()).value).toBe('Ein Zähler')
  })

  it('keeps the filter where it is while it is on its way, and is gone once it arrived', async () => {
    const letThrough = held()

    await userEvent.type(await theAnswer(), 'Ein Zähler')
    await turnTo('Antworten')

    const filter = screen.getByRole<HTMLButtonElement>('button', { name: 'Auch erledigte' })

    expect(filter.disabled).toBe(true)
    letThrough()
    await waitFor(() => {
      expect(filter.disabled).toBe(false)
    })
    await turnTo('Auch erledigte')
    expect((await theAnswer()).value).toBe('')
    expect(sent.map(({ path }) => path)).toEqual(['/inquiries/q-1/answers'])
  })

  it('keeps the filter where it is while its question is being closed', async () => {
    answers.set('/inquiries?show=open', [question({ closable: true })])
    await queries.invalidateQueries()

    const letThrough = held()

    await userEvent.click(await screen.findByRole('button', { name: 'Als erledigt abschließen' }))

    const filter = screen.getByRole<HTMLButtonElement>('button', { name: 'Auch erledigte' })

    expect(filter.disabled).toBe(true)
    letThrough()
    await waitFor(() => {
      expect(filter.disabled).toBe(false)
    })
  })
})

describe('a question of a colleague in the office', () => {
  it('is answered like any other, and closed for them', async () => {
    signedInAs('office')
    answers.set('/inquiries?show=open', [question({ askedBy: 'Britta Büro', closable: true })])
    open('/rueckfragen')
    expect(await screen.findByLabelText('Antwort')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Als erledigt abschließen' }))
    await waitFor(() => {
      expect(sent.map(({ method, path }) => [method, path])).toEqual([
        ['PUT', '/inquiries/q-1/closed'],
      ])
    })
  })
})

describe('an issued invoice of the tax adviser', () => {
  it('stays with a notice where it could not be read anew, and is gone once it is refused', async () => {
    open('/belege/d-1')
    await screen.findByRole('heading', { level: 1, name: /RE-2026-0042/ })
    failingUnder = '/books'
    failing = 500
    await act(() => queries.invalidateQueries({ queryKey: ['books'] }))
    expect(await screen.findByRole('button', { name: 'Noch einmal laden' })).toBeTruthy()
    expect(screen.getByText('Familie Berg', { selector: 'dd' })).toBeTruthy()
    failing = 403
    await act(() => queries.invalidateQueries({ queryKey: ['books'] }))
    expect(await screen.findByText('Das geht gerade nicht.')).toBeTruthy()
    expect(screen.queryByText('Familie Berg')).toBeNull()
  })

  it('says nothing of what went wrong with the one before', async () => {
    answers.set('/books/documents/d-2', { ...invoice, id: 'd-2', number: 'RE-2026-0043' })
    answers.set('/inquiries?about=d-2', [])

    const router = open('/belege/d-1')

    failingUnder = '/books/documents/d-1/pdf'
    failing = 500
    await userEvent.click(await screen.findByRole('button', { name: 'PDF' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Das geht gerade nicht.')
    await act(() => router.navigate({ to: '/belege/d-2' as never }))
    expect(await screen.findByRole('heading', { level: 1, name: /RE-2026-0043/ })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('questions read anew and not answered', () => {
  const again = 'Noch einmal laden'
  const anew = () => act(() => queries.invalidateQueries({ queryKey: ['inquiries'] }))

  it.each([
    ['/belege/d-1', 'Neue Rückfrage'],
    ['/rueckfragen', /^Antwort/],
  ])('leave what is typed, and are asked for once more, under %s', async (at, field) => {
    open(at)
    await screen.findByText('Wofür war das?')
    await userEvent.type((await screen.findAllByLabelText(field))[0] as HTMLElement, 'Halb')
    expect(screen.queryByRole('button', { name: again })).toBeNull()
    failing = 500
    await anew()
    expect(await screen.findByRole('button', { name: again })).toBeTruthy()
    expect(screen.getByDisplayValue('Halb')).toBeTruthy()
    failing = null
    await userEvent.click(screen.getByRole('button', { name: again }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: again })).toBeNull()
    })
    expect(screen.getByDisplayValue('Halb')).toBeTruthy()
  })

  it.each(['/belege/d-1', '/rueckfragen'])(
    'are gone where the server says no to them now, under %s',
    async (at) => {
      open(at)
      await screen.findByText('Wofür war das?')
      failing = 403
      await anew()
      expect(await screen.findByText('Das geht gerade nicht.')).toBeTruthy()
      expect(screen.queryByText('Wofür war das?')).toBeNull()
      expect(screen.queryByLabelText('Neue Rückfrage')).toBeNull()
      expect(screen.queryByRole('button', { name: again })).toBeNull()
    },
  )

  it('offer no button for one either then', async () => {
    answers.set('/inquiries?about=d-1', [])
    signedInAs('office')
    open('/rechnung')
    await screen.findByRole('button', { name: 'Rückfrage stellen' })
    failing = 403
    await anew()
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Rückfrage stellen' })).toBeNull()
    })
  })
})

describe('an invoice in the office', () => {
  it('says why there is no question to be asked, where they could not be read', async () => {
    failing = 500
    signedInAs('office')
    open('/rechnung')
    expect(await screen.findByText('Rückfragen: Das geht gerade nicht.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Rückfrage stellen' })).toBeNull()
  })

  it('has a button alone until somebody asks', async () => {
    signedInAs('office')
    answers.set('/inquiries?about=d-1', [])
    open('/rechnung')

    const first = await screen.findByRole('button', { name: 'Rückfrage stellen' })

    expect(screen.queryByLabelText('Neue Rückfrage')).toBeNull()
    await userEvent.click(first)
    await userEvent.type(screen.getByLabelText('Neue Rückfrage'), 'Wer war vor Ort?')
    await userEvent.click(screen.getByRole('button', { name: 'Rückfrage stellen' }))
    await waitFor(() => {
      expect(sent.map(({ path }) => path)).toEqual(['/inquiries'])
    })
  })
})

describe('the log of what was shown', () => {
  const entry = (change: Partial<AccessEntry>): AccessEntry => ({
    id: 'l-1',
    who: 'Karla Kanzlei',
    at: '2026-11-05T09:00:00.000Z',
    method: 'GET',
    path: '/books/documents/d-1/pdf',
    statusCode: 200,
    resourceType: 'books',
    resourceId: 'd-1',
    ...change,
  })

  it('says who saw what and when, with the way to the document and what was refused', async () => {
    signedInAs('owner')
    answers.set('/access-log?page=0', {
      entries: [
        entry({}),
        entry({
          id: 'l-2',
          who: 'Kurt Kanzlei',
          at: '2026-11-06T10:30:00.000Z',
          path: '/journal',
          resourceType: 'journal',
          resourceId: null,
          statusCode: 403,
        }),
        entry({
          id: 'l-3',
          method: 'POST',
          path: '/inquiries',
          resourceType: 'inquiries',
          resourceId: null,
          statusCode: 201,
        }),
        entry({
          id: 'l-4',
          method: 'HEAD',
          path: '/documents/d-1/payments',
          resourceType: 'documents',
        }),
        entry({
          id: 'l-5',
          who: 'Kanzlei Sommer',
          path: '/api/kanzlei/v1/periods',
          resourceType: 'periods',
          resourceId: null,
          statusCode: 401,
        }),
      ],
      more: false,
    })
    open('/einstellungen/zugriffe')

    const shown = within(await screen.findByRole('row', { name: /Belege, ein Beleg/ }))

    expect(shown.getByRole('link').getAttribute('href')).toBe('/belege/d-1')
    expect(shown.getByText('gezeigt')).toBeTruthy()
    expect(shown.getByText('Karla Kanzlei')).toBeTruthy()
    expect(shown.getByText(/05\.11\.2026, 10:00/)).toBeTruthy()
    const refused = within(screen.getByRole('row', { name: /Journal/ }))

    expect(refused.getByText('abgelehnt')).toBeTruthy()
    // Somebody with a token of a firm that no longer counts, which may be a copy (#351).
    expect(
      within(screen.getByRole('row', { name: /Monate und Voranmeldung/ })).getByText(
        'alter Zugangsschlüssel',
      ),
    ).toBeTruthy()
    expect(
      within(screen.getByRole('row', { name: /Rückfragen/ })).getByText('geschrieben'),
    ).toBeTruthy()
    const payments = within(screen.getByRole('row', { name: /Zahlungen einer Rechnung/ }))

    expect(payments.getByRole('link').getAttribute('href')).toBe('/belege/d-1')
    expect(payments.getByText('gezeigt')).toBeTruthy()
    expect(refused.getByText('Kurt Kanzlei')).toBeTruthy()
    expect(refused.getByText(/06\.11\.2026, 11:30/)).toBeTruthy()
  })

  it('is for the owner alone', async () => {
    signedInAs('office')
    open('/einstellungen/zugriffe')
    expect(await screen.findByText('Das Zugriffsprotokoll sieht nur der Inhaber.')).toBeTruthy()
    // Nor is it asked for.
    expect(asked.filter((path) => path.startsWith('/access-log'))).toEqual([])
  })

  it('leads back from a page behind the last one', async () => {
    signedInAs('owner')
    answers.set('/access-log?page=0', { entries: [entry({})], more: true })
    answers.set('/access-log?page=1', { entries: [], more: false })
    open('/einstellungen/zugriffe')
    await userEvent.click(await screen.findByRole('button', { name: 'Älter' }))
    expect(await screen.findByText('Ältere gibt es nicht mehr.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Neuer' }))
    expect(await screen.findByText('Karla Kanzlei')).toBeTruthy()
  })
})
