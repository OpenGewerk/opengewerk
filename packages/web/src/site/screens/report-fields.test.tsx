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
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'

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

  const client = await SyncClient.start({
    store: await openLocalStore(`site-report-fields${String((counter += 1))}`),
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

  return { client, router }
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
