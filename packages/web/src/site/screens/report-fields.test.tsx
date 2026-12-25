import 'fake-indexeddb/auto'

import {
  readFormValues,
  type RecordState,
  reportDefinition,
  type ReportField,
  signedContentFingerprint,
} from '@opengewerk/domain'
import { SyncProvider, openLocalStore } from '@opengewerk/platform-web/sync'
import { TestServer } from '@opengewerk/platform-web/testing'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SyncClient } from '../../sync/client.js'
import { SiteJobScreen } from './job.js'
import { SiteReportScreen } from './report.js'

/**
 * The fields a business gives its reports (#78) on site: filled in without a
 * network, read by the customer before signing, and part of what the
 * signature is about.
 */

let server: TestServer
let counter = 0

const weather: ReportField = {
  kind: 'choice',
  key: 'field_1',
  label: 'Wetter',
  options: [
    { value: 'trocken', label: 'trocken' },
    { value: 'Regen', label: 'Regen' },
  ],
}

const distance: ReportField = {
  kind: 'number',
  key: 'field_2',
  label: 'Anfahrt',
  unit: 'kilometre',
  decimals: 0,
}

const rows: Readonly<Record<string, RecordState[]>> = {
  customers: [{ id: 'c-1', kind: 'private', name: 'Familie Berg' }],
  jobs: [
    {
      id: 'j-1',
      customerId: 'c-1',
      siteId: null,
      installationId: null,
      kind: 'service',
      status: 'active',
      designation: 'Sicherungen fliegen raus',
      number: 'AU-2026-0003',
    },
  ],
  form_definitions: [
    {
      id: 'fd-1',
      key: 'report',
      definitionVersion: 1,
      definition: JSON.stringify(reportDefinition(1, [weather, distance])),
    },
  ],
}

async function mount(path: string) {
  for (const [entity, list] of Object.entries(rows)) {
    for (const row of list) {
      server.put(entity, row)
    }
  }

  const store = await openLocalStore(`site-report-fields${String((counter += 1))}`)
  const client = await SyncClient.start({
    store,
    transport: server,
    writer: server,
    deviceId: 'geraet-im-keller',
    entities: [
      'customers',
      'jobs',
      'documents',
      'document_lines',
      'document_signatures',
      'form_definitions',
    ],
    onSignedOut: () => {},
  })

  await client.synchronise()

  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/auftraege/$jobId',
        component: SiteJobScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/auftraege/$jobId/berichte/$documentId',
        component: SiteReportScreen,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })

  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SyncProvider client={client}>
        <RouterProvider router={router} />
      </SyncProvider>
    </QueryClientProvider>,
  )

  return { client, router, store }
}

/** Two strokes on the pad, as in the report tests. */
function signOn(pad: Element): void {
  Object.assign(pad, {
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 500,
      height: 200,
      right: 500,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
    setPointerCapture: () => {},
  })

  fireEvent.pointerDown(pad, { pointerId: 1, clientX: 50, clientY: 150 })
  fireEvent.pointerMove(pad, { pointerId: 1, clientX: 120, clientY: 60 })
  fireEvent.pointerUp(pad, { pointerId: 1, clientX: 120, clientY: 60 })
}

beforeEach(() => {
  server = new TestServer()
})

describe('the fields of a report on site (#78)', () => {
  it('take no more places than their field shows (#1090)', async () => {
    const user = userEvent.setup()
    const { client, router } = await mount('/auftraege/j-1')

    server.offline = true

    await user.click(await screen.findByRole('button', { name: 'Regiebericht schreiben' }))
    await screen.findByText('Noch nicht übertragen.')

    const reportId = router.state.location.pathname.split('/').at(-1) ?? ''
    const distance = () =>
      readFormValues(client.get('documents', reportId)?.['fieldValues'])?.['field_2']

    // The distance has no places: 25,5 km would read 26 km before the signature.
    await user.type(screen.getByLabelText('Anfahrt in km'), '25,5')
    expect(screen.getByText('Eine ganze Zahl, ohne Nachkommastellen.')).toBeTruthy()
    await user.tab()
    // Not written: the draft keeps the last figure that read, 25 out of "25,",
    // once it is written; the draft is not written in the same step
    // (opengewerk#1184).
    await waitFor(() => {
      expect(distance()).toBe(25_000)
    })

    await user.clear(screen.getByLabelText('Anfahrt in km'))
    await user.type(screen.getByLabelText('Anfahrt in km'), '26')
    await user.tab()

    await waitFor(() => {
      expect(distance()).toBe(26_000)
    })
    expect(screen.queryByText('Eine ganze Zahl, ohne Nachkommastellen.')).toBeNull()

    // Three million km read as a whole number, but in thousandths they are
    // above the largest figure an input takes: not written, the draft keeps the 26.
    await user.tripleClick(screen.getByLabelText('Anfahrt in km'))
    await user.paste('3000000')
    expect(screen.getByText('Eine Zahl, etwa 0,85.')).toBeTruthy()
    await user.tab()
    expect(distance()).toBe(26_000)

    // A device of an earlier version wrote 25,5 km: the field says so on opening.
    await client.update('documents', reportId, { fieldValues: JSON.stringify({ field_2: 25_500 }) })
    await router.navigate({ to: '/auftraege/j-1' })
    await router.navigate({
      to: '/auftraege/$jobId/berichte/$documentId',
      params: { jobId: 'j-1', documentId: reportId },
    })

    expect(await screen.findByText('Eine ganze Zahl, ohne Nachkommastellen.')).toBeTruthy()
  })

  it('keep the places of their field where it names the next inspection (#1090)', async () => {
    // Only a client that sends what the screen never would gives a report
    // this key, but the input still keeps to the places it shows.
    const next: ReportField = {
      kind: 'number',
      key: 'next_inspection_months',
      label: 'Nächste Prüfung',
      unit: 'month',
      decimals: 0,
    }
    server.put('form_definitions', {
      id: 'fd-2',
      key: 'report',
      definitionVersion: 2,
      definition: JSON.stringify(reportDefinition(2, [weather, next])),
    })

    const user = userEvent.setup()
    const { client, router } = await mount('/auftraege/j-1')

    server.offline = true

    await user.click(await screen.findByRole('button', { name: 'Regiebericht schreiben' }))
    await screen.findByText('Noch nicht übertragen.')

    const reportId = router.state.location.pathname.split('/').at(-1) ?? ''

    await user.type(screen.getByLabelText(/^Nächste Prüfung in/), '1,5')
    expect(screen.getByText('Eine ganze Zahl, ohne Nachkommastellen.')).toBeTruthy()
    await user.tab()
    // Once the draft is written, which is not in the same step (opengewerk#1184).
    await waitFor(() => {
      expect(
        readFormValues(client.get('documents', reportId)?.['fieldValues'])?.[
          'next_inspection_months'
        ],
      ).toBe(1_000)
    })
  })

  /** A report open on site, and what comes in while somebody types. */
  async function open(values: Record<string, unknown>, fieldsVersion = 1) {
    const report = {
      id: 'd-1',
      kind: 'field_report',
      status: 'draft',
      customerId: 'c-1',
      jobId: 'j-1',
      documentDate: '2026-12-22',
      fieldsVersion,
      fieldValues: JSON.stringify(values),
      createdBy: 'device',
    }

    server.put('documents', report)

    const { client, store } = await mount('/auftraege/j-1/berichte/d-1')

    await screen.findByLabelText('Anfahrt in km')

    return {
      client,
      store,
      user: userEvent.setup(),
      kept: () => readFormValues(client.get('documents', 'd-1')?.['fieldValues']),
      comesIn: async (theirs: Record<string, unknown>) => {
        server.put('documents', { ...report, fieldValues: JSON.stringify(theirs) })
        await act(() => client.synchronise())
      },
    }
  }

  const field = (label: string) =>
    screen.getByLabelText<HTMLInputElement | HTMLSelectElement>(label).value

  it('take up what somebody else entered meanwhile, and keep what is typed (#1369)', async () => {
    const { user, kept, comesIn } = await open({ field_2: 12_000 })

    await user.clear(screen.getByLabelText('Anfahrt in km'))
    await user.type(screen.getByLabelText('Anfahrt in km'), '25')
    await comesIn({ field_1: 'Regen', field_2: 12_000 })

    expect(field('Wetter')).toBe('Regen')
    expect(field('Anfahrt in km')).toBe('25')
    expect(document.activeElement).toBe(screen.getByLabelText('Anfahrt in km'))

    await user.tab()
    await waitFor(() => {
      expect(kept()).toEqual({ field_1: 'Regen', field_2: 25_000 })
    })
    expect(screen.queryByText(/^Inzwischen war anders eingetragen/)).toBeNull()

    // A figure as well, whose input keeps what was typed into it.
    await comesIn({ field_1: 'Regen', field_2: 31_000 })
    expect(field('Anfahrt in km')).toBe('31')
  })

  it('keep a figure that does not read yet, and say what somebody else entered there', async () => {
    const { user, kept, comesIn } = await open({ field_2: 25_000 })
    const input = screen.getByLabelText('Anfahrt in km')

    await user.type(input, ',55')
    expect(screen.getByText('Eine ganze Zahl, ohne Nachkommastellen.')).toBeTruthy()

    await comesIn({ field_2: 31_000 })
    expect(field('Anfahrt in km')).toBe('25,55')
    expect(document.activeElement).toBe(input)
    expect(
      screen.getByText('Eine ganze Zahl, ohne Nachkommastellen. Inzwischen ist eingetragen: 31.'),
    ).toBeTruthy()

    await comesIn({})
    expect(screen.getByText(/Inzwischen ist eingetragen: nichts\.$/)).toBeTruthy()
    // Typed on, and no figure yet.
    await user.type(input, '5')
    expect(field('Anfahrt in km')).toBe('25,555')
    expect(screen.getByText(/Inzwischen ist eingetragen: nichts\.$/)).toBeTruthy()

    await user.clear(input)
    await user.type(input, '26')
    expect(screen.queryByText(/Inzwischen ist eingetragen/)).toBeNull()
    await user.tab()
    await waitFor(() => {
      expect(kept()).toEqual({ field_2: 26_000 })
    })
  })

  /** A version of the fields with one for a remark. */
  function withRemark() {
    const remark: ReportField = { kind: 'text', key: 'field_3', label: 'Bemerkung' }

    server.put('form_definitions', {
      id: 'fd-2',
      key: 'report',
      definitionVersion: 2,
      definition: JSON.stringify(reportDefinition(2, [weather, distance, remark])),
    })
  }

  const choose = (value: string) => {
    fireEvent.change(screen.getByLabelText('Wetter'), { target: { value } })
  }

  it('leave to somebody else what came in while a choice was being saved (#1369)', async () => {
    withRemark()

    const { store, client, kept, comesIn } = await open({}, 2)
    const queue = store.queue.bind(store)
    let written: () => void = () => {}
    const slow = new Promise<void>((resolve) => {
      written = resolve
    })

    // The store of the device is busy, and meanwhile the office enters a remark.
    vi.spyOn(store, 'queue').mockImplementationOnce(async (operation) => {
      await slow

      return queue(operation)
    })
    choose('Regen')
    await comesIn({ field_3: 'Hund' })
    server.offline = true
    written()
    await waitFor(() => {
      expect(client.status().pending).toBe(1)
    })

    // And takes it back before this device is heard again.
    server.offline = false
    await comesIn({})
    fireEvent.change(screen.getByLabelText('Anfahrt in km'), { target: { value: '25' } })
    fireEvent.blur(screen.getByLabelText('Anfahrt in km'))
    await waitFor(() => {
      expect(kept()).toEqual({ field_1: 'Regen', field_2: 25_000 })
    })
    expect(field('Bemerkung')).toBe('')
  })

  it('go on from the last one that was saved where the device could not keep one (#1369)', async () => {
    const { store, kept } = await open({})
    const queue = store.queue.bind(store)

    vi.spyOn(store, 'queue')
      .mockImplementationOnce(queue)
      .mockImplementationOnce(queue)
      .mockImplementationOnce(() => Promise.reject(new Error('The disk of the device is full')))
    choose('trocken')
    choose('Regen')
    choose('')
    expect(
      await screen.findByText(
        'Auf diesem Gerät ließ sich das nicht speichern. Die Eingaben stehen noch da.',
      ),
    ).toBeTruthy()
    expect(field('Wetter')).toBe('')

    fireEvent.change(screen.getByLabelText('Anfahrt in km'), { target: { value: '25' } })
    fireEvent.blur(screen.getByLabelText('Anfahrt in km'))
    await waitFor(() => {
      expect(kept()).toEqual({ field_2: 25_000 })
    })
    expect(field('Wetter')).toBe('')
  })

  /** The next change is on its way until it is said that the device could not keep it. */
  function failing(store: Awaited<ReturnType<typeof openLocalStore>>) {
    let fail: () => void = () => {}

    vi.spyOn(store, 'queue').mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () => {
            reject(new Error('The disk of the device is full'))
          }
        }),
    )

    return () => {
      fail()
    }
  }

  it('put together with what came in also what is chosen the moment one has failed (#1369)', async () => {
    const { store, kept, comesIn } = await open({})
    const fail = failing(store)

    choose('trocken')
    await comesIn({ field_2: 31_000 })
    fail()
    // What follows from it at once, and no drawing of the screen yet.
    await Array.from({ length: 50 }).reduce<Promise<void>>(
      (turns) => turns.then(() => {}),
      Promise.resolve(),
    )
    choose('Regen')
    await waitFor(() => {
      expect(kept()).toEqual({ field_1: 'Regen', field_2: 31_000 })
    })
  })

  it('say nothing of it any more once what stands there is chosen as well (#1369)', async () => {
    const { user, comesIn } = await open({})
    const said = () => screen.queryByText(/^Inzwischen war anders eingetragen/)

    await user.type(screen.getByLabelText('Anfahrt in km'), '25')
    await comesIn({ field_2: 31_000 })
    expect(said()).toBeTruthy()
    await user.type(screen.getByLabelText('Anfahrt in km'), '{Backspace}')
    expect(said()).toBeTruthy()
    await user.clear(screen.getByLabelText('Anfahrt in km'))
    await user.type(screen.getByLabelText('Anfahrt in km'), '31')
    expect(said()).toBeNull()
  })

  it('say what stood there also where the one before could not be kept (#1369)', async () => {
    const { store, kept, comesIn } = await open({})
    const fail = failing(store)
    const input = screen.getByLabelText('Anfahrt in km')
    const enter = (value: string) => {
      fireEvent.change(input, { target: { value } })
      fireEvent.blur(input)
    }

    enter('25')
    await comesIn({ field_2: 31_000 })
    enter('26')
    fail()
    expect(
      await screen.findByText(
        'Inzwischen war anders eingetragen: Anfahrt: 31 km. Es gilt, was hier steht.',
      ),
    ).toBeTruthy()
    // Said while it is being saved: it may be there only a moment later.
    await waitFor(() => {
      expect(kept()).toEqual({ field_2: 26_000 })
    })
  })

  it('say nothing of the device any more once the choice is taken back (#1369)', async () => {
    const { store } = await open({})
    const sentence = 'Auf diesem Gerät ließ sich das nicht speichern. Die Eingaben stehen noch da.'

    vi.spyOn(store, 'queue').mockRejectedValueOnce(new Error('The disk of the device is full'))
    choose('trocken')
    expect(await screen.findByText(sentence)).toBeTruthy()
    choose('')
    expect(screen.queryByText(sentence)).toBeNull()
  })

  it('say nothing of it either where the choice was taken back before the one had failed (#1369)', async () => {
    const { store } = await open({})
    const fail = failing(store)
    const aMoment = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    choose('trocken')
    choose('')
    // On its way into the store by then.
    await aMoment()
    fail()
    await aMoment()
    expect(field('Wetter')).toBe('')
    expect(screen.queryByText(/ließ sich das nicht speichern/)).toBeNull()
  })

  it('go on saying it of one field where another follows (#1369)', async () => {
    withRemark()

    const { user, comesIn } = await open({}, 2)
    const said = () => screen.getByText(/^Inzwischen war anders eingetragen/).textContent

    await user.type(screen.getByLabelText('Anfahrt in km'), '25')
    await user.type(screen.getByLabelText('Bemerkung'), 'Tor klemmt')
    await comesIn({ field_2: 31_000 })
    await comesIn({ field_2: 31_000, field_3: 'Hund' })
    expect(said()).toBe(
      'Inzwischen war anders eingetragen: Anfahrt: 31 km; Bemerkung: Hund. Es gilt, was hier steht.',
    )

    // Entered anew there, a field is told once, with what stands there by now.
    await comesIn({ field_2: 40_000, field_3: 'Hund' })
    expect(said()).toBe(
      'Inzwischen war anders eingetragen: Anfahrt: 40 km; Bemerkung: Hund. Es gilt, was hier steht.',
    )
  })

  it.each([
    ['another', 'Regen'],
    // Taken back, which is what the screen was drawn from.
    ['none', ''],
  ])(
    'go out one after the other where %s is chosen before the last is seen (#1369)',
    async (_, second) => {
      const { client, kept, comesIn } = await open({ field_2: 12_000 })

      choose('trocken')
      choose(second)
      await waitFor(() => {
        expect(server.operations()).toHaveLength(2)
      })

      // In the order the form writes them, so that it reads as the text saved here.
      const dry = { field_2: 12_000, field_1: 'trocken' }
      const last = { ...(second && { field_1: second }), field_2: 12_000 }
      const sent = server.sent.flat()

      expect(
        sent.map(({ patches: [patch] }) => [
          readFormValues(patch?.from),
          readFormValues(patch?.to),
        ]),
      ).toEqual([
        [{ field_2: 12_000 }, dry],
        [dry, last],
      ])
      // Each on a version: nothing of it is somebody else's.
      expect(sent.map(({ baseVersion }) => baseVersion)).not.toContain(null)
      expect(kept()).toEqual(last)
      expect(field('Wetter')).toBe(second)
      expect(screen.queryByText(/^Inzwischen war anders eingetragen/)).toBeNull()

      // What was saved here once is somebody else's when it comes back.
      await act(() => client.synchronise())
      await comesIn(dry)
      expect(field('Wetter')).toBe('trocken')
    },
  )

  it('go out as put together over what stood there, whatever comes in as the focus leaves', async () => {
    const { client } = await open({ field_2: 12_000 })
    const input = screen.getByLabelText('Anfahrt in km')

    fireEvent.change(input, { target: { value: '25' } })
    server.offline = true
    void client.update('documents', 'd-1', {
      fieldValues: JSON.stringify({ field_1: 'Regen', field_2: 12_000 }),
    })
    fireEvent.blur(input)
    await waitFor(() => {
      expect(client.status().pending).toBe(2)
    })
    server.offline = false
    await act(() => client.synchronise())

    const saved = server.sent.flat().at(-1)

    expect(saved?.baseVersion).toBeNull()
    expect(saved?.patches).toEqual([
      {
        field: 'fieldValues',
        from: JSON.stringify({ field_2: 12_000 }),
        to: JSON.stringify({ field_2: 25_000 }),
      },
    ])
  })

  it('say what stood there where both entered the same one (#1369)', async () => {
    const { user, kept, comesIn } = await open({ field_1: 'trocken' })

    await user.type(screen.getByLabelText('Anfahrt in km'), '25')
    await comesIn({ field_1: 'trocken', field_2: 31_000 })

    expect(
      screen.getByText(
        'Inzwischen war anders eingetragen: Anfahrt: 31 km. Es gilt, was hier steht.',
      ),
    ).toBeTruthy()
    expect(field('Anfahrt in km')).toBe('25')
    expect(document.activeElement).toBe(screen.getByLabelText('Anfahrt in km'))

    await user.tab()
    await waitFor(() => {
      expect(kept()).toEqual({ field_1: 'trocken', field_2: 25_000 })
    })
    // To be read once the focus moved on, and gone with the next thing typed.
    expect(screen.getByText(/^Inzwischen war anders eingetragen/)).toBeTruthy()
    await user.type(screen.getByLabelText('Anfahrt in km'), '0')
    expect(screen.queryByText(/^Inzwischen war anders eingetragen/)).toBeNull()
  })

  it('are filled in without a network, read before signing and signed with the report', async () => {
    const user = userEvent.setup()
    const { client, router } = await mount('/auftraege/j-1')

    server.offline = true

    await user.click(await screen.findByRole('button', { name: 'Regiebericht schreiben' }))
    await screen.findByText('Noch nicht übertragen.')

    const reportId = router.state.location.pathname.split('/').at(-1) ?? ''

    // A choice is kept the moment it is made, a figure once the focus moves on.
    await user.selectOptions(screen.getByLabelText('Wetter'), 'Regen')
    await user.type(screen.getByLabelText('Anfahrt in km'), '25')
    await user.click(screen.getByRole('button', { name: 'Text schreiben' }))
    await user.type(
      screen.getByRole('textbox', { name: 'Was gemacht wurde' }),
      'Zwei Leitungsschutzschalter getauscht.',
    )
    await user.click(screen.getByRole('button', { name: 'Text sichern' }))

    await waitFor(() => {
      expect(readFormValues(client.get('documents', reportId)?.['fieldValues'])).toEqual({
        field_1: 'Regen',
        field_2: 25_000,
      })
    })
    expect(client.get('documents', reportId)?.['fieldsVersion']).toBe(1)

    // The text is kept after the fields, and the button waits for it.
    await waitFor(() => {
      expect(client.get('documents', reportId)?.['introText']).toBe(
        'Zwei Leitungsschutzschalter getauscht.',
      )
    })
    await user.click(screen.getByRole('button', { name: 'Vom Kunden unterschreiben lassen' }))

    // What the customer reads before signing, with the rest of the report.
    expect(screen.getByText('Regen')).toBeTruthy()
    expect(screen.getByText('25 km')).toBeTruthy()

    await user.type(screen.getByLabelText('Name'), 'Erika Berg')
    signOn(screen.getByRole('img', { name: 'Unterschriftsfeld' }))
    await user.click(screen.getByRole('button', { name: 'Unterschreiben' }))
    await screen.findByRole('img', { name: 'Unterschrift von Erika Berg' })

    // The network comes back.
    await client.synchronise()
    server.offline = false
    await client.synchronise()

    const report = server.row('documents', reportId)
    const signature = server
      .operations()
      .find((operation) => operation.entity === 'document_signatures')
    const sent = Object.fromEntries(
      (signature?.patches ?? []).map((patch) => [patch.field, patch.to]),
    )

    // The fingerprint the server works out from what it holds, the fields in
    // it with the version of their definition.
    const head = {
      subject: typeof report?.['subject'] === 'string' ? report['subject'] : null,
      documentDate: String(report?.['documentDate']),
      customerId: String(report?.['customerId']),
      jobId: typeof report?.['jobId'] === 'string' ? report['jobId'] : null,
    }
    expect(sent['contentFingerprint']).toBe(
      signedContentFingerprint({
        ...head,
        introText: String(report?.['introText']),
        lines: [],
        fields: String(report?.['fieldValues']),
        fieldsVersion: Number(report?.['fieldsVersion']),
      }),
    )
    expect(sent['contentFingerprint']).not.toBe(
      signedContentFingerprint({ ...head, introText: String(report?.['introText']), lines: [] }),
    )
  })
})
