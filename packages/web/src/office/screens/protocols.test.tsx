import 'fake-indexeddb/auto'

import { readFormValues, type RecordState } from '@opengewerk/domain'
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
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'

import { SyncClient } from '../../sync/client.js'
import { InstallationScreen } from './installations.js'
import { ProtocolScreen } from './protocols.js'

/**
 * #79 in the office: a signed protocol found at its installation, read with
 * its verdicts and printed, and the next test started with it as template.
 */

let server: TestServer
let counter = 0

const kitchen = {
  designation: 'F1',
  consumer: 'Steckdosen Küche',
  tripCharacteristic: 'b',
  ratedCurrentMilli: 16_000,
  ratedResidualCurrentMilli: 30,
}

/** The protocol of the last test, as the site signed it. */
const signed = {
  tester: 'Paul Prüfer',
  instrument: 'Benning IT 130',
  occasion: 'new',
  earthing_system: 'tn_s',
  nominal_voltage: 230_000,
  basic_protection: 'ok',
  protective_devices: 'ok',
  conductors: 'ok',
  identification: 'ok',
  fire_protection: 'ok',
  documentation: 'ok',
  rcd_test_button: 'ok',
  switchgear: 'ok',
  verdict: 'defects',
  defects: 'Isolationswiderstand F1 zu gering.',
  circuits: [
    {
      circuitId: 'k-1',
      circuit: kitchen,
      values: { insulation_resistance: 850, loop_impedance: 780, remark: 'Feuchte Dose' },
    },
  ],
  tester_signature: {
    name: 'Paul Prüfer',
    path: 'M100,300L240,120L400,280',
    signedAt: '2026-09-24T10:00:00.000Z',
  },
}

const rows: Readonly<Record<string, RecordState[]>> = {
  customers: [{ id: 'c-1', kind: 'private', name: 'Familie Berg' }],
  sites: [{ id: 's-1', customerId: 'c-1', designation: 'Einfamilienhaus' }],
  installations: [
    { id: 'i-1', siteId: 's-1', kind: 'meter_cabinet', designation: 'Zählerschrank' },
  ],
  distribution_boards: [
    { id: 'b-1', installationId: 'i-1', kind: 'main_distribution', designation: 'HV', position: 0 },
  ],
  circuits: [
    {
      id: 'k-1',
      distributionBoardId: 'b-1',
      boardSectionId: null,
      designation: 'F1',
      consumer: 'Steckdosen Küche',
      tripCharacteristic: 'b',
      ratedCurrentMilli: 16_000,
      ratedResidualCurrentMilli: 30,
      position: 0,
    },
    {
      id: 'k-3',
      distributionBoardId: 'b-1',
      boardSectionId: null,
      designation: 'F3',
      consumer: 'Wallbox',
      tripCharacteristic: 'c',
      ratedCurrentMilli: 32_000,
      ratedResidualCurrentMilli: 30,
      position: 1,
    },
  ],
  form_records: [
    {
      id: 'p-1',
      definitionKey: 'vde-0100-600',
      definitionVersion: 1,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-09-24',
      status: 'signed',
      values: JSON.stringify(signed),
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
    store: await openLocalStore(`office-protocols${String((counter += 1))}`),
    transport: server,
    writer: server,
    deviceId: 'office',
    entities: [
      'customers',
      'sites',
      'installations',
      'jobs',
      'distribution_boards',
      'board_sections',
      'circuits',
      'equipment',
      'inverters',
      'pv_strings',
      'pv_modules',
      'form_records',
      'attachments',
      'attachment_versions',
    ],
    onSignedOut: () => {},
  })

  await client.synchronise()

  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/anlagen/$installationId',
        component: InstallationScreen,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/pruefprotokolle/$recordId',
        component: ProtocolScreen,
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

beforeEach(() => {
  server = new TestServer()
})

describe('a test protocol in the office (#79)', () => {
  it('is found at its installation and read with its verdicts, the signature and a way to print it', async () => {
    const user = userEvent.setup()

    await mount('/anlagen/i-1')

    const section = await screen.findByRole('region', { name: 'Prüfprotokolle' })

    await user.click(
      within(section).getByRole('link', {
        name: /Prüfprotokoll Erstprüfung nach DIN VDE 0100-600/,
      }),
    )
    await screen.findByRole('heading', {
      level: 1,
      name: 'Prüfprotokoll Erstprüfung nach DIN VDE 0100-600',
    })

    // Signed, so there is nothing to change and nothing to save.
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText('Benning IT 130')).toBeTruthy()
    expect(screen.getByText(/1 Wert außerhalb/)).toBeTruthy()
    // Under the table of what was measured, as the board writes it: the
    // circuit and the value, the verdict, and where the limit comes from.
    expect(
      screen.getByText(
        'F1, Isolationswiderstand Riso 0,85 MΩ: Außerhalb des Grenzwerts, mindestens 1,00 MΩ.',
      ),
    ).toBeTruthy()
    expect(
      screen.getByText(/Quelle: DIN VDE 0100-600 \(VDE 0100-600\):2017-06, Tabelle 6\.1\./),
    ).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Unterschrift des Prüfers, Paul Prüfer' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Als PDF' }).getAttribute('href')).toBe(
      '/form-records/p-1/pdf',
    )
  })

  it('starts the next test with the last as its template, keeping what carries and measuring anew', async () => {
    const user = userEvent.setup()
    const { client, router } = await mount('/anlagen/i-1')

    // One way for each form, the first inspection first.
    const [first] = await screen.findAllByRole('button', {
      name: 'Mit dem Protokoll vom 24.09.2026 als Vorlage',
    })

    await user.click(first as HTMLElement)
    await waitFor(() => {
      expect(router.state.location.pathname).not.toBe('/anlagen/i-1')
    })

    const made = server.operations().find((operation) => operation.kind === 'create')
    const fields = Object.fromEntries((made?.patches ?? []).map((patch) => [patch.field, patch.to]))

    expect(fields['status']).toBe('draft')
    expect(fields['definitionKey']).toBe('vde-0100-600')
    // What describes the installation and the test comes along; what the
    // last test found, measured and signed does not.
    expect(readFormValues(fields['values'])).toEqual({
      tester: 'Paul Prüfer',
      instrument: 'Benning IT 130',
      earthing_system: 'tn_s',
      nominal_voltage: 230_000,
      circuits: [
        { circuitId: 'k-1', circuit: kitchen, values: {} },
        {
          circuitId: 'k-3',
          circuit: {
            designation: 'F3',
            consumer: 'Wallbox',
            tripCharacteristic: 'c',
            ratedCurrentMilli: 32_000,
            ratedResidualCurrentMilli: 30,
          },
          values: {},
        },
      ],
    })

    // The new one is a draft that can be written here.
    expect(await screen.findByRole('button', { name: 'Speichern' })).toBeTruthy()
    expect(screen.getByLabelText('Prüfer')).toHaveProperty('value', 'Paul Prüfer')
    expect(client.list('form_records')).toHaveLength(2)
  })

  it('starts a recurring inspection from the first, keeping what both forms take over (#301)', async () => {
    const user = userEvent.setup()

    // A draft after it is a test nobody has vouched for yet, and no template.
    server.put('form_records', {
      id: 'p-5',
      definitionKey: 'vde-0105-100',
      definitionVersion: 1,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-10-20',
      status: 'draft',
      values: '{}',
    })

    const { router } = await mount('/anlagen/i-1')

    await user.click(
      await screen.findByRole('button', {
        name: 'Prüfprotokoll Wiederholungsprüfung nach DIN VDE 0105-100 anlegen',
      }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).not.toBe('/anlagen/i-1')
    })

    const blank = server.operations().find((operation) => operation.kind === 'create')
    const blankFields = Object.fromEntries(
      (blank?.patches ?? []).map((patch) => [patch.field, patch.to]),
    )

    expect(blankFields['definitionKey']).toBe('vde-0105-100')
    expect(Object.keys(readFormValues(blankFields['values']) ?? {})).toEqual(['circuits'])

    router.history.push('/anlagen/i-1')

    const templates = await screen.findAllByRole('button', {
      name: 'Mit dem Protokoll vom 24.09.2026 als Vorlage',
    })

    await user.click(templates[1] as HTMLElement)
    await waitFor(() => {
      expect(server.operations().filter((operation) => operation.kind === 'create')).toHaveLength(2)
    })

    const made = server.operations().filter((operation) => operation.kind === 'create')[1]
    const fields = Object.fromEntries((made?.patches ?? []).map((patch) => [patch.field, patch.to]))

    expect(fields['definitionKey']).toBe('vde-0105-100')
    expect(fields['definitionVersion']).toBe(3)
    // What describes the installation and the test, and nothing the first
    // inspection alone knows, such as its occasion.
    expect(readFormValues(fields['values'])).toEqual({
      tester: 'Paul Prüfer',
      instrument: 'Benning IT 130',
      earthing_system: 'tn_s',
      nominal_voltage: 230_000,
      circuits: [
        { circuitId: 'k-1', circuit: kitchen, values: {} },
        {
          circuitId: 'k-3',
          circuit: {
            designation: 'F3',
            consumer: 'Wallbox',
            tripCharacteristic: 'c',
            ratedCurrentMilli: 32_000,
            ratedResidualCurrentMilli: 30,
          },
          values: {},
        },
      ],
    })
  })

  it('judges each circuit of a recurring inspection in the environment its block names (#1022)', async () => {
    server.put('form_records', {
      id: 'p-12',
      definitionKey: 'vde-0105-100',
      definitionVersion: 2,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-11-20',
      status: 'draft',
      values: JSON.stringify({
        tester: 'Paul Prüfer',
        earthing_system: 'tn_s',
        circuits: [
          {
            circuitId: 'k-1',
            circuit: kitchen,
            values: { environment: 'damp', insulation_without_loads: 120 },
          },
          {
            circuitId: 'k-3',
            circuit: {
              designation: 'F3',
              consumer: 'Wallbox',
              tripCharacteristic: 'c',
              ratedCurrentMilli: 32_000,
              ratedResidualCurrentMilli: 30,
            },
            values: { environment: 'dry', insulation_without_loads: 120 },
          },
        ],
      }),
    })
    await mount('/pruefprotokolle/p-12')

    // 0,120 MΩ holds in the damp kitchen, 500 Ω per volt, and not on the dry F3.
    const measured = await screen.findByRole('table', { name: 'Stromkreise' })

    expect(within(measured).getAllByText('1 Wert außerhalb')).toHaveLength(1)
    // Green in the kitchen, red on F3, as the board colours them.
    const [kitchenCell, wallboxCell] = within(measured).getAllByText('0,120')

    expect(kitchenCell?.className).toContain('text-done')
    expect(wallboxCell?.className).toContain('text-conflict')
    expect(
      screen.getByText(
        'F3, Isolationswiderstand Riso ohne Verbraucher 0,120 MΩ: Außerhalb des Grenzwerts, mindestens 0,230 MΩ.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/^F1, Isolationswiderstand/)).toBeNull()

    // The row opened to its inputs judges in the same environment.
    await userEvent
      .setup()
      .click(within(measured).getByRole('button', { name: /^F1 Steckdosen Küche/ }))
    expect(screen.getByText(/^Innerhalb des Grenzwerts, mindestens 0,115 MΩ\./)).toBeTruthy()
  })

  it('judges a recurring inspection in the earthing system of its head (#1022)', async () => {
    server.put('form_records', {
      id: 'p-13',
      definitionKey: 'vde-0105-100',
      definitionVersion: 2,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-11-20',
      status: 'draft',
      values: JSON.stringify({
        tester: 'Paul Prüfer',
        earthing_system: 'it',
        circuits: [
          { circuitId: 'k-1', circuit: kitchen, values: { insulation_without_loads: 20 } },
        ],
      }),
    })
    await mount('/pruefprotokolle/p-13')

    // 50 Ω per volt in an IT system: 0,020 MΩ holds, where a TN system asked 0,230 MΩ.
    const measured = await screen.findByRole('table', { name: 'Stromkreise' })

    expect(within(measured).queryByText('1 Wert außerhalb')).toBeNull()
    expect(within(measured).getByText('0,020').className).toContain('text-done')
    expect(screen.queryByText(/^F1, Isolationswiderstand/)).toBeNull()
  })

  it.each(['draft', 'signed'])(
    'judges the tripping current of a wallbox by the rated residual current the protocol names, %s (#1075)',
    async (status) => {
      server.put('form_records', {
        id: `p-wallbox-${status}`,
        definitionKey: 'vde-0100-722',
        definitionVersion: 2,
        installationId: 'i-1',
        jobId: null,
        performedOn: '2026-11-20',
        status,
        values: JSON.stringify({ rcd_rated_residual_current: '10', rcd_trip_current: 8000 }),
      })
      await mount(`/pruefprotokolle/p-wallbox-${status}`)

      // 8 mA lie between half and all of 10 mA, and under half of 30 mA.
      expect(
        await screen.findByText(/^Innerhalb des Grenzwerts, über 5,0 bis 10,0 mA\./),
      ).toBeTruthy()
    },
  )

  it('says under the interval of a recurring inspection the day of the next one (#301)', async () => {
    server.put('form_records', {
      id: 'p-9',
      definitionKey: 'vde-0105-100',
      definitionVersion: 1,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-10-05',
      status: 'signed',
      values: JSON.stringify({
        tester: 'Paul Prüfer',
        verdict: 'passed',
        next_inspection_months: 48_000,
        circuits: [
          { circuitId: 'k-1', circuit: kitchen, values: { insulation_without_loads: 180 } },
        ],
      }),
    })
    await mount('/pruefprotokolle/p-9')

    await screen.findByRole('heading', {
      level: 1,
      name: 'Prüfprotokoll Wiederholungsprüfung nach DIN VDE 0105-100',
    })
    expect(screen.getByText('48 Mon.')).toBeTruthy()
    expect(screen.getByText('Nächste Prüfung bis zum 05.10.2030.')).toBeTruthy()
    // The two ways of measuring the insulation keep apart in the heads of the table.
    expect(
      screen.getByRole('columnheader', { name: 'Isolationswiderstand Riso ohne Verbraucher' })
        .textContent,
    ).toMatch(/^Riso ohne Verbraucher MΩ/)
    expect(
      screen.getByRole('columnheader', { name: 'Isolationswiderstand Riso mit Verbrauchern' })
        .textContent,
    ).toMatch(/^Riso mit Verbrauchern MΩ/)
    expect(
      screen.getByText(
        'F1, Isolationswiderstand Riso ohne Verbraucher 0,180 MΩ: Außerhalb des Grenzwerts, mindestens 0,230 MΩ.',
      ),
    ).toBeTruthy()
  })

  it('says under the interval of a first inspection after an extension that the last deadline stands (#814)', async () => {
    server.put('form_records', {
      id: 'p-10',
      definitionKey: 'vde-0100-600',
      definitionVersion: 3,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-11-02',
      status: 'signed',
      values: JSON.stringify({
        tester: 'Paul Prüfer',
        occasion: 'extension',
        verdict: 'passed',
        circuits: [],
      }),
    })
    await mount('/pruefprotokolle/p-10')

    await screen.findByRole('heading', {
      level: 1,
      name: 'Prüfprotokoll Erstprüfung nach DIN VDE 0100-600',
    })
    expect(
      screen.getByText(
        'Nach einer Erweiterung oder Änderung bleibt die Frist der letzten Prüfung der Anlage stehen.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/^Nächste Prüfung bis zum/)).toBeNull()
  })

  it('says under the interval of a first inspection after a change that its day holds where it is sooner (#822)', async () => {
    server.put('form_records', {
      id: 'p-11',
      definitionKey: 'vde-0100-600',
      definitionVersion: 3,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-11-02',
      status: 'signed',
      values: JSON.stringify({
        tester: 'Paul Prüfer',
        occasion: 'change',
        verdict: 'passed',
        circuits: [],
        next_inspection_months: 12_000,
      }),
    })
    await mount('/pruefprotokolle/p-11')

    await screen.findByRole('heading', {
      level: 1,
      name: 'Prüfprotokoll Erstprüfung nach DIN VDE 0100-600',
    })
    expect(
      screen.getByText(
        'Nächste Prüfung bis zum 02.11.2027, wenn die Frist der letzten Prüfung der Anlage nicht früher endet.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/bleibt die Frist der letzten Prüfung/)).toBeNull()
  })

  it('takes the answers of a draft as buttons and saves them from its head, as the board draws it', async () => {
    const user = userEvent.setup()

    server.put('form_records', {
      id: 'p-3',
      definitionKey: 'vde-0100-600',
      definitionVersion: 1,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-09-25',
      status: 'draft',
      values: JSON.stringify({
        tester: 'Paul Prüfer',
        basic_protection: 'ok',
        circuits: [
          {
            circuitId: 'k-1',
            circuit: kitchen,
            values: { loop_impedance: 3_410 },
          },
          {
            circuitId: 'k-3',
            circuit: {
              designation: 'F3',
              consumer: 'Wallbox',
              tripCharacteristic: 'c',
              ratedCurrentMilli: 32_000,
              ratedResidualCurrentMilli: 30,
            },
            values: {},
          },
        ],
      }),
    })

    await mount('/pruefprotokolle/p-3')

    // The day of the test as it is written, whatever the zone of the device.
    expect(await screen.findByText('25.09.2026')).toBeTruthy()
    // Its circuits are the chart's as it is, and a block from before the chart
    // knew the nominal voltage and the selective RCD is no change (#1021).
    expect(screen.queryByRole('button', { name: 'Stromkreise übernehmen' })).toBeNull()

    // A test point, its three answers, the one given pressed.
    const point = screen.getByRole('group', { name: 'Basisschutz, Schutz gegen direktes Berühren' })
    expect(
      within(point).getByRole('button', { name: 'in Ordnung' }).getAttribute('aria-pressed'),
    ).toBe('true')
    await user.click(within(point).getByRole('button', { name: 'Mangel' }))

    // What was measured, a row per circuit, the value outside its limit said
    // in the row and in words under the table.
    const measured = screen.getByRole('table', { name: 'Stromkreise' })
    expect(within(measured).getByText('1 Wert außerhalb')).toBeTruthy()
    expect(within(measured).getByText('noch nichts eingetragen')).toBeTruthy()
    expect(
      screen.getByText(
        'F1, Schleifenimpedanz Zs 3,41 Ω: Außerhalb des Grenzwerts, höchstens 2,875 Ω.',
      ),
    ).toBeTruthy()

    // A row opens to its inputs, the remark among them.
    await user.click(within(measured).getByRole('button', { name: /F3 Wallbox/ }))
    await user.type(screen.getByLabelText('Bemerkung'), 'Noch nicht angeschlossen')

    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(server.operations().some((operation) => operation.kind === 'update')).toBe(true)
    })
    const saved = server.operations().find((operation) => operation.kind === 'update')
    const values = readFormValues(
      saved?.patches.find((patch) => patch.field === 'values')?.to ?? null,
    )
    const blocks = values?.['circuits'] as readonly { circuitId: string; values: unknown }[]

    expect(values?.['basic_protection']).toBe('defect')
    expect(blocks.map((block) => [block.circuitId, block.values])).toEqual([
      ['k-1', { loop_impedance: 3_410 }],
      ['k-3', { remark: 'Noch nicht angeschlossen' }],
    ])
  })

  it.each(['draft', 'signed'])(
    'says of a conflict about it, and what a signature would decide while it is a %s one (#1367)',
    async (status) => {
      server.put('form_records', {
        id: 'p-3',
        definitionKey: 'vde-0100-600',
        definitionVersion: 1,
        installationId: 'i-1',
        jobId: null,
        performedOn: '2026-09-25',
        status,
        values: JSON.stringify({ tester: 'Paul Prüfer' }),
      })
      server.conflicts = () =>
        Promise.resolve([
          {
            id: 'k-1',
            entity: 'form_records',
            recordId: 'p-3',
            reason: 'changed_elsewhere',
            fields: ['values'],
          },
        ] as never)

      await mount('/pruefprotokolle/p-3')

      const link = await screen.findByRole('link', { name: 'Zum Konflikt' })

      expect(link.getAttribute('href')).toBe('/konflikte')
      expect(screen.getByText(/^Für dieses Protokoll/).textContent).toBe(
        'Für dieses Protokoll wartet ein Konflikt auf eine Entscheidung.' +
          (status === 'draft'
            ? ' Nach der Unterschrift lässt sich die Fassung vom Gerät nicht mehr übernehmen.'
            : ''),
      )
    },
  )

  it('keeps a day out of the outbox that is none, and says so (#1363)', async () => {
    const user = userEvent.setup()

    server.put('form_records', {
      id: 'p-3',
      definitionKey: 'vde-0100-600',
      definitionVersion: 1,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-09-25',
      status: 'draft',
      values: JSON.stringify({ tester: 'Paul Prüfer' }),
    })

    await mount('/pruefprotokolle/p-3')

    const day = await screen.findByLabelText('Tag der Prüfung')

    const none = 'Der Tag des Protokolls ist kein Tag des Kalenders.'

    for (const typed of ['', '0026-09-25']) {
      fireEvent.change(day, { target: { value: typed } })
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      expect(await screen.findByText(none)).toBeTruthy()

      // Nothing to save takes the sentence away, so that the next day says its own.
      fireEvent.change(day, { target: { value: '2026-09-25' } })
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await waitFor(() => {
        expect(screen.queryByText(none)).toBeNull()
      })
    }

    expect(server.operations()).toEqual([])

    fireEvent.change(day, { target: { value: '2026-09-26' } })
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(server.operations().flatMap((operation) => operation.patches)).toMatchObject([
        { field: 'performedOn', to: '2026-09-26' },
      ])
    })
  })

  it('keeps what the site entered meanwhile, and says it where that is the same answer (#1366)', async () => {
    const user = userEvent.setup()
    const block = (values: object) => ({ circuitId: 'k-1', circuit: kitchen, values })
    const draft = {
      id: 'p-4',
      definitionKey: 'vde-0100-600',
      definitionVersion: 1,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-09-25',
      status: 'draft',
      values: JSON.stringify({ tester: 'Paul Prüfer', circuits: [block({})] }),
    }

    server.put('form_records', draft)

    const { client } = await mount('/pruefprotokolle/p-4')

    await user.click(await screen.findByRole('button', { name: /F1 Steckdosen Küche/ }))
    await user.type(screen.getByLabelText('Bemerkung'), 'Feuchte Dose')

    // The site measures the same circuit, and enters a remark of its own.
    server.put('form_records', {
      ...draft,
      version: 2,
      values: JSON.stringify({
        tester: 'Paul Prüfer',
        circuits: [block({ loop_impedance: 780, remark: 'Dose getauscht' })],
      }),
    })
    await act(() => client.synchronise())
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(
      await screen.findByText(
        /Gespeichert ist bisher: F1 Steckdosen Küche, Bemerkung: Dose getauscht$/,
      ),
    ).toBeTruthy()
    expect(server.operations()).toEqual([])

    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(readFormValues(server.row('form_records', 'p-4')?.['values'])?.['circuits']).toEqual([
        block({ loop_impedance: 780, remark: 'Feuchte Dose' }),
      ])
    })
  })

  it('says what the circuit is protected by over there, where both took it over anew (#1366)', async () => {
    const user = userEvent.setup()
    const block = (amperes: number) => ({
      circuitId: 'k-1',
      circuit: { ...kitchen, ratedCurrentMilli: amperes * 1000 },
      values: {},
    })
    const values = (amperes: number) =>
      JSON.stringify({ tester: 'Paul Prüfer', circuits: [block(amperes)] })
    const draft = {
      id: 'p-6',
      definitionKey: 'vde-0100-600',
      definitionVersion: 1,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-09-25',
      status: 'draft',
      values: values(10),
    }
    const kept = () => {
      const stands = readFormValues(server.row('form_records', 'p-6')?.['values'])

      return (stands?.['circuits'] as readonly { circuit: object }[])[0]?.circuit
    }

    server.put('form_records', draft)

    const { client } = await mount('/pruefprotokolle/p-6')

    // By the chart of this device it is 16 A.
    await user.click(await screen.findByRole('button', { name: 'Stromkreise übernehmen' }))
    server.put('form_records', { ...draft, version: 2, values: values(6) })
    await act(() => client.synchronise())
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(
      await screen.findByText(
        /Gespeichert ist bisher: Stromkreis F1 Steckdosen Küche, B 6 A, 30 mA$/,
      ),
    ).toBeTruthy()
    expect(server.operations()).toEqual([])

    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(kept()).toEqual(kitchen)
    })
  })

  it('is saved as put together over what stood there, whatever comes in as somebody saves', async () => {
    const values = (more: object = {}) => JSON.stringify({ tester: 'Paul Prüfer', ...more })

    server.put('form_records', {
      id: 'p-5',
      definitionKey: 'vde-0100-600',
      definitionVersion: 1,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-09-25',
      status: 'draft',
      values: values(),
    })

    const { client } = await mount('/pruefprotokolle/p-5')

    fireEvent.change(await screen.findByLabelText('Tag der Prüfung'), {
      target: { value: '2026-09-26' },
    })
    fireEvent.change(screen.getByLabelText('Prüfer'), { target: { value: 'Paula Prüfer' } })
    server.offline = true
    void client.update('form_records', 'p-5', {
      performedOn: '2026-09-27',
      values: values({ instrument: 'Fluke' }),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(client.status().pending).toBe(2)
    })
    server.offline = false
    await act(() => client.synchronise())

    const saved = server.sent.flat().at(-1)

    expect(saved?.baseVersion).toBeNull()
    expect(saved?.patches).toEqual([
      { field: 'values', from: values(), to: values({ tester: 'Paula Prüfer' }) },
      { field: 'performedOn', from: '2026-09-25', to: '2026-09-26' },
    ])
  })

  it('offers a draft the circuits the chart has gained since it was started', async () => {
    const user = userEvent.setup()

    server.put('form_records', {
      id: 'p-2',
      definitionKey: 'vde-0100-600',
      definitionVersion: 1,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-09-25',
      status: 'draft',
      values: JSON.stringify({
        tester: 'Paul Prüfer',
        circuits: [
          { circuitId: 'k-1', circuit: kitchen, values: { insulation_resistance: 1_500 } },
        ],
      }),
    })

    await mount('/pruefprotokolle/p-2')

    expect(screen.queryByText('F3 Wallbox')).toBeNull()

    await user.click(await screen.findByRole('button', { name: 'Stromkreise übernehmen' }))

    // The Wallbox has a block now, and what was measured on F1 stays.
    expect(screen.getByText('F3 Wallbox')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Stromkreise übernehmen' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    // The click writes the operation a moment later (opengewerk#972).
    await waitFor(() => {
      expect(server.operations().some((operation) => operation.kind === 'update')).toBe(true)
    })
    const saved = server.operations().find((operation) => operation.kind === 'update')
    const values = readFormValues(
      saved?.patches.find((patch) => patch.field === 'values')?.to ?? null,
    )
    const blocks = values?.['circuits'] as readonly { circuitId: string; values: unknown }[]

    expect(blocks.map((block) => [block.circuitId, block.values])).toEqual([
      ['k-1', { insulation_resistance: 1_500 }],
      ['k-3', {}],
    ])
  })

  it('lays the blocks out in the order of the chart, on the board first and then field by field', async () => {
    const user = userEvent.setup()
    const board = (part: Record<string, unknown>) => ({
      distributionBoardId: 'b-1',
      consumer: null,
      tripCharacteristic: 'b',
      ratedCurrentMilli: 16_000,
      ratedResidualCurrentMilli: 30,
      ...part,
    })

    // Two fields whose circuits share their places: sorted by place alone
    // they would come out F5, F7, F6, F8.
    server.put('board_sections', {
      id: 'f-2',
      distributionBoardId: 'b-1',
      designation: 'Feld 2',
      position: 1,
    })
    server.put('board_sections', {
      id: 'f-1',
      distributionBoardId: 'b-1',
      designation: 'Feld 1',
      position: 0,
    })
    server.put(
      'circuits',
      board({ id: 'k-7', boardSectionId: 'f-2', designation: 'F7', position: 0 }),
    )
    server.put(
      'circuits',
      board({ id: 'k-5', boardSectionId: 'f-1', designation: 'F5', position: 0 }),
    )
    server.put(
      'circuits',
      board({ id: 'k-8', boardSectionId: 'f-2', designation: 'F8', position: 1 }),
    )
    server.put(
      'circuits',
      board({ id: 'k-6', boardSectionId: 'f-1', designation: 'F6', position: 1 }),
    )

    await mount('/anlagen/i-1')
    await user.click(
      await screen.findByRole('button', {
        name: 'Prüfprotokoll Erstprüfung nach DIN VDE 0100-600 anlegen',
      }),
    )

    // The click writes the operation a moment later (opengewerk#972).
    await waitFor(() => {
      expect(server.operations().some((operation) => operation.kind === 'create')).toBe(true)
    })
    const made = server.operations().find((operation) => operation.kind === 'create')
    const values = readFormValues(
      made?.patches.find((patch) => patch.field === 'values')?.to ?? null,
    )
    const blocks = values?.['circuits'] as readonly { circuitId: string }[]

    expect(blocks.map((block) => block.circuitId)).toEqual([
      'k-1',
      'k-3',
      'k-5',
      'k-6',
      'k-7',
      'k-8',
    ])
  })
})

describe('the commissioning protocol after VDE-AR-N 4105 in the office (#304)', () => {
  it('is offered at a PV system without the last test as its template, and started from the structure', async () => {
    const user = userEvent.setup()

    // A PV system with an inverter, tested once.
    server.put('installations', {
      id: 'i-2',
      siteId: 's-1',
      kind: 'pv_system',
      designation: 'PV-Anlage Dach',
    })
    server.put('inverters', {
      id: 'w-1',
      installationId: 'i-2',
      designation: 'WR 1',
      manufacturer: 'SMA',
      model: 'Sunny Tripower 8.0',
      serialNumber: '3001234567',
      ratedPowerW: 8000,
      position: 0,
    })
    server.put('form_records', {
      id: 'p-2',
      definitionKey: 'vde-0100-600',
      definitionVersion: 1,
      installationId: 'i-2',
      jobId: null,
      performedOn: '2026-09-24',
      status: 'signed',
      values: JSON.stringify(signed),
    })
    await mount('/anlagen/i-2')

    const section = await screen.findByRole('region', { name: 'Prüfprotokolle' })

    // The three tests take over from the last one, the DC side among them (#305); a
    // commissioning has nothing to take.
    expect(
      within(section).getAllByRole('button', {
        name: 'Mit dem Protokoll vom 24.09.2026 als Vorlage',
      }),
    ).toHaveLength(3)
    await user.click(
      within(section).getByRole('button', {
        name: 'Inbetriebsetzungsprotokoll nach VDE-AR-N 4105 anlegen',
      }),
    )
    await screen.findByRole('heading', {
      level: 1,
      name: 'Inbetriebsetzungsprotokoll nach VDE-AR-N 4105',
    })

    expect(
      screen.getByText(
        'Unterschrieben wird auf der Baustelle, vom Anlagenbetreiber und vom Elektrofachbetrieb. Danach ändert sich an diesem Protokoll nichts mehr.',
      ),
    ).toBeTruthy()
    expect(screen.getByLabelText('Tag der Inbetriebsetzung')).toBeTruthy()
    expect(screen.getByLabelText('Anlagenbetreiber')).toHaveProperty('value', 'Familie Berg')
    expect(screen.getByLabelText('Maximale Scheinleistung SAmax in kVA')).toHaveProperty(
      'value',
      '8',
    )
    expect(screen.getByLabelText('Erster Netzparallelbetrieb')).toHaveProperty('type', 'date')
  })

  it('started at a battery, takes the structure of the PV system it belongs to', async () => {
    const user = userEvent.setup()

    server.put('installations', {
      id: 'i-2',
      siteId: 's-1',
      kind: 'pv_system',
      designation: 'PV-Anlage Dach',
    })
    server.put('installations', {
      id: 'i-3',
      siteId: 's-1',
      kind: 'battery',
      designation: 'Speicher Keller',
      manufacturer: 'BYD',
      model: 'HVS 7.7',
      serialNumber: 'B-77-1',
      pvSystemId: 'i-2',
    })
    server.put('inverters', {
      id: 'w-1',
      installationId: 'i-2',
      designation: 'WR 1',
      manufacturer: 'SMA',
      model: 'Sunny Tripower 8.0',
      serialNumber: '3001234567',
      ratedPowerW: 8000,
      position: 0,
    })
    await mount('/anlagen/i-3')

    const section = await screen.findByRole('region', { name: 'Prüfprotokolle' })

    await user.click(
      within(section).getByRole('button', {
        name: 'Inbetriebsetzungsprotokoll nach VDE-AR-N 4105 anlegen',
      }),
    )
    await screen.findByRole('heading', {
      level: 1,
      name: 'Inbetriebsetzungsprotokoll nach VDE-AR-N 4105',
    })

    expect(screen.getByLabelText('Wechselrichter')).toHaveProperty(
      'value',
      'WR 1, SMA Sunny Tripower 8.0, Seriennummer 3001234567, 8 kW',
    )
    expect(screen.getByLabelText('Speicher')).toHaveProperty(
      'value',
      'Speicher Keller, BYD HVS 7.7, Seriennummer B-77-1',
    )
    expect(screen.getByLabelText('Maximale Wirkleistung PAmax in kW')).toHaveProperty('value', '8')
  })
})

describe('an acceptance at a job alone in the office (#310)', () => {
  it('offers the files of the job as its photo and says that its day starts the warranty', async () => {
    server.put('jobs', {
      id: 'j-1',
      customerId: 'c-1',
      siteId: 's-1',
      installationId: 'i-1',
      kind: 'project',
      status: 'completed',
      number: 'AU-2026-0001',
      designation: 'Zählerschrank erneuern',
    })
    server.put('attachments', { id: 'd-1', jobId: 'j-1', title: 'Abdeckung' })
    server.put('attachments', { id: 'd-2', installationId: 'i-1', title: 'Typenschild' })
    // A photo is a file with a picture as its newest version (#817).
    server.put('attachment_versions', {
      id: 'v-1',
      attachmentId: 'd-1',
      fileName: 'abdeckung.jpg',
      mediaType: 'image/jpeg',
    })
    server.put('form_records', {
      id: 'a-1',
      definitionKey: 'acceptance',
      definitionVersion: 1,
      installationId: null,
      applianceId: null,
      jobId: 'j-1',
      performedOn: '2026-10-14',
      status: 'draft',
      values: JSON.stringify({ client: 'Familie Berg', building_work: true, vob_agreed: false }),
    })
    await mount('/pruefprotokolle/a-1')

    const photo = await screen.findByLabelText('Foto')
    const offered = within(photo)
      .getAllByRole('option')
      .map((option) => option.textContent)

    expect(offered).toEqual(['keines', 'Abdeckung'])
    expect(
      screen.getByText('Mit diesem Tag beginnt die Gewährleistung (§ 634a Abs. 2 BGB).'),
    ).toBeTruthy()
  })

  it('asks once more where another photo stands there by now, though it has the same title (#1366)', async () => {
    const user = userEvent.setup()
    const file = (at: number) => `0190a000-0000-7000-8000-00000000000${String(at)}`
    const draft = (photo?: string) => ({
      id: 'a-1',
      definitionKey: 'acceptance',
      definitionVersion: 1,
      installationId: null,
      applianceId: null,
      jobId: 'j-1',
      performedOn: '2026-10-14',
      status: 'draft',
      values: JSON.stringify({ client: 'Familie Berg', ...(photo && { photo }) }),
    })

    server.put('jobs', { id: 'j-1', customerId: 'c-1', siteId: 's-1', designation: 'Zähler' })

    for (const [at, title] of ['Abdeckung', 'Messung', 'Messung'].entries()) {
      server.put('attachments', { id: file(at), jobId: 'j-1', title })
      server.put('attachment_versions', {
        id: `v-${String(at)}`,
        attachmentId: file(at),
        fileName: 'foto.jpg',
        mediaType: 'image/jpeg',
      })
    }

    server.put('form_records', { ...draft(), version: 1 })

    const { client } = await mount('/pruefprotokolle/a-1')
    const elsewhere = async (photo: string, version: number) => {
      server.put('form_records', { ...draft(photo), version })
      await act(() => client.synchronise())
    }
    const save = () => user.click(screen.getByRole('button', { name: 'Speichern' }))
    const told = /^Noch nicht gespeichert.*Foto: Messung$/

    await user.selectOptions(await screen.findByLabelText('Foto'), file(0))
    await elsewhere(file(1), 2)
    await save()
    await screen.findByText(told)
    await elsewhere(file(2), 3)
    await save()
    expect(screen.getByText(told)).toBeTruthy()
    expect(server.operations()).toEqual([])

    await save()
    await waitFor(() => {
      expect(server.operations()).toHaveLength(1)
      expect(readFormValues(server.row('form_records', 'a-1')?.['values'])?.['photo']).toBe(file(0))
    })
  })

  it('keeps the circuit open that is, and what is typed there and is no figure yet', async () => {
    const user = userEvent.setup()
    const block = (circuitId: string, designation: string, values: object) => ({
      circuitId,
      circuit: { ...kitchen, designation },
      values,
    })
    const draft = (version: number, circuits: object[]) => ({
      id: 'p-5',
      definitionKey: 'vde-0100-600',
      definitionVersion: 1,
      installationId: 'i-1',
      jobId: null,
      performedOn: '2026-09-25',
      status: 'draft',
      version,
      values: JSON.stringify({ tester: 'Paul Prüfer', circuits }),
    })

    server.put('form_records', draft(1, [block('k-1', 'F1', { loop_impedance: 780 })]))

    const { client } = await mount('/pruefprotokolle/p-5')
    const comesIn = async (version: number, circuits: object[]) => {
      server.put('form_records', draft(version, circuits))
      await act(() => client.synchronise())
    }
    const impedance = () => screen.getByLabelText<HTMLInputElement>(/^Schleifenimpedanz/)

    await user.click(await screen.findByRole('button', { name: /^F1/ }))
    await user.type(impedance(), ',')
    expect(screen.getByText('Eine Zahl, etwa 0,85.')).toBeTruthy()

    // The site puts another circuit in front and measures this one anew.
    await comesIn(2, [
      block('k-9', 'F0', { loop_impedance: 500 }),
      block('k-1', 'F1', { loop_impedance: 910 }),
    ])

    expect(screen.getByRole('button', { name: /^F1/ }).getAttribute('aria-expanded')).toBe('true')
    expect(impedance().value).toBe('0,78,')
    expect(screen.getByText('Eine Zahl, etwa 0,85. Inzwischen ist eingetragen: 0,91.')).toBeTruthy()

    // What reads by now is the answer again, and moves on with what comes in.
    await user.clear(impedance())
    await user.type(impedance(), '0,91')
    expect(screen.queryByText(/Inzwischen ist eingetragen/)).toBeNull()
    await comesIn(3, [block('k-1', 'F1', { loop_impedance: 650 })])
    expect(impedance().value).toBe('0,65')
  })
})
