import 'fake-indexeddb/auto'

import {
  type GroupBlock,
  inspectionDueAfter,
  type IsoDate,
  type MeasurementField,
  readFormValues,
  type RecordState,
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
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SyncClient } from '../../sync/client.js'
import { SiteJobScreen } from './job.js'
import { shortLimit, SiteProtocolScreen } from './protocol.js'
import { aTenantChoice } from '../../session/test-tenants.js'

describe('the limit in short beside a measured value', () => {
  const field: MeasurementField = {
    kind: 'measurement',
    key: 'zs',
    label: 'Schleifenimpedanz',
    unit: 'ohm',
    decimals: 2,
    limit: { kind: 'at_most', rule: 'probe.limit' },
  }

  it('says how a value stands to its limit, as exactly as it holds (#1089)', () => {
    expect(shortLimit(field, 2_875)).toBe('≤ 2,875 Ω')
    expect(shortLimit({ ...field, limit: { kind: 'at_least', rule: 'probe.limit' } }, 2_875)).toBe(
      '≥ 2,875 Ω',
    )
    // Reaching the limit is outside already (opengewerk-haustechnik#93).
    expect(shortLimit({ ...field, limit: { kind: 'below', rule: 'probe.limit' } }, 2_875)).toBe(
      '< 2,875 Ω',
    )
  })
})

/**
 * #79 as it happens on site, over the steps of the boards "Prüfprotokoll,
 * Messen je Stromkreis" and "Prüfprotokoll, Übersicht und Ergebnis" (#219):
 * the protocol of an initial verification started at the installation of a
 * job, without a network, section by section and circuit by circuit out of
 * the chart, signed by the tester and sent afterwards.
 */

let server: TestServer
let counter = 0

function circuit(part: Record<string, unknown>): RecordState {
  return {
    distributionBoardId: 'b-1',
    boardSectionId: null,
    consumer: null,
    overcurrentDevice: 'circuit_breaker',
    tripCharacteristic: 'b',
    ratedCurrentMilli: 16_000,
    rcdType: 'a',
    ratedResidualCurrentMilli: 30,
    position: 0,
    ...part,
  } as RecordState
}

const rows: Readonly<Record<string, RecordState[]>> = {
  customers: [
    { id: 'c-1', kind: 'private', name: 'Familie Berg' },
    {
      id: 'c-2',
      kind: 'private',
      name: 'Familie Sonne',
      street: 'Sonnenweg',
      houseNumber: '1',
      postalCode: '68535',
      city: 'Edingen-Neckarhausen',
      country: 'DE',
    },
  ],
  sites: [
    { id: 's-1', customerId: 'c-1', designation: 'Einfamilienhaus' },
    { id: 's-2', customerId: 'c-2', designation: 'Wohnhaus Sonne' },
  ],
  installations: [
    { id: 'i-1', siteId: 's-1', kind: 'meter_cabinet', designation: 'Zählerschrank' },
    // A PV system with its battery and its meter (#304).
    { id: 'i-2', siteId: 's-2', kind: 'pv_system', designation: 'PV-Anlage Dach' },
    {
      id: 'i-3',
      siteId: 's-2',
      kind: 'battery',
      designation: 'Speicher Keller',
      manufacturer: 'BYD',
      model: 'HVS 7.7',
      serialNumber: 'B-77-1',
      pvSystemId: 'i-2',
    },
    {
      id: 'i-4',
      siteId: 's-2',
      kind: 'meter',
      designation: 'Zweirichtungszähler',
      serialNumber: '1EMH0012345678',
      pvSystemId: 'i-2',
    },
  ],
  inverters: [
    {
      id: 'w-1',
      installationId: 'i-2',
      designation: 'WR 1',
      manufacturer: 'SMA',
      model: 'Sunny Tripower 8.0',
      serialNumber: '3001234567',
      ratedPowerW: 8000,
      position: 0,
    },
  ],
  pv_strings: [{ id: 'st-1', inverterId: 'w-1', designation: 'String 1', position: 0 }],
  pv_modules: [
    { id: 'm-1', pvStringId: 'st-1', ratedPowerW: 430, position: 0 },
    { id: 'm-2', pvStringId: 'st-1', ratedPowerW: 430, position: 1 },
  ],
  jobs: [
    {
      id: 'j-1',
      customerId: 'c-1',
      siteId: 's-1',
      installationId: 'i-1',
      kind: 'installation',
      status: 'active',
      designation: 'Neubau Elektroinstallation',
      number: 'AU-2026-0007',
    },
    {
      id: 'j-2',
      customerId: 'c-2',
      siteId: 's-2',
      installationId: 'i-2',
      kind: 'installation',
      status: 'active',
      designation: 'PV-Anlage mit Speicher',
      number: 'AU-2026-0008',
    },
  ],
  distribution_boards: [
    { id: 'b-1', installationId: 'i-1', kind: 'main_distribution', designation: 'HV', position: 0 },
  ],
  circuits: [
    circuit({ id: 'k-2', designation: 'F2', consumer: 'Licht Flur', ratedCurrentMilli: 10_000 }),
    circuit({ id: 'k-1', designation: 'F1', consumer: 'Steckdosen Küche' }),
  ],
}

async function mount(path: string) {
  for (const [entity, list] of Object.entries(rows)) {
    for (const row of list) {
      server.put(entity, row)
    }
  }

  const client = await SyncClient.start({
    store: await openLocalStore(`site-protocol${String((counter += 1))}`),
    transport: server,
    writer: server,
    deviceId: 'geraet-im-keller',
    entities: [
      'customers',
      'sites',
      'installations',
      'jobs',
      'distribution_boards',
      'board_sections',
      'circuits',
      'inverters',
      'pv_strings',
      'pv_modules',
      'form_records',
      'attachments',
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
        path: '/auftraege/$jobId/pruefprotokolle/$recordId',
        component: SiteProtocolScreen,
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

/** Starts a protocol at the job, the way the button on the job's screen does. */
async function start(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(
    await screen.findByRole('button', {
      name: 'Prüfprotokoll Erstprüfung nach DIN VDE 0100-600 anlegen',
    }),
  )
  await screen.findByRole('list', { name: 'Abschnitte' })
}

/** A row of the overview, by the section it leads to. */
function row(section: string): HTMLElement {
  return within(screen.getByRole('list', { name: 'Abschnitte' })).getByRole('button', {
    name: new RegExp(`^${section} `),
  })
}

/** Two strokes on the pad, as in the report on site. */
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

  // A technician, for whom the camera of "Foto zum Mangel" is there; every
  // other path of the API is not.
  const answers = new Map<string, unknown>([
    [
      '/api/auth/get-session',
      {
        user: { id: 'u-1', email: 'paul@nord.example.de', name: 'Paul Prüfer' },
        session: { activeTenantId: 't-1' },
      },
    ],
    ['/auth/tenants', [aTenantChoice(['technician'])]],
    ['/tasks/assignees', []],
  ])

  vi.stubGlobal('fetch', (path: string) =>
    Promise.resolve(
      new Response(JSON.stringify(answers.get(path) ?? {}), {
        status: answers.has(path) ? 200 : 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a test protocol on site (#79)', () => {
  it('is started without a network, measured circuit by circuit, signed and sent as written', async () => {
    const user = userEvent.setup()
    const { client, router } = await mount('/auftraege/j-1')

    server.offline = true

    await start(user)
    // The header says what it is, and the line under it which one.
    expect(screen.getByRole('heading', { name: 'Prüfprotokoll' })).toBeTruthy()
    expect(screen.getByText('Erstprüfung nach DIN VDE 0100-600, Zählerschrank')).toBeTruthy()
    expect(router.state.location.pathname).toMatch(/^\/auftraege\/j-1\/pruefprotokolle\//)

    // The overview: every section with how far it is, one block for every
    // circuit of the chart, nothing typed, and no signature before it is
    // complete.
    expect(row('Prüfung').textContent).toContain('noch nichts eingetragen')
    expect(row('Messen').textContent).toContain('0 von 2')
    expect(screen.getByText('Prüfer fehlt.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Unterschreiben' })).toHaveProperty('disabled', true)

    await user.click(row('Prüfung'))
    await user.type(await screen.findByLabelText('Prüfer'), 'Paul Prüfer')
    await user.selectOptions(screen.getByLabelText('Anlass'), 'Neuanlage')
    await user.selectOptions(screen.getByLabelText('Netzform'), 'TN-S')

    // Each step is saved when it is left, forward or back.
    await user.click(screen.getByRole('button', { name: 'Weiter zu Besichtigen' }))

    for (const label of [
      'Basisschutz, Schutz gegen direktes Berühren',
      'Auswahl und Einstellung der Schutz- und Überwachungseinrichtungen',
      'Leiterquerschnitte und Verlegung der Kabel und Leitungen',
      'Kennzeichnung von Stromkreisen, Schutz- und Neutralleitern',
      'Brandabschottungen und Schutz gegen thermische Einflüsse',
      'Unterlagen vorhanden, Stromkreisverzeichnis und Schaltpläne',
    ]) {
      await user.selectOptions(await screen.findByLabelText(label), 'in Ordnung')
    }

    await user.click(screen.getByRole('button', { name: 'Weiter zu Erproben' }))

    for (const label of [
      'Prüftaste der Fehlerstromschutzeinrichtungen',
      'Funktion von Schalt-, Steuer- und Verriegelungseinrichtungen',
    ]) {
      await user.selectOptions(await screen.findByLabelText(label), 'in Ordnung')
    }

    // From the last section to the first circuit, in the order of the chart.
    await user.click(screen.getByRole('button', { name: 'Weiter zu F1' }))
    expect(await screen.findByText('Messen, Stromkreis 1 von 2')).toBeTruthy()
    expect(screen.getByText('Steckdosen Küche')).toBeTruthy()
    expect(screen.getByText('B 16 A, 30 mA, 0 von 7 eingetragen')).toBeTruthy()
    expect(screen.getByText('Für diesen Wert gibt es keinen Grenzwert.')).toBeTruthy()
    // The limit in short beside the label, worked out of the circuit: two
    // thirds of 230 V over five times 16 A after Annex D (#1021), and the
    // tripping current between half and all of 30 mA.
    expect(screen.getByText('≤ 1,916 Ω')).toBeTruthy()
    expect(screen.getByText('über 15,0 bis 30,0 mA')).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Foto zum Mangel' })).toBeTruthy()

    // 0,85 MΩ is below the 1 MΩ of the standard. It is shown, with where the
    // limit comes from, and it is written down all the same.
    await user.type(screen.getByLabelText('Isolationswiderstand Riso in MΩ'), '0,85')
    await user.type(screen.getByLabelText('Schleifenimpedanz Zs in Ω'), '0,78')

    expect(
      screen.getByText(
        'Außerhalb des Grenzwerts, mindestens 1,00 MΩ. Quelle: DIN VDE 0100-600 (VDE 0100-600):2017-06, Tabelle 6.1.',
      ),
    ).toBeTruthy()
    expect(screen.getByText('Innerhalb des Grenzwerts, höchstens 1,916 Ω.')).toBeTruthy()
    expect(screen.getByText('B 16 A, 30 mA, 2 von 7 eingetragen, 1 Wert außerhalb')).toBeTruthy()

    // A figure that does not read is not taken.
    await user.type(screen.getByLabelText('Auslösezeit tΔ in ms'), 'schnell')
    expect(screen.getByText('Eine Zahl, etwa 0,85.')).toBeTruthy()
    await user.clear(screen.getByLabelText('Auslösezeit tΔ in ms'))
    await user.type(screen.getByLabelText('Auslösezeit tΔ in ms'), '23')

    await user.click(screen.getByRole('button', { name: 'Weiter zu F2' }))
    expect(await screen.findByText('Messen, Stromkreis 2 von 2')).toBeTruthy()
    expect(screen.getByText('Licht Flur')).toBeTruthy()
    // Nothing of F1 on the next circuit, and a limit of its own.
    expect(screen.getByLabelText('Isolationswiderstand Riso in MΩ')).toHaveProperty('value', '')
    expect(screen.getByText('≤ 3,066 Ω')).toBeTruthy()

    // Back to F1, and what was typed there is there.
    await user.click(screen.getByRole('button', { name: 'Zu F1' }))
    expect(await screen.findByText('Messen, Stromkreis 1 von 2')).toBeTruthy()
    expect(screen.getByLabelText('Isolationswiderstand Riso in MΩ')).toHaveProperty('value', '0,85')

    await user.click(screen.getByRole('button', { name: 'Weiter zu F2' }))
    await user.click(await screen.findByRole('button', { name: 'Zur Übersicht' }))

    // The overview knows how far everything is.
    await screen.findByRole('list', { name: 'Abschnitte' })
    expect(row('Prüfung').textContent).toContain('vollständig')
    expect(row('Erproben').textContent).toContain('vollständig')
    expect(row('Messen').textContent).toContain('1 von 2, 1 Wert außerhalb')
    expect(row('Ergebnis').textContent).toContain('noch nichts eingetragen')
    expect(screen.getByText('Alles gespeichert.')).toBeTruthy()
    expect(screen.getByText('Ergebnis fehlt.')).toBeTruthy()

    // The section is called "Ergebnis" as well; the list is the one to choose in.
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Ergebnis' }),
      'Mängel festgestellt',
    )

    expect(screen.getByText('Nicht gespeicherte Änderungen.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Unterschreiben' })).toHaveProperty('disabled', true)
    expect(screen.getByText('Erst speichern, dann unterschreiben.')).toBeTruthy()

    // A new installation names the interval to its first recurring
    // inspection before it is signed (#814).
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText('Prüffrist bis zur ersten Wiederholungsprüfung fehlt.')
    expect(screen.getByRole('button', { name: 'Unterschreiben' })).toHaveProperty('disabled', true)
    await user.type(
      screen.getByLabelText('Prüffrist bis zur ersten Wiederholungsprüfung in Mon.'),
      '48',
    )
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText(
      'Das Protokoll ist vollständig. Mit der Unterschrift wird es festgeschrieben.',
    )
    expect(row('Ergebnis').textContent).toContain('eingetragen')

    await user.click(screen.getByRole('button', { name: 'Unterschreiben' }))

    // The name of the tester is there already.
    expect(screen.getByLabelText('Name')).toHaveProperty('value', 'Paul Prüfer')
    signOn(screen.getByRole('img', { name: 'Unterschriftsfeld' }))
    await user.click(screen.getByRole('button', { name: 'Unterschreiben' }))

    // Signed on the device, fixed, before any server has heard of it.
    expect(
      await screen.findByRole('img', { name: 'Unterschrift des Prüfers, Paul Prüfer' }),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
    expect(screen.queryByLabelText('Prüfer')).toBeNull()
    expect(server.operations()).toEqual([])

    // The network comes back.
    await client.synchronise()
    server.offline = false
    await client.synchronise()

    const sent = server.operations()

    // Created, saved on leaving each of the four steps that changed something
    // and twice with "Speichern", then signed; a step left unchanged sends nothing.
    expect(sent.map((operation) => `${operation.entity} ${operation.kind}`)).toEqual([
      'form_records create',
      ...Array.from({ length: 7 }, () => 'form_records update'),
    ])

    const signed = Object.fromEntries(
      (sent.at(-1)?.patches ?? []).map((patch) => [patch.field, patch.to]),
    )
    const values = readFormValues(signed['values'])

    expect(signed['status']).toBe('signed')
    expect(values?.['tester_signature']).toMatchObject({ name: 'Paul Prüfer' })
    expect(values?.['next_inspection_months']).toBe(48_000)
    expect(values?.['circuits']).toEqual([
      {
        circuitId: 'k-1',
        circuit: {
          designation: 'F1',
          consumer: 'Steckdosen Küche',
          tripCharacteristic: 'b',
          ratedCurrentMilli: 16_000,
          ratedResidualCurrentMilli: 30,
        },
        values: { insulation_resistance: 850, loop_impedance: 780, rcd_trip_time: 23_000 },
      },
      {
        circuitId: 'k-2',
        circuit: {
          designation: 'F2',
          consumer: 'Licht Flur',
          tripCharacteristic: 'b',
          ratedCurrentMilli: 10_000,
          ratedResidualCurrentMilli: 30,
        },
        values: {},
      },
    ])
  })

  it('measures a recurring inspection by the minimum of each way and says the day of the next one (#301)', async () => {
    const user = userEvent.setup()

    await mount('/auftraege/j-1')
    server.offline = true
    await user.click(
      await screen.findByRole('button', {
        name: 'Prüfprotokoll Wiederholungsprüfung nach DIN VDE 0105-100 anlegen',
      }),
    )
    await screen.findByRole('list', { name: 'Abschnitte' })
    expect(
      screen.getByText('Wiederholungsprüfung nach DIN VDE 0105-100, Zählerschrank'),
    ).toBeTruthy()

    await user.click(row('Messen'))
    // 1000 Ω and 300 Ω per volt of 230 V, without and with loads connected.
    expect(await screen.findByText('≥ 0,230 MΩ')).toBeTruthy()
    expect(screen.getByText('≥ 0,069 MΩ')).toBeTruthy()

    await user.type(
      screen.getByLabelText('Isolationswiderstand Riso ohne Verbraucher in MΩ'),
      '0,2',
    )
    expect(
      screen.getByText(
        /^Außerhalb des Grenzwerts, mindestens 0,230 MΩ\. Quelle: DGUV Information 203-072:2021-04, Tabelle 11/,
      ),
    ).toBeTruthy()
    expect(screen.getByText(/1 Wert außerhalb$/)).toBeTruthy()
    // A damp circuit has its own minimum, 500 Ω per volt without loads (#1022).
    await user.selectOptions(screen.getByLabelText('Umgebung'), 'feucht')
    expect(screen.getByText(/^Innerhalb des Grenzwerts, mindestens 0,115 MΩ\./)).toBeTruthy()
    expect(screen.queryByText(/Wert außerhalb/)).toBeNull()
    await user.type(
      screen.getByLabelText('Isolationswiderstand Riso mit Verbrauchern in MΩ'),
      '0,2',
    )
    // Damp as well: 150 Ω per volt with loads, 34,5 kΩ held to 0,035 MΩ.
    expect(screen.getByText(/^Innerhalb des Grenzwerts, mindestens 0,035 MΩ\./)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Weiter zu F2' }))
    await user.click(await screen.findByRole('button', { name: 'Zur Übersicht' }))

    const performedOn = (screen.getByLabelText('Tag der Prüfung') as HTMLInputElement).value
    const due = inspectionDueAfter(performedOn as IsoDate, 48_000) ?? ''

    expect(screen.queryByText(/^Nächste Prüfung bis zum/)).toBeNull()
    await user.type(
      await screen.findByLabelText('Prüffrist bis zur nächsten Prüfung in Mon.'),
      '48',
    )
    expect(
      screen.getByText(
        `Nächste Prüfung bis zum ${due.slice(8, 10)}.${due.slice(5, 7)}.${due.slice(0, 4)}.`,
      ),
    ).toBeTruthy()
  })

  it('judges the insulation of a recurring inspection in an IT system at 50 Ω per volt (#1022)', async () => {
    const user = userEvent.setup()

    await mount('/auftraege/j-1')
    server.offline = true
    await user.click(
      await screen.findByRole('button', {
        name: 'Prüfprotokoll Wiederholungsprüfung nach DIN VDE 0105-100 anlegen',
      }),
    )
    await screen.findByRole('list', { name: 'Abschnitte' })
    await user.click(row('Prüfung'))
    await user.selectOptions(await screen.findByLabelText('Netzform'), 'IT')
    await user.click(screen.getByRole('button', { name: 'Zur Übersicht' }))
    // The step is saved when it is left, and the overview comes after (#1079).
    await screen.findByRole('list', { name: 'Abschnitte' })

    // 0,020 MΩ is far under the 0,230 MΩ of a TN system and holds in an IT system.
    await user.click(row('Messen'))
    await user.type(
      await screen.findByLabelText('Isolationswiderstand Riso ohne Verbraucher in MΩ'),
      '0,02',
    )
    expect(screen.getByText(/^Innerhalb des Grenzwerts, mindestens 0,012 MΩ\./)).toBeTruthy()
    expect(screen.queryByText(/Wert außerhalb/)).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Weiter zu F2' }))
    await user.click(await screen.findByRole('button', { name: 'Zur Übersicht' }))
    await screen.findByRole('list', { name: 'Abschnitte' })
    expect(row('Messen').textContent).not.toContain('außerhalb')
  })

  it('shows a signed recurring inspection judged in the environment and earthing system it names (#1022)', async () => {
    server.put('form_records', {
      id: 'p-signed',
      definitionKey: 'vde-0105-100',
      definitionVersion: 2,
      installationId: 'i-1',
      jobId: 'j-1',
      performedOn: '2026-11-20',
      status: 'signed',
      values: JSON.stringify({
        tester: 'Paul Prüfer',
        earthing_system: 'it',
        circuits: [
          {
            circuitId: 'k-1',
            circuit: {
              designation: 'F1',
              consumer: 'Steckdosen Küche',
              tripCharacteristic: 'b',
              ratedCurrentMilli: 16_000,
              ratedResidualCurrentMilli: 30,
            },
            values: { environment: 'damp', insulation_with_loads: 20 },
          },
        ],
      }),
    })
    await mount('/auftraege/j-1/pruefprotokolle/p-signed')

    // 50 Ω per volt in an IT system, at 230 V 11,5 kΩ, held to 0,012 MΩ.
    expect(await screen.findByText(/^Innerhalb des Grenzwerts, mindestens 0,012 MΩ\./)).toBeTruthy()
    expect(screen.queryByText(/Wert außerhalb/)).toBeNull()
  })

  it('judges the tripping current of a wallbox by the rated residual current the protocol names (#1075)', async () => {
    const user = userEvent.setup()

    server.put('form_records', {
      id: 'p-wallbox',
      definitionKey: 'vde-0100-722',
      definitionVersion: 2,
      installationId: 'i-1',
      jobId: 'j-1',
      performedOn: '2026-11-20',
      status: 'draft',
      values: JSON.stringify({ rcd_rated_residual_current: '10', rcd_trip_current: 8000 }),
    })
    await mount('/auftraege/j-1/pruefprotokolle/p-wallbox')
    await screen.findByRole('list', { name: 'Abschnitte' })
    await user.click(row('Messen'))

    // 8 mA lie between half and all of 10 mA, and under half of 30 mA.
    expect(await screen.findByText('Innerhalb des Grenzwerts, über 5,0 bis 10,0 mA.')).toBeTruthy()
  })

  it('shows a signed protocol of a wallbox judged by the rated residual current it names (#1075)', async () => {
    server.put('form_records', {
      id: 'p-wallbox-signed',
      definitionKey: 'vde-0100-722',
      definitionVersion: 2,
      installationId: 'i-1',
      jobId: 'j-1',
      performedOn: '2026-11-20',
      status: 'signed',
      values: JSON.stringify({ rcd_rated_residual_current: '10', rcd_trip_current: 8000 }),
    })
    await mount('/auftraege/j-1/pruefprotokolle/p-wallbox-signed')

    expect(
      await screen.findByText(/^Innerhalb des Grenzwerts, über 5,0 bis 10,0 mA\./),
    ).toBeTruthy()
  })

  it('opens the measuring at the first circuit without a value', async () => {
    const user = userEvent.setup()

    await mount('/auftraege/j-1')
    server.offline = true
    await start(user)

    await user.click(row('Messen'))
    await user.type(await screen.findByLabelText('Isolationswiderstand Riso in MΩ'), '550')
    await user.click(screen.getByRole('button', { name: 'Weiter zu F2' }))
    await user.click(await screen.findByRole('button', { name: 'Zur Übersicht' }))

    await user.click(await screen.findByRole('button', { name: /^Messen / }))
    expect(await screen.findByText('Messen, Stromkreis 2 von 2')).toBeTruthy()
  })

  it('stays at a circuit the device could not keep, and goes on once it is saved (#1366)', async () => {
    const user = userEvent.setup()
    const { client } = await mount('/auftraege/j-1')

    await start(user)
    await user.click(row('Messen'))
    await user.type(await screen.findByLabelText('Isolationswiderstand Riso in MΩ'), '550')
    vi.spyOn(client, 'update').mockRejectedValueOnce(new Error('The disk of the device is full'))
    await user.click(screen.getByRole('button', { name: 'Weiter zu F2' }))
    await screen.findByText(
      'Auf diesem Gerät ließ sich das nicht speichern. Die Eingaben stehen noch da.',
    )
    expect(screen.getByText('Messen, Stromkreis 1 von 2')).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Isolationswiderstand Riso in MΩ').value).toBe(
      '550',
    )

    await user.click(screen.getByRole('button', { name: 'Weiter zu F2' }))
    expect(await screen.findByText('Messen, Stromkreis 2 von 2')).toBeTruthy()

    const [record] = client.list('form_records')
    const answers = readFormValues(record?.['values']) ?? {}

    expect((answers['circuits'] as readonly GroupBlock[])[0]?.values).toEqual({
      insulation_resistance: 550_000,
    })
  })

  it('keeps a value that is no figure yet, and says what the office entered there', async () => {
    const user = userEvent.setup()
    const { client } = await mount('/auftraege/j-1')

    await start(user)
    await user.click(row('Messen'))

    const input = await screen.findByLabelText<HTMLInputElement>('Isolationswiderstand Riso in MΩ')

    await user.type(input, 'x')
    await client.synchronise()

    const [record] = client.list('form_records')
    const answers = readFormValues(record?.['values']) ?? {}

    server.put('form_records', {
      ...record,
      version: Number(record?.['version']) + 1,
      values: JSON.stringify({
        ...answers,
        circuits: (answers['circuits'] as readonly GroupBlock[]).map((block, index) =>
          index === 0 ? { ...block, values: { insulation_resistance: 550_000 } } : block,
        ),
      }),
    } as RecordState)
    await act(() => client.synchronise())

    expect(input.value).toBe('x')
    expect(screen.getByText('Eine Zahl, etwa 0,85. Inzwischen ist eingetragen: 550.')).toBeTruthy()

    // It belongs to this circuit and not to the next one.
    await user.click(screen.getByRole('button', { name: 'Weiter zu F2' }))
    await screen.findByText('Messen, Stromkreis 2 von 2')
    expect(screen.getByLabelText<HTMLInputElement>('Isolationswiderstand Riso in MΩ').value).toBe(
      '',
    )
  })

  it('takes what was typed along when the screen is left by the header', async () => {
    const user = userEvent.setup()
    const { client, router } = await mount('/auftraege/j-1')

    server.offline = true
    await start(user)

    await user.click(row('Messen'))
    await user.type(await screen.findByLabelText('Isolationswiderstand Riso in MΩ'), '550')

    await router.navigate({ to: '/auftraege/$jobId', params: { jobId: 'j-1' } })

    await vi.waitFor(() => {
      const [record] = client.list('form_records')
      const blocks = readFormValues(record?.['values'])?.['circuits'] as
        readonly GroupBlock[] | undefined

      expect(blocks?.[0]?.values).toEqual({ insulation_resistance: 550_000 })
    })
  })

  it('takes it along with the day saved last where the day was emptied (#1363)', async () => {
    const user = userEvent.setup()
    const { client, router } = await mount('/auftraege/j-1')

    server.offline = true
    await start(user)

    const day = client.list('form_records')[0]?.['performedOn']
    const months = () =>
      readFormValues(client.list('form_records')[0]?.['values'])?.['next_inspection_months']

    await user.type(
      screen.getByLabelText('Prüffrist bis zur ersten Wiederholungsprüfung in Mon.'),
      '48',
    )
    fireEvent.change(screen.getByLabelText('Tag der Prüfung'), { target: { value: '' } })
    // On the screen it is said, and nothing is put into the outbox.
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(
      await screen.findByText('Der Tag des Protokolls ist kein Tag des Kalenders.'),
    ).toBeTruthy()
    expect(months()).toBeUndefined()

    await router.navigate({ to: '/auftraege/$jobId', params: { jobId: 'j-1' } })
    await vi.waitFor(() => {
      expect(months()).toBe(48_000)
    })
    expect(day).toBeTruthy()
    expect(client.list('form_records')[0]?.['performedOn']).toBe(day)
  })

  it('takes the rest along where the day saved last is none itself (#1363)', async () => {
    const user = userEvent.setup()
    const { client, router } = await mount('/auftraege/j-1')

    server.offline = true
    await start(user)

    // As the field kept half a year until now.
    const id = String(client.list('form_records')[0]?.['id'])

    await act(() => client.update('form_records', id, { performedOn: '0026-09-25' }))
    await user.type(
      screen.getByLabelText('Prüffrist bis zur ersten Wiederholungsprüfung in Mon.'),
      '48',
    )
    await router.navigate({ to: '/auftraege/$jobId', params: { jobId: 'j-1' } })
    await vi.waitFor(() => {
      expect(
        readFormValues(client.list('form_records')[0]?.['values'])?.['next_inspection_months'],
      ).toBe(48_000)
    })
    expect(client.list('form_records')[0]?.['performedOn']).toBe('0026-09-25')
  })

  it.each([
    ['saved', true],
    ['left', false],
  ])(
    'takes the day put right here along where it is %s, and nothing else (#1363)',
    async (_, saved) => {
      const user = userEvent.setup()
      const { client, router } = await mount('/auftraege/j-1')

      server.offline = true
      await start(user)
      fireEvent.change(screen.getByLabelText('Tag der Prüfung'), {
        target: { value: '2026-02-03' },
      })

      // The office enters something while the day is unsaved here, and it comes in.
      const kept = client.list('form_records')[0]
      const values = JSON.stringify({
        ...(JSON.parse(String(kept?.['values'])) as object),
        next_inspection_months: 36_000,
      })

      await act(() => client.update('form_records', String(kept?.['id']), { values }))
      await (saved
        ? user.click(screen.getByRole('button', { name: 'Speichern' }))
        : router.navigate({ to: '/auftraege/$jobId', params: { jobId: 'j-1' } }))
      await vi.waitFor(() => {
        expect(client.list('form_records')[0]?.['performedOn']).toBe('2026-02-03')
      })
      expect(
        readFormValues(client.list('form_records')[0]?.['values'])?.['next_inspection_months'],
      ).toBe(36_000)

      if (saved) {
        // The screen shows it as well, now that nothing is unsaved.
        expect(
          await screen.findByLabelText('Prüffrist bis zur ersten Wiederholungsprüfung in Mon.'),
        ).toHaveProperty('value', '36')
      }
    },
  )

  it.each([
    ['was emptied and the page is left', '', false],
    ['was left alone and the protocol is saved', null, true],
  ] as const)('keeps the day set elsewhere where it %s (#1363)', async (_, typed, saved) => {
    const user = userEvent.setup()
    const { client, router } = await mount('/auftraege/j-1')

    server.offline = true
    await start(user)
    await user.type(
      screen.getByLabelText('Prüffrist bis zur ersten Wiederholungsprüfung in Mon.'),
      '48',
    )

    // It comes in from the office while something is unsaved here.
    const id = String(client.list('form_records')[0]?.['id'])

    await act(() => client.update('form_records', id, { performedOn: '2026-01-05' }))

    if (typed !== null) {
      fireEvent.change(screen.getByLabelText('Tag der Prüfung'), { target: { value: typed } })
    }

    await (saved
      ? user.click(screen.getByRole('button', { name: 'Speichern' }))
      : router.navigate({ to: '/auftraege/$jobId', params: { jobId: 'j-1' } }))
    await vi.waitFor(() => {
      expect(
        readFormValues(client.list('form_records')[0]?.['values'])?.['next_inspection_months'],
      ).toBe(48_000)
    })
    expect(client.list('form_records')[0]?.['performedOn']).toBe('2026-01-05')
  })

  /** A draft the office has open as well, and what it saves while this screen is open. */
  async function shared(values: object) {
    server.put('form_records', {
      id: 'p-both',
      definitionKey: 'vde-0100-600',
      definitionVersion: 4,
      installationId: 'i-1',
      jobId: 'j-1',
      performedOn: '2026-09-25',
      status: 'draft',
      values: JSON.stringify(values),
    })

    const view = await mount('/auftraege/j-1/pruefprotokolle/p-both')

    await screen.findByRole('list', { name: 'Abschnitte' })

    return {
      ...view,
      user: userEvent.setup(),
      leave: () => view.router.navigate({ to: '/auftraege/$jobId', params: { jobId: 'j-1' } }),
      save: () => fireEvent.click(screen.getByRole('button', { name: 'Speichern' })),
      kept: () => readFormValues(server.row('form_records', 'p-both')?.['values']),
      office: async (change: object) => {
        const row = server.row('form_records', 'p-both') ?? {}

        server.put('form_records', {
          ...row,
          version: Number(row['version']) + 1,
          ...change,
        })
        await act(() => view.client.synchronise())
      },
    }
  }

  const months = 'Prüffrist bis zur ersten Wiederholungsprüfung in Mon.'
  const told = /^Noch nicht gespeichert, denn jemand anders hat inzwischen etwas anderes/

  it.each([
    ['saved', true],
    ['left', false],
  ])(
    'keeps the answers of the office beside those entered here where it is %s (#1366)',
    async (_, saved) => {
      const { user, office, save, leave, kept } = await shared({ tester: 'Paul Prüfer' })

      await user.type(screen.getByLabelText(months), '48')
      await office({ values: JSON.stringify({ tester: 'Paul Prüfer', instrument: 'Benning' }) })
      await (saved ? save() : leave())
      await vi.waitFor(() => {
        expect(kept()).toEqual({
          tester: 'Paul Prüfer',
          instrument: 'Benning',
          next_inspection_months: 48_000,
        })
      })
      // Changed over what the office saved, and nothing to decide.
      expect(server.operations().at(-1)?.baseVersion).toBe(2)
      expect(screen.queryByText(told)).toBeNull()
    },
  )

  it('says what the office entered for the same answer, and takes the one from here only when it is saved again (#1366)', async () => {
    const { user, office, save, kept } = await shared({ tester: 'Paul Prüfer' })

    await user.type(screen.getByLabelText(months), '48')
    fireEvent.change(screen.getByLabelText('Tag der Prüfung'), { target: { value: '2026-09-26' } })
    await office({
      values: JSON.stringify({ tester: 'Paul Prüfer', next_inspection_months: 36_000 }),
      performedOn: '2026-09-24',
    })
    save()
    expect((await screen.findByText(told)).textContent).toContain(
      'Gespeichert ist bisher: Tag der Prüfung: 24.09.2026; Prüffrist bis zur ersten Wiederholungsprüfung: 36 Mon.',
    )
    expect(server.operations()).toEqual([])

    // Changed there once more: that is said as well, before anything goes out.
    await office({
      values: JSON.stringify({ tester: 'Paul Prüfer', next_inspection_months: 24_000 }),
    })
    save()
    await screen.findByText(/Prüffrist bis zur ersten Wiederholungsprüfung: 24 Mon\.$/)
    expect(server.operations()).toEqual([])

    save()
    await vi.waitFor(() => {
      expect(kept()).toEqual({ tester: 'Paul Prüfer', next_inspection_months: 48_000 })
    })
    expect(server.row('form_records', 'p-both')?.['performedOn']).toBe('2026-09-26')
    // Decided here, so it goes out over what the office saved and is no conflict.
    expect(server.operations().at(-1)?.baseVersion).toBe(3)
    await vi.waitFor(() => {
      expect(screen.queryByText(told)).toBeNull()
    })
  })

  it('says nothing any more once what was typed is taken back, and asks anew about the same answer later (#1366)', async () => {
    const { user, office, save } = await shared({})
    const enters = (thousandths: number) =>
      office({ values: JSON.stringify({ next_inspection_months: thousandths }) })
    const stands = (value: string) =>
      vi.waitFor(() => {
        expect(screen.getByLabelText(months)).toHaveProperty('value', value)
      })

    await user.type(screen.getByLabelText(months), '48')
    await enters(36_000)
    save()
    await screen.findByText(told)

    // The answer of the office stands, and with it nothing is unsaved here.
    await user.clear(screen.getByLabelText(months))
    await stands('36')
    expect(screen.queryByText(told)).toBeNull()

    await enters(24_000)
    await stands('24')
    await user.clear(screen.getByLabelText(months))
    await user.type(screen.getByLabelText(months), '48')
    await enters(36_000)
    save()
    await screen.findByText(told)
    expect(server.operations()).toEqual([])
  })

  it('says nothing any more where the office came to the same answer (#1366)', async () => {
    const { user, office, save } = await shared({})

    await user.type(screen.getByLabelText(months), '48')
    await office({ values: JSON.stringify({ next_inspection_months: 36_000 }) })
    save()
    await screen.findByText(told)
    await office({ values: JSON.stringify({ next_inspection_months: 48_000 }) })
    expect(screen.getByText(told)).toBeTruthy()
    save()
    await vi.waitFor(() => {
      expect(screen.queryByText(told)).toBeNull()
    })
    expect(server.operations()).toEqual([])
  })

  it.each([
    [
      'answer',
      { values: JSON.stringify({ instrument: 'Benning', next_inspection_months: 36_000 }) },
      // The day and the other answer go ahead, beside what the office entered.
      {
        values: { instrument: 'Benning', next_inspection_months: 36_000, defects: 'Keine' },
        performedOn: '2026-09-26',
      },
      // Changed here is the one answer alone: the instrument of the office among
      // them would take back what the office puts right in it later (#1367).
      {
        field: 'values',
        from: { instrument: 'Benning', defects: 'Keine' },
        to: { instrument: 'Benning', next_inspection_months: 48_000, defects: 'Keine' },
      },
    ],
    [
      'day',
      { performedOn: '2026-09-24' },
      { values: { next_inspection_months: 48_000, defects: 'Keine' } },
      { field: 'performedOn', from: '2026-09-25', to: '2026-09-26' },
    ],
  ])(
    'sends the same %s, changed on both sides, by itself and as changed from what stood here where it is left (#1366)',
    async (_, change, agreed, contested) => {
      const { client, user, office, leave } = await shared({})
      const read = (field: string, value: unknown) =>
        field === 'values' ? readFormValues(value) : value
      const waits: number[] = []

      await user.type(screen.getByLabelText(months), '48')
      await user.type(screen.getByLabelText('Mängel'), 'Keine')
      fireEvent.change(screen.getByLabelText('Tag der Prüfung'), {
        target: { value: '2026-09-26' },
      })
      await office(change)
      client.subscribe(() => waits.push(client.status().pending))
      await leave()
      await vi.waitFor(() => {
        expect(server.operations()).toHaveLength(2)
      })
      // Kept in one: a page closed in between would lose what is to be decided.
      expect(waits).toContain(2)
      expect(waits).not.toContain(1)

      const [first, second] = server.operations()

      expect(
        Object.fromEntries((first?.patches ?? []).map(({ field, to }) => [field, read(field, to)])),
      ).toEqual(agreed)
      // The server compares it with what the office saved, and keeps both.
      expect(second?.baseVersion).toBeNull()
      expect(
        second?.patches.map(({ field, from, to }) => ({
          field,
          from: read(field, from),
          to: read(field, to),
        })),
      ).toEqual([contested])
    },
  )

  it('leaves over what the save on its way puts down, and not over what the screen still shows (#1366)', async () => {
    const { client, save, leave, kept } = await shared({ tester: 'Paul Prüfer' })
    const enter = (label: string, value: string) => {
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    }
    const update = client.update.bind(client)
    let written: () => void = () => {}
    const slow = new Promise<void>((resolve) => {
      written = resolve
    })

    // The store of the device is busy as the first is written.
    vi.spyOn(client, 'update').mockImplementationOnce(async (...change) => {
      await slow

      return update(...change)
    })
    enter(months, '48')
    enter('Tag der Prüfung', '2026-09-26')
    save()
    enter(months, '36')
    enter('Mängel', 'Keine')
    await leave()
    written()
    await vi.waitFor(() => {
      expect(server.operations()).toHaveLength(2)
    })

    const [first, second] = server.operations()
    const text = first?.patches.find((patch) => patch.field === 'values')?.to

    expect(second?.baseVersion).not.toBeNull()
    expect(second?.patches.map(({ field, from }) => [field, from])).toEqual([['values', text]])
    expect(kept()).toEqual({
      tester: 'Paul Prüfer',
      next_inspection_months: 36_000,
      defects: 'Keine',
    })
  })

  it('says so where the device could not keep it, and saves it the next time (#1366)', async () => {
    const { client, save, kept } = await shared({ tester: 'Paul Prüfer' })

    vi.spyOn(client, 'update').mockRejectedValueOnce(new Error('The disk of the device is full'))
    fireEvent.change(screen.getByLabelText('Mängel'), { target: { value: 'Keine' } })
    save()
    expect(
      await screen.findByText(
        'Auf diesem Gerät ließ sich das nicht speichern. Die Eingaben stehen noch da.',
      ),
    ).toBeTruthy()

    save()
    await vi.waitFor(() => {
      expect(kept()).toEqual({ tester: 'Paul Prüfer', defects: 'Keine' })
    })
  })

  it('signs for the day that stands in the protocol, so that the server never closes it with the one of the office (#1366)', async () => {
    const checks = [
      ...['basic_protection', 'protective_devices', 'conductors', 'identification'],
      ...['fire_protection', 'documentation', 'rcd_test_button', 'switchgear'],
    ]
    const { user, client, office, router, leave } = await shared({
      tester: 'Paul Prüfer',
      occasion: 'new',
      earthing_system: 'tn_s',
      ...Object.fromEntries(checks.map((key) => [key, 'ok'])),
      verdict: 'passed',
      next_inspection_months: 48_000,
    })

    fireEvent.change(screen.getByLabelText('Tag der Prüfung'), { target: { value: '2026-09-26' } })
    await office({ performedOn: '2026-09-24' })
    server.offline = true
    await leave()
    await vi.waitFor(() => {
      expect(client.get('form_records', 'p-both')?.['performedOn']).toBe('2026-09-26')
    })
    await router.navigate({
      to: '/auftraege/$jobId/pruefprotokolle/$recordId',
      params: { jobId: 'j-1', recordId: 'p-both' },
    })
    await user.click(await screen.findByRole('button', { name: 'Unterschreiben' }))
    signOn(screen.getByRole('img', { name: 'Unterschriftsfeld' }))
    await user.click(screen.getByRole('button', { name: 'Unterschreiben' }))
    await screen.findByRole('img', { name: 'Unterschrift des Prüfers, Paul Prüfer' })
    server.offline = false
    await client.synchronise()

    const signed = server.operations().at(-1)

    expect(signed?.baseVersion).toBeNull()
    expect(signed?.patches).toContainEqual({ field: 'status', from: 'draft', to: 'signed' })
    // Not changed by the signature, and said all the same: the server compares it with its own.
    expect(signed?.patches).toContainEqual({
      field: 'performedOn',
      from: '2026-09-26',
      to: '2026-09-26',
    })
  })
})

describe('a protocol with a conflict nobody has decided (#1367)', () => {
  const waits = /^Für dieses Protokoll wart/
  const lost = 'Nach der Unterschrift lässt sich die Fassung vom Gerät nicht mehr übernehmen.'
  const about = (recordId: string, id = `k-${recordId}`) => ({
    id,
    entity: 'form_records',
    recordId,
    reason: 'changed_elsewhere',
    fields: ['values'],
    wanted: {},
    seen: {},
    found: {},
    recordedAt: '2026-09-25T07:30:00.000Z',
  })
  const open = async (status: string, ...conflicts: readonly object[]) => {
    server.put('form_records', {
      id: 'p-open',
      definitionKey: 'vde-0100-600',
      definitionVersion: 4,
      installationId: 'i-1',
      jobId: 'j-1',
      performedOn: '2026-09-25',
      status,
      values: JSON.stringify({ tester: 'Paul Prüfer' }),
    })
    server.conflicts = () => Promise.resolve(conflicts as never)

    const { client } = await mount('/auftraege/j-1/pruefprotokolle/p-open')

    await screen.findByRole('heading', { level: 1, name: 'Prüfprotokoll' })

    return client
  }

  it('says so over every step, with the way there, until it is decided', async () => {
    const client = await open('draft', about('p-open'))

    expect(screen.getByText(waits).textContent).toBe(
      'Für dieses Protokoll wartet ein Konflikt auf eine Entscheidung.',
    )
    expect(screen.getByText(lost)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Zum Konflikt' }).getAttribute('href')).toBe(
      '/konflikte',
    )
    await userEvent.setup().click(row('Besichtigen'))
    await screen.findByLabelText(/^Basisschutz/)
    expect(screen.getByText(waits)).toBeTruthy()

    server.conflicts = () => Promise.resolve([])
    await act(() => client.synchronise())
    expect(screen.queryByText(waits)).toBeNull()
  })

  it('warns of no signature where there is no version to take over any more (#1398)', async () => {
    const nothing = { ...about('p-open', 'k-1'), fields: ['applianceFacts'] }
    const gone = { ...about('p-open', 'k-2'), reason: 'record_missing' }
    const client = await open('draft', nothing, gone)

    expect(screen.getByText(waits)).toBeTruthy()
    expect(screen.queryByText(lost)).toBeNull()

    server.conflicts = () => Promise.resolve([nothing, gone, about('p-open', 'k-3')] as never)
    await act(() => client.synchronise())
    expect(screen.getByText(lost)).toBeTruthy()
  })

  it('counts more than one, and not those about anything else', async () => {
    await open('draft', about('p-open', 'k-1'), about('p-open', 'k-2'), about('p-other'))

    expect(screen.getByText(waits).textContent).toBe(
      'Für dieses Protokoll warten 2 Konflikte auf eine Entscheidung.',
    )
  })

  it('says nothing of a conflict about another protocol', async () => {
    await open('draft', about('p-other'), { ...about('p-open'), entity: 'documents' })

    expect(screen.queryByText(waits)).toBeNull()
  })

  it('speaks of the signature only while it is still to come', async () => {
    await open('signed', about('p-open'))

    expect(screen.getByText(waits)).toBeTruthy()
    expect(screen.queryByText(lost)).toBeNull()
  })
})

describe('the commissioning protocol after VDE-AR-N 4105 on site (#304)', () => {
  const title = 'Inbetriebsetzungsprotokoll nach VDE-AR-N 4105 anlegen'

  it('is offered at a PV system and not at a meter cabinet', async () => {
    await mount('/auftraege/j-1')
    await screen.findByRole('button', {
      name: 'Prüfprotokoll Erstprüfung nach DIN VDE 0100-600 anlegen',
    })

    expect(screen.queryByRole('button', { name: title })).toBeNull()
  })

  it.each([
    ['just typed over a whole one', '2026-09-25', '0026-09-25', '2026-09-25'],
    ['just typed', undefined, '0026-09-25', undefined],
    ['saved so by an earlier version', '0026-09-25', null, undefined],
  ] as const)(
    'takes the other answers along where a day among them is one by half, %s (#1363)',
    async (_, before, typed, left) => {
      const user = userEvent.setup()
      const { client, router } = await mount('/auftraege/j-2')
      const kept = () => readFormValues(client.list('form_records')[0]?.['values']) ?? {}

      server.offline = true
      await user.click(await screen.findByRole('button', { name: title }))
      await screen.findByRole('list', { name: 'Abschnitte' })

      if (before !== undefined) {
        await act(() =>
          client.update('form_records', String(client.list('form_records')[0]?.['id']), {
            values: JSON.stringify({ ...kept(), grid_parallel_on: before }),
          }),
        )
      }

      if (typed !== null) {
        fireEvent.change(screen.getByLabelText('Erster Netzparallelbetrieb'), {
          target: { value: typed },
        })
      }

      await user.selectOptions(screen.getByLabelText('Errichtet, eingewiesen und übergeben'), 'ja')

      const answers = Object.keys(kept()).length

      await router.navigate({ to: '/auftraege/$jobId', params: { jobId: 'j-2' } })
      await vi.waitFor(() => {
        expect(Object.values(kept())).toContain(true)
      })
      expect(kept()['grid_parallel_on']).toBe(left)
      // One more than before, less the day that was none.
      expect(Object.keys(kept())).toHaveLength(answers + (before === '0026-09-25' ? 0 : 1))
    },
  )

  it.each([
    ['left', 'put right', '2026-02-03', '2026-02-03', '2026-09-25'],
    ['left', 'as it was', '2026-02-03', '2026-02-03', undefined],
    ['left with its day emptied', 'put right', '', null, '2026-09-25'],
    ['saved', 'put right', '2026-02-03', '2026-02-03', '2026-09-25'],
  ] as const)(
    'keeps what the office entered where only the day is changed here and it is %s, the half day %s (#1363)',
    async (how, _, typed, sent, right) => {
      const user = userEvent.setup()
      const { client, router } = await mount('/auftraege/j-2')
      const kept = () => client.list('form_records')[0]
      const answers = () => readFormValues(kept()?.['values']) ?? {}
      const enter = (values: object) =>
        act(() =>
          client.update('form_records', String(kept()?.['id']), {
            values: JSON.stringify({ ...answers(), ...values }),
          }),
        )

      server.offline = true
      await user.click(await screen.findByRole('button', { name: title }))
      await screen.findByRole('list', { name: 'Abschnitte' })
      await enter({ grid_parallel_on: '0026-09-25' })

      const day = kept()?.['performedOn']

      fireEvent.change(screen.getByLabelText('Tag der Inbetriebsetzung'), {
        target: { value: typed },
      })
      // The office saves while the day is unsaved here, and it comes in.
      await enter({ installer_registration: 'E-4711', ...(right && { grid_parallel_on: right }) })

      const update = vi.spyOn(client, 'update')

      if (how === 'saved') {
        await user.click(screen.getByRole('button', { name: 'Speichern' }))
      } else {
        await router.navigate({ to: '/auftraege/$jobId', params: { jobId: 'j-2' } })
      }

      if (sent === null) {
        // Nothing to wait for: the page is left, and the day stays.
        await screen.findByRole('button', { name: title })
      }

      await vi.waitFor(() => {
        expect(kept()?.['performedOn']).toBe(sent ?? day)
      })
      expect(answers()['installer_registration']).toBe('E-4711')
      // The answers go out only where one of them had to be left out.
      expect(update.mock.calls.map(([, , changes]) => Object.keys(changes))).toEqual(
        sent === null ? [] : [[...(right ? [] : ['values']), 'performedOn']],
      )
      expect(answers()['grid_parallel_on']).toBe(right)
    },
  )

  it('is not signed under a day an earlier version saved by half (#1363)', async () => {
    const user = userEvent.setup()
    const { client } = await mount('/auftraege/j-2')
    const sentence = 'Der Tag des Protokolls ist kein Tag des Kalenders.'
    const sign = () => screen.getByRole<HTMLButtonElement>('button', { name: /^Unterschreiben/ })

    server.offline = true
    await user.click(await screen.findByRole('button', { name: title }))
    await screen.findByRole('list', { name: 'Abschnitte' })
    expect(screen.queryByText(sentence)).toBeNull()

    const id = String(client.list('form_records')[0]?.['id'])

    await act(() => client.update('form_records', id, { performedOn: '0026-09-25' }))
    // Among what is missing before it is signed: the server would refuse the whole transmission.
    expect(await screen.findByText(sentence)).toBeTruthy()
    expect(sign().disabled).toBe(true)

    await act(() => client.update('form_records', id, { performedOn: '2026-09-25' }))
    await vi.waitFor(() => {
      expect(screen.queryByText(sentence)).toBeNull()
    })
  })

  it('sends nothing beside an answer an earlier version saved by half, nor is it signed with one (#1363)', async () => {
    const user = userEvent.setup()
    const { client, router } = await mount('/auftraege/j-2')
    const sentence = 'Erster Netzparallelbetrieb: ein Tag des Kalenders.'
    const kept = () => client.list('form_records')[0]

    server.offline = true
    await user.click(await screen.findByRole('button', { name: title }))
    await screen.findByRole('list', { name: 'Abschnitte' })
    await act(() =>
      client.update('form_records', String(kept()?.['id']), {
        values: JSON.stringify({
          ...readFormValues(kept()?.['values']),
          grid_parallel_on: '0026-09-25',
        }),
      }),
    )
    // Among what is missing before it is signed.
    expect(await screen.findByText(sentence)).toBeTruthy()
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: /^Unterschreiben/ }).disabled,
    ).toBe(true)

    const day = kept()?.['performedOn']

    fireEvent.change(screen.getByLabelText('Tag der Inbetriebsetzung'), {
      target: { value: '2026-02-03' },
    })
    expect(screen.queryByText(sentence)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText(sentence)).toBeTruthy()
    expect(kept()?.['performedOn']).toBe(day)

    // Leaving, the day goes, and with it the answers without the half one.
    await router.navigate({ to: '/auftraege/$jobId', params: { jobId: 'j-2' } })
    await vi.waitFor(() => {
      expect(kept()?.['performedOn']).toBe('2026-02-03')
    })
    expect(readFormValues(kept()?.['values'])).not.toHaveProperty('grid_parallel_on')
  })

  it('starts from the customer and the PV structure, and is signed by operator and business', async () => {
    const user = userEvent.setup()
    const { client } = await mount('/auftraege/j-2')

    server.offline = true
    await user.click(await screen.findByRole('button', { name: title }))
    await screen.findByRole('list', { name: 'Abschnitte' })
    expect(screen.getByRole('heading', { name: 'Inbetriebsetzung', level: 1 })).toBeTruthy()
    expect(screen.getByText('Protokoll nach VDE-AR-N 4105, PV-Anlage Dach')).toBeTruthy()
    expect(screen.getByLabelText('Tag der Inbetriebsetzung')).toBeTruthy()

    await user.click(row('Anlage'))
    expect(await screen.findByLabelText('Anlagenbetreiber')).toHaveProperty(
      'value',
      'Familie Sonne\nSonnenweg 1, 68535 Edingen-Neckarhausen',
    )
    expect(screen.getByLabelText('Wechselrichter')).toHaveProperty(
      'value',
      'WR 1, SMA Sunny Tripower 8.0, Seriennummer 3001234567, 8 kW',
    )
    expect(screen.getByLabelText('Speicher')).toHaveProperty(
      'value',
      'Speicher Keller, BYD HVS 7.7, Seriennummer B-77-1',
    )
    expect(screen.getByLabelText('Zählernummer')).toHaveProperty('value', '1EMH0012345678')
    expect(screen.getByLabelText('Maximale Scheinleistung SAmax in kVA')).toHaveProperty(
      'value',
      '8',
    )
    expect(screen.getByLabelText('Modulleistung in kWp')).toHaveProperty('value', '0,86')

    await user.type(
      screen.getByLabelText('Eintragung im Installateurverzeichnis'),
      'E-4711, Netze BW',
    )
    await user.selectOptions(screen.getByLabelText('Aufbau wie angemeldet'), 'ja')
    await user.click(screen.getByRole('button', { name: 'Weiter zu Messung und Schutz' }))

    await user.selectOptions(await screen.findByLabelText('Abrechnungsmessung geprüft'), 'ja')
    await user.type(screen.getByLabelText('Begrenzung der Einspeisung in %'), '70')
    expect(
      screen.getByText(/^Außerhalb des Grenzwerts, höchstens 60 %\. Quelle: § 9 Abs\. 2/),
    ).toBeTruthy()
    await user.clear(screen.getByLabelText('Begrenzung der Einspeisung in %'))
    await user.type(screen.getByLabelText('Begrenzung der Einspeisung in %'), '60')
    await user.selectOptions(
      screen.getByLabelText('Parametersatz der Erzeugungseinheiten'),
      'Kein Anschluss an das Mittelspannungsnetz',
    )
    await user.click(screen.getByRole('button', { name: 'Weiter zu Symmetrie' }))

    await user.selectOptions(
      await screen.findByLabelText('Eingehalten durch'),
      'Drehstromgenerator oder dreiphasigen Umrichter',
    )
    await user.click(screen.getByRole('button', { name: 'Weiter zu Blindleistung' }))
    await user.selectOptions(
      await screen.findByLabelText('Eingestellt'),
      'Q(U), Standardkennlinie belassen',
    )
    await user.click(screen.getByRole('button', { name: 'Zur Übersicht' }))

    await screen.findByRole('list', { name: 'Abschnitte' })
    // The signatures come in the step of signing, so neither is missing before it.
    expect(screen.queryByText('Unterschrift des Anlagenbetreibers fehlt.')).toBeNull()
    fireEvent.change(screen.getByLabelText('Erster Netzparallelbetrieb'), {
      target: { value: '2026-11-04' },
    })
    await user.selectOptions(screen.getByLabelText('Errichtet, eingewiesen und übergeben'), 'ja')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText(
      'Das Protokoll ist vollständig. Mit den Unterschriften wird es festgeschrieben.',
    )

    await user.click(screen.getByRole('button', { name: 'Unterschreiben' }))
    expect(
      screen.getByText(/^Mit den Unterschriften bestätigen Sie die Inbetriebsetzung/),
    ).toBeTruthy()

    // The operator first, named from the protocol, then the business.
    const [operator, business] = screen.getAllByLabelText('Name')

    expect(operator).toHaveProperty('value', 'Familie Sonne')
    expect(business).toHaveProperty('value', '')
    await user.type(business as HTMLElement, 'Paul Prüfer')

    const [operatorPad, businessPad] = screen.getAllByRole('img', { name: 'Unterschriftsfeld' })

    signOn(operatorPad as Element)
    await user.click(screen.getByRole('button', { name: 'Unterschreiben' }))
    expect(
      screen.getByText('Bitte im Feld „Unterschrift des Elektrofachbetriebs“ unterschreiben.'),
    ).toBeTruthy()

    signOn(businessPad as Element)
    await user.click(screen.getByRole('button', { name: 'Unterschreiben' }))
    expect(
      await screen.findByRole('img', {
        name: 'Unterschrift des Anlagenbetreibers, Familie Sonne',
      }),
    ).toBeTruthy()
    expect(
      screen.getByRole('img', { name: 'Unterschrift des Elektrofachbetriebs, Paul Prüfer' }),
    ).toBeTruthy()

    await client.synchronise()
    server.offline = false
    await client.synchronise()

    const sent = server.operations()
    const signed = Object.fromEntries(
      (sent.at(-1)?.patches ?? []).map((patch) => [patch.field, patch.to]),
    )
    const values = readFormValues(signed['values'])

    expect(signed['status']).toBe('signed')
    expect(values).toMatchObject({
      operator: 'Familie Sonne\nSonnenweg 1, 68535 Edingen-Neckarhausen',
      meter: '1EMH0012345678',
      apparent_power: 8000,
      active_power: 8000,
      module_power: 860,
      feed_in_limit: 60_000,
      grid_parallel_on: '2026-11-04',
      operator_signature: { name: 'Familie Sonne' },
      installer_signature: { name: 'Paul Prüfer' },
    })
  })
})

describe('the test of the DC side of a PV system on site (#305)', () => {
  it('measures string by string out of the PV structure, with the minimum of the standard', async () => {
    const user = userEvent.setup()
    const { client } = await mount('/auftraege/j-2')

    server.offline = true
    await user.click(
      await screen.findByRole('button', {
        name: 'Prüfprotokoll Gleichstromseite nach DIN EN IEC 62446-1 anlegen',
      }),
    )
    await screen.findByRole('list', { name: 'Abschnitte' })
    expect(row('Messen').textContent).toContain('0 von 1')

    await user.click(row('Messen'))
    expect(await screen.findByText('Messen, String 1 von 1')).toBeTruthy()
    expect(screen.getByText('WR 1, 2 Module, 0,86 kWp')).toBeTruthy()

    await user.type(screen.getByLabelText('Isolationswiderstand Riso in MΩ'), '0,8')
    expect(
      screen.getByText(
        'Außerhalb des Grenzwerts, mindestens 1,00 MΩ. Quelle: DIN EN IEC 62446-1 (VDE 0126-23-1):2019-04, Tabelle 2 (PV-Generatoren bis 10 kWp), Systemspannung ab 120 V.',
      ),
    ).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Zur Übersicht' }))
    await screen.findByRole('list', { name: 'Abschnitte' })

    await client.synchronise()
    server.offline = false
    await client.synchronise()

    const saved = Object.fromEntries(
      (server.operations().at(-1)?.patches ?? []).map((patch) => [patch.field, patch.to]),
    )

    expect(readFormValues(saved['values'])?.['strings']).toEqual([
      {
        circuitId: 'st-1',
        circuit: {
          designation: 'String 1',
          consumer: 'WR 1, 2 Module, 0,86 kWp',
          tripCharacteristic: null,
          ratedCurrentMilli: null,
          ratedResidualCurrentMilli: null,
        },
        values: { insulation_resistance: 800 },
      },
    ])
  })
})
