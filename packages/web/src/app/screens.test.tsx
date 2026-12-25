import 'fake-indexeddb/auto'

import type { Operation, OperationReceipt, RecordState, SyncConflict } from '@opengewerk/domain'
import { SyncScreen } from '@opengewerk/platform-web/office'
import { ConflictScreen } from '@opengewerk/platform-web/site'
import { RequestRefused, SyncProvider, openLocalStore } from '@opengewerk/platform-web/sync'
import type { DirectWriter, PullResult, SyncTransport } from '@opengewerk/platform-web/sync'
import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'

import { SyncClient } from '../sync/client.js'
import { InApplication } from './in-application.js'

/** A server that says yes and remembers what it was asked. */
class Quiet implements SyncTransport, DirectWriter {
  readonly sent: Operation[][] = []
  readonly patched: { entity: string; id: string; values: unknown }[] = []
  readonly resolved: string[] = []
  open: SyncConflict[] = []
  pulls: PullResult[] = []

  push(_deviceId: string, operations: readonly Operation[]) {
    this.sent.push([...operations])

    return Promise.resolve(
      operations.map((operation): OperationReceipt => ({
        operationId: operation.id,
        outcome: 'applied',
        reason: null,
        fields: [],
      })),
    )
  }

  pull(_since: number) {
    return Promise.resolve(this.pulls.shift() ?? { changes: [], cursor: 0, hasMore: false })
  }

  conflicts() {
    return Promise.resolve(this.open)
  }

  resolve(id: string) {
    this.resolved.push(id)
    this.open = this.open.filter((entry) => entry.id !== id)

    return Promise.resolve()
  }

  patch(entity: string, id: string, values: Readonly<Record<string, unknown>>) {
    this.patched.push({ entity, id, values })

    return Promise.resolve(undefined)
  }

  remove() {
    return Promise.resolve(undefined)
  }
}

let counter = 0

async function withClient(server: Quiet, rows: Record<string, RecordState[]> = {}) {
  const store = await openLocalStore(`screen${String((counter += 1))}`)

  server.pulls = [
    {
      changes: Object.entries(rows).map(([entity, entries]) => ({ entity, rows: entries })),
      cursor: 1,
      hasMore: false,
    },
  ]

  const client = await SyncClient.start({
    store,
    transport: server,
    writer: server,
    deviceId: 'device',
    entities: ['customers', 'jobs', 'documents', 'document_lines', 'form_records'],
    onSignedOut: () => {},
  })

  await client.synchronise()

  return client
}

function conflict(part: Partial<SyncConflict> = {}): SyncConflict {
  return {
    id: 'k-1',
    tenantId: 'mandant',
    operationId: 'op-1',
    entity: 'jobs',
    recordId: 'j-1',
    reason: 'changed_elsewhere',
    fields: ['designation'],
    wanted: { designation: 'Zählerwechsel' },
    seen: { designation: 'Zählertausch' },
    found: { designation: 'Zähler prüfen' },
    deviceId: 'device',
    recordedAt: new Date('2026-09-20T07:30:00Z'),
    resolvedAt: null,
    createdAt: new Date('2026-09-20T07:30:00Z'),
    updatedAt: new Date('2026-09-20T07:30:00Z'),
    ...part,
  } as SyncConflict
}

describe('the conflict screen', () => {
  let server: Quiet

  beforeEach(() => {
    server = new Quiet()
  })

  it('puts both versions beside each other, and what the device had seen', async () => {
    server.open = [conflict()]

    const client = await withClient(server, {
      jobs: [{ id: 'j-1', designation: 'Zähler prüfen', version: 2, deletedAt: null }],
    })

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    // Three columns and not two. The third is what explains the other two:
    // without it a person sees two values and no reason why anyone would have
    // typed either. Asked of the row rather than of the page, because the
    // heading says what the record is called now and that is one of the three.
    const row = within(screen.getByRole('row', { name: /Bezeichnung/ }))

    expect(row.getByText('Zählerwechsel')).toBeDefined()
    expect(row.getByText('Zähler prüfen')).toBeDefined()
    expect(row.getByText('Zählertausch')).toBeDefined()
  })

  it('says on which device a change was made in words, not by its key (#271)', async () => {
    server.open = [
      conflict(),
      conflict({
        id: 'k-2' as SyncConflict['id'],
        recordId: 'j-2',
        deviceId: '0192a7c4-1f3e-7b21-9c55-2f0d4e8a6b10',
      }),
    ]

    const client = await withClient(server, {
      jobs: [
        { id: 'j-1', designation: 'Zähler prüfen', version: 2, deletedAt: null },
        { id: 'j-2', designation: 'Zähler prüfen', version: 2, deletedAt: null },
      ],
    })

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    expect(await screen.findByText(/^Erfasst .* auf diesem Gerät\.$/)).toBeDefined()
    expect(screen.getByText(/^Erfasst .* auf einem anderen Gerät\.$/)).toBeDefined()
    expect(screen.queryByText(/0192a7c4/)).toBeNull()
  })

  it('lets the device win, and sends that as an ordinary change', async () => {
    server.open = [conflict()]

    const client = await withClient(server, {
      jobs: [{ id: 'j-1', designation: 'Zähler prüfen', version: 2, deletedAt: null }],
    })

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))

    // Deciding a conflict is not a back door. The decision leaves through the
    // outbox like any other change, so it passes the same rules and lands in
    // the same audit log. The click sends it a moment later (opengewerk#972).
    await waitFor(() => {
      expect(server.resolved).toEqual(['k-1'])
      expect(server.sent.at(-1)?.[0]?.patches).toEqual([
        { field: 'designation', from: 'Zähler prüfen', to: 'Zählerwechsel' },
      ])
    })
  })

  it('shows the answers of a protocol one by one, and takes them without those entered since (#1367)', async () => {
    const values = (answers: object) => JSON.stringify(answers)

    server.open = [
      conflict({
        entity: 'form_records',
        recordId: 'p-1',
        fields: ['values'],
        wanted: { values: values({ tester: 'Paul Prüfer', nominal_voltage: 400_000 }) },
        seen: { values: values({ tester: 'Paul Prüfer' }) },
        found: { values: values({ tester: 'Paul Prüfer', nominal_voltage: 230_000 }) },
      }),
    ]

    const now = values({ tester: 'Paul Prüfer', nominal_voltage: 230_000, defects: 'Klemme lose' })
    const client = await withClient(server, {
      form_records: [
        {
          id: 'p-1',
          definitionKey: 'vde-0100-600',
          definitionVersion: 4,
          performedOn: '2026-09-25',
          status: 'draft',
          values: now,
          version: 3,
          deletedAt: null,
        },
      ],
    })

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    const row = within(await screen.findByRole('row', { name: /Nennspannung/ }))

    expect(row.getByText('400 V')).toBeDefined()
    expect(row.getByText('230 V')).toBeDefined()
    expect(row.getByText('nicht angegeben')).toBeDefined()
    // The head of the table and the one answer: neither the text nor what stayed the same.
    expect(screen.getAllByRole('row')).toHaveLength(2)

    await userEvent.click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    await waitFor(() => {
      expect(server.resolved).toEqual(['k-1'])
      expect(server.sent.at(-1)?.[0]?.patches).toEqual([
        {
          field: 'values',
          from: now,
          to: values({ tester: 'Paul Prüfer', nominal_voltage: 400_000, defects: 'Klemme lose' }),
        },
      ])
    })
  })

  it('keeps the server version when that is what somebody decides', async () => {
    server.open = [conflict()]

    const client = await withClient(server, {
      jobs: [{ id: 'j-1', designation: 'Zähler prüfen', version: 2, deletedAt: null }],
    })

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Stand im System behalten' }))

    // Nothing sent once the decision is through, not merely before it is
    // (opengewerk#972).
    await waitFor(() => {
      expect(server.resolved).toEqual(['k-1'])
    })
    expect(server.sent).toEqual([])
  })

  /**
   * A protocol signed without a network over facts of the appliance somebody
   * put right meanwhile (#1367). Sent again it would be refused again, so the
   * card says what it is about and what to do.
   */
  it('explains a protocol signed over what the appliance is no more', async () => {
    server.open = [
      conflict({
        entity: 'form_records',
        recordId: 'p-1',
        fields: ['applianceFacts'],
        wanted: { status: 'signed', values: '{}', applianceFacts: '{"protectionClass":"I"}' },
        seen: { status: 'draft', values: '{}', applianceFacts: null },
        found: { applianceFacts: null },
      }),
    ]

    const client = await withClient(server)

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    expect(
      screen.getByText(/weil sich die Angaben des Geräts geändert haben.*Es braucht eine neue/),
    ).toBeDefined()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Verstanden' }))
    await waitFor(() => {
      expect(server.resolved).toEqual(['k-1'])
    })
    expect(server.sent).toEqual([])
    expect(server.patched).toEqual([])
  })

  /**
   * A signature refused because the report changed under it. Taken anyway it
   * would stand under a page the customer never saw, so there is nothing to
   * choose between, and a table of two fingerprints would explain nothing.
   */
  it('explains a refused signature instead of offering to push it through', async () => {
    server.open = [
      conflict({
        entity: 'document_signatures',
        recordId: 's-1',
        fields: ['contentFingerprint'],
        wanted: {
          documentId: 'd-1',
          signerName: 'Erika Berg',
          path: 'M100,300L240,120',
          contentFingerprint: 'fnv1a32:0badf00d:61',
        },
        seen: {},
        found: {},
      }),
    ]

    const client = await withClient(server)

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    expect(screen.getByRole('heading', { level: 2, name: 'Erika Berg' })).toBeDefined()
    expect(screen.getByText(/Die Unterschrift gilt nicht/)).toBeDefined()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Verstanden' }))

    // Nothing sent once the decision is through, not merely before it is
    // (opengewerk#972).
    await waitFor(() => {
      expect(server.resolved).toEqual(['k-1'])
    })
    expect(server.sent).toEqual([])
    expect(server.patched).toEqual([])
  })

  /**
   * Not a conflict, but decided on the same screen: the server refused the
   * entry outright and named it, and until somebody lets it go nothing behind
   * it leaves the device (#120).
   */
  it('shows an entry the server refused with what it wanted, and lets it go', async () => {
    const client = await withClient(server)

    server.push = (_deviceId, operations) =>
      Promise.reject(
        new RequestRefused(400, 'Unbekanntes Feld: quatsch', {
          statusCode: 400,
          message: 'Unbekanntes Feld: quatsch',
          operationId: operations[0]?.id,
        }),
      )

    await client.create('customers', { name: 'Meyer', kind: 'private' })
    await client.synchronise()

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    expect(screen.getByRole('heading', { level: 2, name: 'Meyer' })).toBeDefined()
    expect(screen.getByText('Unbekanntes Feld: quatsch')).toBeDefined()
    expect(within(screen.getByRole('row', { name: /Name/ })).getByText('Meyer')).toBeDefined()
    expect(screen.queryByText(/Nichts zu entscheiden/)).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Eintrag verwerfen' }))

    expect(client.status().pending).toBe(0)
    expect(client.list('customers')).toEqual([])
    expect(await screen.findByText(/Nichts zu entscheiden/)).toBeDefined()
  })

  /** A report the office issued while a device was still writing on it. */
  const issuedReport: Record<string, RecordState[]> = {
    documents: [
      {
        id: 'd-1',
        kind: 'time_and_material_report',
        status: 'issued',
        number: 'RB-2026-0001',
        customerId: 'c-1',
        jobId: 'j-1',
        subject: 'Zählerschrank',
        documentDate: '2026-09-21',
        version: 3,
        deletedAt: null,
      },
    ],
    document_lines: [
      {
        id: 'l-1',
        documentId: 'd-1',
        kind: 'item',
        position: 1,
        designation: 'Arbeitszeit',
        quantityMilli: 2000,
        unit: 'hour',
        unitPriceCents: 6500,
        vatRate: 'standard',
        netCents: 13000,
        version: 1,
        deletedAt: null,
      },
      {
        id: 'l-2',
        documentId: 'd-1',
        kind: 'item',
        position: 2,
        designation: 'Anfahrt',
        quantityMilli: 1000,
        unit: 'flat_rate',
        unitPriceCents: 3500,
        vatRate: 'standard',
        netCents: 3500,
        version: 1,
        deletedAt: null,
      },
    ],
  }

  function fixed(part: Partial<Omit<SyncConflict, 'id'>> & { readonly id?: string }): SyncConflict {
    return conflict({
      reason: 'record_is_fixed',
      // What the server names at an issued document: the field of the document
      // that stops the change, not one the device wrote.
      fields: ['status'],
      seen: {},
      found: {},
      ...part,
    } as Partial<SyncConflict>)
  }

  function created(entity: string) {
    return server.sent
      .flat()
      .filter((operation) => operation.kind === 'create' && operation.entity === entity)
      .map((operation) => ({
        id: operation.recordId,
        values: Object.fromEntries(operation.patches.map((patch) => [patch.field, patch.to])),
      }))
  }

  /**
   * The report written on in a cellar after the office issued it (#139).
   * "Fassung vom Gerät übernehmen" would be refused a second time, and "Stand
   * im System behalten" throws the work away. The new lines become a
   * supplement, and only they: copying the issued lines along would bill them
   * twice.
   */
  it('turns lines added to an issued report into a supplement', async () => {
    server.open = [
      fixed({
        entity: 'document_lines',
        recordId: 'l-9',
        // In the order PostgreSQL hands back the keys of a jsonb column:
        // shortest first, then by bytes.
        wanted: {
          kind: 'item',
          unit: 'hour',
          vatRate: 'standard',
          position: 3,
          documentId: 'd-1',
          designation: 'Kabel nachgezogen',
          quantityMilli: 1500,
          unitPriceCents: 6500,
        },
      }),
    ]

    const client = await withClient(server, issuedReport)

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    expect(screen.queryByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeNull()
    expect(screen.getByText(/Der Beleg ist inzwischen festgeschrieben/)).toBeDefined()

    // What the device wrote, as the document screen would show it. Not the
    // status of the document, which is the field the server names as the
    // obstacle and no row anybody could decide on.
    expect(within(screen.getByRole('row', { name: /Menge/ })).getByText('1,5')).toBeDefined()
    expect(
      within(screen.getByRole('row', { name: /Einzelpreis/ })).getByText(/65,00/),
    ).toBeDefined()
    expect(within(screen.getByRole('row', { name: /Einheit/ })).getByText('Stunden')).toBeDefined()
    expect(screen.queryByRole('row', { name: /Status/ })).toBeNull()
    expect(screen.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual([
      'Bezeichnung',
      'Menge',
      'Einheit',
      'Einzelpreis',
      'Steuersatz',
    ])

    await userEvent.click(screen.getByRole('button', { name: 'Als neuen Entwurf anlegen' }))

    expect(
      await screen.findByText(
        /Entwurf angelegt: Nachtrag zu Regiebericht RB-2026-0001: Zählerschrank\./,
      ),
    ).toBeDefined()

    await client.synchronise()

    const [head, ...others] = created('documents')

    expect(others).toEqual([])
    expect(head?.values).toMatchObject({
      kind: 'time_and_material_report',
      customerId: 'c-1',
      jobId: 'j-1',
      subject: 'Nachtrag zu Regiebericht RB-2026-0001: Zählerschrank',
    })
    // A new draft, and one the server sets about by itself: the link to the
    // issued report is in the subject, not in the chain (#129).
    expect(head?.values).not.toHaveProperty('predecessorDocumentId')
    expect(head?.values).not.toHaveProperty('status')
    expect(created('document_lines').map((line) => line.values)).toEqual([
      {
        documentId: head?.id,
        kind: 'item',
        position: 1,
        designation: 'Kabel nachgezogen',
        quantityMilli: 1500,
        unit: 'hour',
        unitPriceCents: 6500,
        vatRate: 'standard',
      },
    ])
    expect(server.resolved).toEqual(['k-1'])
  })

  /**
   * A change to what the issued document says, the head or a line it has, is
   * a different document and not a supplement. The draft is the whole of it
   * as the device wanted it, the line the device deleted left out, and every
   * conflict about the document goes into that one draft.
   */
  it.each([
    ['', { deletedAt: '2026-09-20T07:30:00.000Z' }],
    // Written before the server said that it was a deletion (#1397).
    [', also by a conflict from before', {}],
  ])('makes one draft of the whole document when the device changed it%s', async (_, wanted) => {
    server.open = [
      fixed({
        id: 'k-1',
        entity: 'documents',
        recordId: 'd-1',
        wanted: { introText: 'Wie am Telefon besprochen.' },
        seen: { introText: null },
        found: { introText: null },
      }),
      fixed({
        id: 'k-2',
        entity: 'document_lines',
        recordId: 'l-1',
        wanted: { quantityMilli: 3000 },
        seen: { quantityMilli: 2000 },
        found: { quantityMilli: 2000 },
      }),
      fixed({ id: 'k-3', entity: 'document_lines', recordId: 'l-2', wanted }),
    ]

    const client = await withClient(server, issuedReport)

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    const offered = screen.getAllByRole('button', { name: 'Als neuen Entwurf anlegen' })

    expect(offered).toHaveLength(3)

    await userEvent.click(offered[1] as HTMLElement)

    expect(await screen.findByText(/Nichts zu entscheiden/)).toBeDefined()
    expect(
      screen.getByText(/Entwurf angelegt: Geänderte Fassung von Regiebericht RB-2026-0001/),
    ).toBeDefined()

    await client.synchronise()

    const [head, ...others] = created('documents')

    expect(others).toEqual([])
    expect(head?.values).toMatchObject({
      introText: 'Wie am Telefon besprochen.',
      subject: 'Geänderte Fassung von Regiebericht RB-2026-0001: Zählerschrank',
    })
    expect(created('document_lines').map((line) => line.values)).toEqual([
      {
        documentId: head?.id,
        kind: 'item',
        position: 1,
        designation: 'Arbeitszeit',
        quantityMilli: 3000,
        unit: 'hour',
        unitPriceCents: 6500,
        vatRate: 'standard',
      },
    ])
    expect([...server.resolved].sort()).toEqual(['k-1', 'k-2', 'k-3'])
  })

  /**
   * The device sends only the half of the cash discount it changed. The draft
   * takes the other half from what the device saw, never from a pair written
   * since, so it is whole and the one the device meant (#329). Where what the
   * device saw makes no pair, the draft keeps the pair it found and says
   * that it could not take the device's; zero and zero stays no discount.
   */
  it.each<{
    readonly wanted: SyncConflict['wanted']
    readonly seen: SyncConflict['seen']
    readonly found: SyncConflict['found']
    readonly pair: Readonly<Record<string, number | null>>
    readonly said: boolean
  }>([
    {
      wanted: { cashDiscountHundredths: 300 },
      seen: { cashDiscountHundredths: 200, cashDiscountDays: 10 },
      found: { cashDiscountHundredths: 0, cashDiscountDays: 0 },
      pair: { cashDiscountHundredths: 300, cashDiscountDays: 10 },
      said: false,
    },
    {
      wanted: { cashDiscountHundredths: 300 },
      seen: { cashDiscountHundredths: 200 },
      found: { cashDiscountHundredths: 0, cashDiscountDays: 0 },
      pair: { cashDiscountHundredths: null, cashDiscountDays: null },
      said: true,
    },
    {
      // 300 beside the 0 days of no discount is no pair the server takes.
      wanted: { cashDiscountHundredths: 300 },
      seen: { cashDiscountHundredths: 0, cashDiscountDays: 0 },
      found: { cashDiscountHundredths: 0, cashDiscountDays: 0 },
      pair: { cashDiscountHundredths: null, cashDiscountDays: null },
      said: true,
    },
    {
      wanted: { cashDiscountHundredths: 0, cashDiscountDays: 0 },
      seen: { cashDiscountHundredths: 200, cashDiscountDays: 10 },
      found: { cashDiscountHundredths: 200, cashDiscountDays: 10 },
      pair: { cashDiscountHundredths: 0, cashDiscountDays: 0 },
      said: false,
    },
  ])(
    'keeps the cash discount of the draft one pair',
    async ({ wanted, seen, found, pair, said }) => {
      server.open = [
        fixed({ id: 'k-1', entity: 'documents', recordId: 'd-1', wanted, seen, found }),
      ]

      const client = await withClient(server, issuedReport)

      render(
        <InApplication>
          <SyncProvider client={client}>
            <ConflictScreen />
          </SyncProvider>
        </InApplication>,
      )

      await userEvent.click(screen.getByRole('button', { name: 'Als neuen Entwurf anlegen' }))
      expect(await screen.findByText(/Nichts zu entscheiden/)).toBeDefined()
      expect(screen.queryByText(/ließ sich nicht ganz übernehmen/) !== null).toBe(said)
      await client.synchronise()

      const [head] = created('documents')

      // A draft without a discount leaves both out.
      expect({
        cashDiscountHundredths: head?.values['cashDiscountHundredths'] ?? null,
        cashDiscountDays: head?.values['cashDiscountDays'] ?? null,
      }).toEqual(pair)
    },
  )

  /**
   * A device that saved the subject and then the discount offline sent two
   * operations, and the server keeps a conflict for each. The draft takes
   * both, the discount of the later one included (CodeRabbit on #1227).
   */
  it('takes every change to the head into the draft, in the order it was made', async () => {
    server.open = [
      fixed({
        id: 'k-2',
        operationId: 'o-2' as SyncConflict['operationId'],
        entity: 'documents',
        recordId: 'd-1',
        wanted: { cashDiscountHundredths: 300, cashDiscountDays: 10 },
        seen: { cashDiscountHundredths: 200, cashDiscountDays: 10 },
      }),
      fixed({
        id: 'k-1',
        operationId: 'o-1' as SyncConflict['operationId'],
        entity: 'documents',
        recordId: 'd-1',
        wanted: { subject: 'Zählerschrank im Keller' },
        seen: { subject: 'Zählerschrank' },
      }),
    ]

    const client = await withClient(server, issuedReport)

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    await userEvent.click(
      (
        await screen.findAllByRole('button', { name: 'Als neuen Entwurf anlegen' })
      )[0] as HTMLElement,
    )
    expect(await screen.findByText(/Nichts zu entscheiden/)).toBeDefined()
    expect(screen.queryByText(/ließ sich nicht ganz übernehmen/)).toBeNull()
    await client.synchronise()

    const [head] = created('documents')

    expect(head?.values['cashDiscountHundredths']).toBe(300)
    expect(head?.values['cashDiscountDays']).toBe(10)
    expect(String(head?.values['subject'])).toMatch(/Zählerschrank im Keller$/)
  })

  it('offers no new draft of the invoice of a period of a maintenance contract (#1037)', async () => {
    server.open = [
      fixed({
        id: 'k-1',
        entity: 'documents',
        recordId: 'd-9',
        wanted: { introText: 'Wie am Telefon besprochen.' },
        seen: { introText: 'Vielen Dank für Ihren Auftrag.' },
        // As the server puts it down: only the field that stops the change.
        found: { status: 'issued' },
      }),
    ]

    const client = await withClient(server, {
      documents: [
        {
          id: 'd-9',
          kind: 'recurring_invoice',
          status: 'issued',
          number: 'RE-2026-0241',
          customerId: 'c-1',
          maintenanceContractId: 'wv-2',
          subject: 'Wartung Elektroanlage, Juli 2020',
          introText: 'Vielen Dank für Ihren Auftrag.',
          documentDate: '2020-07-01',
          serviceFrom: '2020-07-01',
          serviceUntil: '2020-07-31',
          supplyOn: '2020-06-15',
          version: 3,
          deletedAt: null,
        },
      ],
    })

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    // As for a cancellation: it is fixed, and the state in the system stays.
    expect(
      await screen.findByText(/Das ist festgeschrieben und lässt sich nicht mehr ändern/),
    ).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Als neuen Entwurf anlegen' })).toBeNull()
    // What the device wrote stays to be seen, beside what the system holds.
    expect(screen.getByText('Wie am Telefon besprochen.')).toBeDefined()
    expect(screen.getAllByText('Vielen Dank für Ihren Auftrag.').length).toBeGreaterThan(0)
    expect(screen.queryByText('leer')).toBeNull()
  })

  it('says so plainly when there is nothing to decide', async () => {
    const client = await withClient(server)

    render(
      <InApplication>
        <SyncProvider client={client}>
          <ConflictScreen />
        </SyncProvider>
      </InApplication>,
    )

    expect(screen.getByText(/Nichts zu entscheiden/)).toBeDefined()
  })

  it('shows the office where the exchange stands, beside what is to decide (#219)', async () => {
    server.open = [conflict()]

    const client = await withClient(server, {
      jobs: [{ id: 'j-1', designation: 'Zähler prüfen', version: 2, deletedAt: null }],
    })

    render(
      <InApplication>
        <SyncProvider client={client}>
          <SyncScreen />
        </SyncProvider>
      </InApplication>,
    )

    expect(screen.getByRole('heading', { level: 1, name: 'Abgleich' })).toBeDefined()

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(state.getByText('Zuletzt abgeglichen')).toBeDefined()
    expect(state.getByText('1 Konflikt, bitte entscheiden')).toBeDefined()
    expect(screen.getByRole('region', { name: 'Zähler prüfen' })).toBeDefined()

    const pulls = server.pulls.length

    server.pulls.push({ changes: [], cursor: 2, hasMore: false })
    await userEvent.click(screen.getByRole('button', { name: 'Jetzt abgleichen' }))

    expect(server.pulls.length).toBe(pulls)
  })
})
