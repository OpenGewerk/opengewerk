import 'fake-indexeddb/auto'

import { syncRules } from '@opengewerk/platform-domain'
import type {
  Operation,
  OperationReceipt,
  RecordState,
  SyncConflict,
  SyncValue,
} from '@opengewerk/platform-domain'
import { probePolicies } from '@opengewerk/platform-domain/testing'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { InterfaceApplication, TakeApart } from '../application.js'
import { Shell } from '../components/surface.js'
import { clockTime, moment } from '../format.js'
import { SyncNote } from '../office/navigation.js'
import { SyncScreen } from '../office/sync-screen.js'
import { InProbe, probeApplication, probeRecords, probeRules } from '../probe-application.js'
import { ConflictScreen } from '../site/conflicts.js'
import { SyncClient } from './client.js'
import { SyncStatusBar } from './bar.js'
import { DecisionFrame } from './decisions.js'
import type { DirectWriter } from './client.js'
import { SyncProvider } from './provider.js'
import { type LocalStore, openLocalStore, waitingIn } from './store.js'
import type { PullResult, SyncTransport } from './transport.js'
import { RequestRefused } from './transport.js'
import { isLocked } from '../testing.js'

/**
 * What somebody decides about the exchange, in an application that belongs to
 * nobody: the words of its records, its values, the conflict no version
 * settles and its other way out all come from its value, and the decisions
 * themselves are the foundation's.
 */

/** A server that says yes and remembers what it was asked. */
class Quiet implements SyncTransport, DirectWriter {
  readonly sent: Operation[][] = []
  readonly resolved: string[] = []
  /** What was written at the route that owns a record, past the outbox. */
  readonly patched: string[] = []
  open: SyncConflict[] = []
  pulls: PullResult[] = []
  offline = false
  refuseResolve = false
  pulled = 0

  push(_deviceId: string, operations: readonly Operation[]) {
    if (this.offline) {
      return Promise.reject(new TypeError('Failed to fetch'))
    }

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
    if (this.offline) {
      return Promise.reject(new TypeError('Failed to fetch'))
    }

    this.pulled += 1

    return Promise.resolve(this.pulls.shift() ?? { changes: [], cursor: 0, hasMore: false })
  }

  conflicts() {
    return this.offline
      ? Promise.reject(new TypeError('Failed to fetch'))
      : Promise.resolve(this.open)
  }

  resolve(id: string) {
    if (this.offline || this.refuseResolve) {
      return Promise.reject(new TypeError('Failed to fetch'))
    }

    this.resolved.push(id)
    this.open = this.open.filter((entry) => entry.id !== id)

    return Promise.resolve()
  }

  patch(entity: string, id: string) {
    this.patched.push(`${entity} ${id}`)

    return Promise.resolve(undefined)
  }

  remove() {
    return Promise.resolve(undefined)
  }

  /** What went out, as entity, kind and the fields with their new values. */
  operations() {
    return this.sent.flat().map((operation) => ({
      entity: operation.entity,
      kind: operation.kind,
      values: Object.fromEntries(operation.patches.map((patch) => [patch.field, patch.to])),
    }))
  }
}

let counter = 0
let server: Quiet

/**
 * The moment of every conflict here, and the clock of the device. What a
 * screen makes of them depends on the zone of the machine, and the CI runs in
 * UTC: the expected times are written by the formatters the screens use.
 */
const recordedAt = new Date('2026-09-20T07:30:00Z')
const now = new Date('2026-10-03T08:00:00.000Z')

async function client(rows: Record<string, RecordState[]> = {}, kept?: LocalStore) {
  server.pulls.push({
    changes: Object.entries(rows).map(([entity, entries]) => ({ entity, rows: entries })),
    cursor: 1,
    hasMore: false,
  })

  const started = await SyncClient.start({
    store: kept ?? (await openLocalStore(`decisions${String((counter += 1))}`)),
    transport: server,
    writer: server,
    rules: probeRules,
    deviceId: 'device',
    entities: ['notes', 'letters', 'letter_lines', 'letter_seals'],
    onSignedOut: () => {},
  })

  await started.synchronise()

  return started
}

/**
 * A client whose store another tab keeps for a build that knows a kind more
 * (opengewerk#899): it pulls into its memory alone and says to load the page.
 */
async function outdatedClient() {
  const name = `decisions${String((counter += 1))}`

  server.pulls.push({ changes: [{ entity: 'notes', rows: [note] }], cursor: 1, hasMore: false })

  const started = await SyncClient.start({
    store: await openLocalStore(name),
    transport: server,
    writer: server,
    rules: probeRules,
    deviceId: 'device',
    entities: ['notes'],
    onSignedOut: () => {},
  })
  const newer = await openLocalStore(name)

  await newer.writeMeta('entities', 'letters,notes')
  newer.close()
  await started.synchronise()

  expect(started.status().troubleKind).toBe('outdated')

  return started
}

/** What a test changes about a conflict: its id as text, the rest as it is typed. */
type ConflictPart = Partial<Omit<SyncConflict, 'id'>> & { readonly id?: string }

function conflict(part: ConflictPart = {}): SyncConflict {
  return {
    id: 'k-1',
    tenantId: 'mandant',
    operationId: 'op-1',
    entity: 'notes',
    recordId: 'n-1',
    reason: 'changed_elsewhere',
    fields: ['text'],
    wanted: { text: 'Regal drei leeren' },
    seen: { text: 'Regal drei prüfen' },
    found: { text: 'Regal drei umräumen' },
    deviceId: 'device',
    recordedAt,
    resolvedAt: null,
    createdAt: new Date('2026-09-20T07:30:00Z'),
    updatedAt: new Date('2026-09-20T07:30:00Z'),
    ...part,
  } as SyncConflict
}

const note = { id: 'n-1', text: 'Regal drei umräumen', version: 2, deletedAt: null }
const changedSince =
  'Der Eintrag wurde geändert, seit diese Karte dasteht. Zum Löschen bitte noch einmal übernehmen.'
const sentLetter = { id: 'b-1', subject: 'Mahnung', status: 'sent', version: 3, deletedAt: null }

/** A conflict about a letter that went out, the one the other way of the probe is for. */
function aboutTheLetter(part: ConflictPart = {}): SyncConflict {
  return conflict({
    id: 'k-5',
    entity: 'letters',
    recordId: 'b-1',
    reason: 'record_is_fixed',
    fields: ['status'],
    wanted: { text: 'Mit freundlichem Gruß', status: 'sent', place: 'Lager' },
    seen: {},
    found: {},
    ...part,
  })
}

function inOffice(started: SyncClient, application?: InterfaceApplication) {
  return render(
    <InProbe application={application}>
      <Shell entry="office">
        <SyncProvider client={started}>
          <SyncScreen />
        </SyncProvider>
      </Shell>
    </InProbe>,
  )
}

function onSite(started: SyncClient, application?: InterfaceApplication) {
  return render(
    <InProbe application={application}>
      <Shell entry="site">
        <SyncProvider client={started}>
          <ConflictScreen />
        </SyncProvider>
      </Shell>
    </InProbe>,
  )
}

/** The values of a row of a table, without its head. */
function row(name: RegExp | string) {
  return within(screen.getByRole('row', { name }))
    .getAllByRole('cell')
    .map((cell) => cell.textContent)
}

function refusing(status: number, message: string) {
  server.push = (_deviceId, operations) =>
    Promise.reject(
      new RequestRefused(status, message, {
        statusCode: status,
        message,
        operationId: operations[0]?.id,
      }),
    )
}

beforeEach(() => {
  server = new Quiet()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a conflict in the office', () => {
  it('puts both versions beside what the device had seen, in the words of the application', async () => {
    server.open = [conflict()]
    inOffice(await client({ notes: [note] }))

    const card = screen.getByRole('region', { name: 'Regal drei umräumen' })

    expect(within(card).getByText('Notiz')).toBeTruthy()
    expect(
      within(card).getByText('Jemand anderes hat das inzwischen geändert. Bitte neu ansehen.'),
    ).toBeTruthy()
    expect(
      within(card).getByRole('table', { name: 'Die beiden Stände von Regal drei umräumen' }),
    ).toBeTruthy()
    expect(
      within(card)
        .getAllByRole('columnheader')
        .map((head) => head.textContent),
    ).toEqual(['Feld', 'Auf dem Gerät', 'Im System', 'Das Gerät sah'])
    expect(within(card).getByRole('rowheader').textContent).toBe('Text')
    expect(row(/Text/)).toEqual(['Regal drei leeren', 'Regal drei umräumen', 'Regal drei prüfen'])
    expect(within(card).getByText(`Erfasst ${moment(recordedAt)} auf diesem Gerät.`)).toBeTruthy()
  })

  it('says a change came from another device without naming its key', async () => {
    server.open = [conflict({ deviceId: '0193a2b4-0000-7000-8000-000000000001' })]
    inOffice(await client({ notes: [note] }))

    expect(screen.getByText(`Erfasst ${moment(recordedAt)} auf einem anderen Gerät.`)).toBeTruthy()
  })

  it('writes a value as the application does, and what neither knows as it is', async () => {
    server.open = [
      conflict({
        fields: ['weightGrams', 'fragile', 'text', 'quatsch'],
        wanted: { weightGrams: 2500, fragile: true, text: null, quatsch: 7 },
        seen: { weightGrams: 2000, fragile: false },
        found: { weightGrams: 3000, fragile: false, text: 'Alt', quatsch: 'acht' },
      }),
    ]
    inOffice(await client({ notes: [note] }))

    expect(row(/Gewicht/)).toEqual(['2,5 kg', '3 kg', '2 kg'])
    expect(row(/fragile/)).toEqual(['ja', 'nein', 'nein'])
    expect(row(/Text/)).toEqual(['leer', 'Alt', 'leer'])
    // A field neither knows keeps its raw name and its raw value.
    expect(row(/quatsch/)).toEqual(['7', 'acht', 'leer'])
  })

  it('names a record neither side has by what the device wanted, and one without a name by its kind', async () => {
    server.open = [
      conflict({ id: 'k-1', recordId: 'n-9', reason: 'record_missing', fields: [] }),
      conflict({ id: 'k-2', recordId: 'n-8', fields: ['weightGrams'], wanted: { weightGrams: 1 } }),
      conflict({
        id: 'k-3',
        recordId: 'n-7',
        reason: 'record_missing',
        fields: ['shelfId'],
        wanted: { text: 'Regal vier leeren', shelfId: 's-9' },
      }),
    ]
    inOffice(await client())

    expect(screen.getByRole('region', { name: 'Regal drei leeren' })).toBeTruthy()
    expect(screen.getByText('Den Datensatz gibt es nicht mehr.')).toBeTruthy()
    // Not the record is gone there, but what a field of it names (opengewerk#1398).
    expect(
      within(screen.getByRole('region', { name: 'Regal vier leeren' })).getByText(
        'Etwas, worauf sich die Änderung bezieht, gibt es nicht mehr.',
      ),
    ).toBeTruthy()
    // Both versions all the same: only the other way shows what the device
    // wanted alone.
    expect(
      screen.getByRole('table', { name: 'Die beiden Stände von Regal drei leeren' }),
    ).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Notiz ohne Aufschrift' })).toBeTruthy()
  })

  it('shows every field the device wanted where the server names none', async () => {
    server.open = [conflict({ fields: [], wanted: { text: 'Neu', weightGrams: 1000 } })]
    inOffice(await client({ notes: [note] }))

    expect(screen.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual([
      'Text',
      'Gewicht',
    ])
  })

  it('shows what is held back with a field that collided, unless the system says the same (opengewerk#1367)', async () => {
    server.open = [
      conflict({
        fields: ['text'],
        wanted: { text: 'Regal drei leeren', weightGrams: 2500, fragile: true },
        seen: { text: 'Regal drei prüfen', weightGrams: 2000, fragile: false },
        found: { text: 'Regal drei umräumen' },
      }),
    ]
    inOffice(await client({ notes: [{ ...note, weightGrams: 2000, fragile: true }] }))

    expect(screen.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual([
      'Text',
      'Gewicht',
    ])
    expect(row(/Gewicht/)).toEqual(['2,5 kg', '2 kg', '2 kg'])
  })

  it('shows of a record the server refused to make only what it names (opengewerk#1367)', async () => {
    server.open = [
      conflict({
        fields: ['text'],
        wanted: { text: 'Regal drei leeren', madeWith: 'Mozilla/5.0' },
        seen: {},
        found: {},
      }),
    ]
    inOffice(await client())

    expect(screen.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['Text'])
  })

  it('shows the fields the server names where the device wanted nothing, and no deletion', async () => {
    server.open = [conflict({ wanted: {} })]
    inOffice(await client({ notes: [note] }))

    expect(row(/Text/)).toEqual(['leer', 'Regal drei umräumen', 'Regal drei prüfen'])
    expect(screen.queryByText('Das Gerät wollte den Eintrag löschen.')).toBeNull()
  })

  it('takes the version of the device as an ordinary change, and closes the conflict', async () => {
    server.open = [conflict()]

    const started = await client({ notes: [note] })

    inOffice(started)
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    await screen.findByText('Keine Konflikte')
    await started.synchronise()

    expect(server.operations()).toEqual([
      { entity: 'notes', kind: 'update', values: { text: 'Regal drei leeren' } },
    ])
    expect(server.resolved).toEqual(['k-1'])
  })

  it('is compared by the server with what stood on the card, whatever came in after it', async () => {
    server.open = [conflict()]

    // The office wrote once more since the conflict arose, and the card does not say it.
    const started = await client({ notes: [{ ...note, version: 3, text: 'Regal neun leeren' }] })

    inOffice(started)
    expect(screen.queryByRole('cell', { name: 'Regal neun leeren' })).toBeNull()
    expect(screen.getByRole('cell', { name: 'Regal drei umräumen' })).toBeTruthy()
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    await screen.findByText('Keine Konflikte')
    await started.synchronise()

    expect(server.sent.flat()).toMatchObject([
      {
        baseVersion: null,
        patches: [{ field: 'text', from: conflict().found['text'], to: conflict().wanted['text'] }],
      },
    ])
  })

  it('goes on from a change made here that still waits', async () => {
    server.open = [conflict()]

    const started = await client({ notes: [note] })

    server.offline = true
    await started.update('notes', 'n-1', { text: 'Regal sieben leeren' })
    inOffice(started)
    server.offline = false
    // Its own is no change of somebody else.
    vi.spyOn(server, 'push').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    await screen.findByText('Keine Konflikte')
    await started.synchronise()

    expect(server.sent.flat().at(-1)?.patches).toMatchObject([
      { field: 'text', from: 'Regal sieben leeren', to: conflict().wanted['text'] },
    ])
  })

  it('keeps the version in the system, and sends nothing for it', async () => {
    server.open = [conflict()]

    const started = await client({ notes: [note] })

    inOffice(started)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Stand im System behalten' }))
    await screen.findByText('Keine Konflikte')
    await started.synchronise()

    expect(server.operations()).toEqual([])
    expect(server.resolved).toEqual(['k-1'])
  })

  it('says when the version of the device is refused once more, and leaves the conflict open', async () => {
    server.open = [
      conflict({
        entity: 'letter_lines',
        recordId: 'z-1',
        wanted: { text: 'Neu' },
        seen: { text: 'Alt' },
        found: { text: 'Anders' },
      }),
    ]
    inOffice(
      await client({
        letters: [sentLetter],
        letter_lines: [{ id: 'z-1', letterId: 'b-1', text: 'Anders', version: 1, deletedAt: null }],
      }),
    )
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Das ist festgeschrieben und lässt sich nicht mehr ändern.',
    )
    expect(server.resolved).toEqual([])
    expect(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeTruthy()
  })

  it('says when a decision cannot be sent', async () => {
    server.open = [conflict()]

    const started = await client({ notes: [note] })

    server.refuseResolve = true
    inOffice(started)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Stand im System behalten' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Die Entscheidung ließ sich nicht übertragen. Ohne Verbindung geht das nicht.',
    )
  })

  it('leaves the choice where the application asks what the conflict is about, and has no sentence', async () => {
    const records = {
      ...probeRecords,
      settledElsewhere: {
        notes: (asked: SyncConflict) =>
          asked.fields.includes('weightGrams') ? 'Bitte neu wiegen.' : null,
      },
    }

    server.open = [conflict({ fields: ['text'] })]
    inOffice(await client({ notes: [note] }), probeApplication({ records }))
    expect(screen.queryByText('Bitte neu wiegen.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeTruthy()
    cleanup()

    server.open = [conflict({ fields: ['weightGrams'] })]
    inOffice(await client({ notes: [note] }), probeApplication({ records }))
    expect(screen.getByText('Bitte neu wiegen.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeNull()
  })

  it('offers only to close a conflict the application says no version settles, in its sentence', async () => {
    server.open = [
      conflict({
        entity: 'letter_seals',
        recordId: 's-1',
        fields: ['print'],
        wanted: { letterId: 'b-1', label: 'Siegel A', print: 'abc' },
        seen: {},
        found: {},
      }),
    ]

    const started = await client()

    inOffice(started)

    expect(
      screen.getByText(
        'Das Siegel gilt nicht, der Brief hat sich beim Siegeln geändert. Bitte neu siegeln.',
      ),
    ).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stand im System behalten' })).toBeNull()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Verstanden' }))
    await screen.findByText('Keine Konflikte')
    await started.synchronise()

    // Nothing of the version of the device, neither through the outbox nor at
    // the route of the record.
    expect(server.operations()).toEqual([])
    expect(server.patched).toEqual([])
    expect(server.resolved).toEqual(['k-1'])
  })
})

/**
 * A conflict whose record the person no longer sees (#697): the server sends
 * it without fields and values (#696). The card says why it is empty, names no
 * version, offers only to close it and sends nothing for it, in both entries.
 */
describe('the version of the device of a circuit (opengewerk#1072)', () => {
  /** A circuit as the system holds it, every figure in its range. */
  const circuit = {
    id: 'sk-1',
    designation: 'F3',
    voltageClass: 'up_to_500',
    overcurrentDevice: 'circuit_breaker',
    tripCharacteristic: 'b',
    ratedCurrentMilli: 16_000,
    rcdType: 'a',
    rcdSelective: false,
    ratedResidualCurrentMilli: 30,
    cableCores: 3,
    cableCrossSectionMilli: 1500,
    cableLengthMilli: 12_000,
    cableInstallationMethod: null,
    version: 4,
    deletedAt: null,
  }

  /** A client of an application whose devices change circuits field by field. */
  async function withCircuit(held: RecordState) {
    server.pulls.push({
      changes: [{ entity: 'circuits', rows: [held] }],
      cursor: 1,
      hasMore: false,
    })

    const started = await SyncClient.start({
      store: await openLocalStore(`decisions${String((counter += 1))}`),
      transport: server,
      writer: server,
      rules: syncRules({ ...probePolicies, circuits: { create: true, change: 'merge' } }),
      deviceId: 'device',
      entities: ['circuits'],
      onSignedOut: () => {},
    })

    await started.synchronise()

    return started
  }

  function aboutTheCircuit(part: ConflictPart): SyncConflict {
    return conflict({ id: 'k-7', entity: 'circuits', recordId: 'sk-1', ...part })
  }

  it.each<{
    readonly what: string
    readonly held: RecordState
    readonly part: ConflictPart
    readonly sentence: string
  }>([
    {
      what: 'a curve that does not go with the protective device somebody changed meanwhile',
      held: { ...circuit, overcurrentDevice: 'fuse_d0', tripCharacteristic: 'gg', version: 5 },
      part: {
        fields: ['tripCharacteristic'],
        wanted: { tripCharacteristic: 'c' },
        seen: { tripCharacteristic: 'b' },
        found: { tripCharacteristic: 'gg' },
      },
      sentence:
        'B, C, D, K und Z sind Auslösekennlinien von Schaltern, gG und aM Betriebsklassen von ' +
        'Schmelzsicherungen. Diese passt nicht zur gewählten Schutzeinrichtung.',
    },
    {
      what: 'a selective RCD whose type somebody took away meanwhile',
      held: { ...circuit, rcdType: null, rcdSelective: false, version: 5 },
      part: {
        fields: ['rcdType', 'rcdSelective'],
        wanted: { rcdSelective: true },
        seen: { rcdType: 'a', rcdSelective: false },
        found: { rcdType: null, rcdSelective: false },
      },
      sentence: 'Selektiv ist nur ein RCD mit Typ. Bitte zuerst den Typ wählen.',
    },
  ])(
    'queues nothing for $what, says why and leaves the conflict open',
    async ({ held, part, sentence }) => {
      server.open = [aboutTheCircuit(part)]

      const started = await withCircuit(held)

      inOffice(started)
      await userEvent
        .setup()
        .click(await screen.findByRole('button', { name: 'Fassung vom Gerät übernehmen' }))

      expect((await screen.findByRole('alert')).textContent).toBe(sentence)

      await started.synchronise()

      expect(server.operations()).toEqual([])
      expect(server.resolved).toEqual([])
      expect(started.status().pending).toBe(0)
      expect(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeTruthy()
    },
  )

  it('sends no patch for a value the device holds already, and keeps the version for the checks of the server', async () => {
    // Another device set the method the form changes to as well; the type
    // of the RCD the device still holds, while a third one may have taken it
    // away: the server asks the version for that, and sees it is old.
    const started = await withCircuit({ ...circuit, cableInstallationMethod: 'c', version: 5 })
    const opened = { cableInstallationMethod: null, rcdType: 'a', rcdSelective: false }

    await started.update(
      'circuits',
      'sk-1',
      { ...opened, cableInstallationMethod: 'c', rcdSelective: true },
      opened,
    )
    await started.synchronise()

    expect(server.sent.flat().at(-1)).toMatchObject({
      baseVersion: 5,
      patches: [{ field: 'rcdSelective', from: false, to: true }],
    })
  })

  it('holds what the server puts along with a type taken away, so that selective set again goes out again (CodeRabbit on #1074)', async () => {
    const started = await withCircuit({ ...circuit, rcdType: 'a', rcdSelective: true, version: 5 })

    await started.update('circuits', 'sk-1', { rcdType: null })

    expect(started.get('circuits', 'sk-1')?.['rcdSelective']).toBe(false)

    await started.update('circuits', 'sk-1', { rcdType: 'a', rcdSelective: true })
    await started.synchronise()

    const sent = server.sent.flat()

    expect(sent.at(-2)?.patches).toEqual([
      { field: 'rcdType', from: 'a', to: null },
      { field: 'rcdSelective', from: true, to: false },
    ])
    expect(sent.at(-1)?.patches).toContainEqual({ field: 'rcdSelective', from: false, to: true })
  })

  it('judges a second change on the same circuit by the first, though both come at once (CodeRabbit on #1074)', async () => {
    const started = await withCircuit({ ...circuit, rcdType: 'a', rcdSelective: false, version: 5 })

    const [first, second] = await Promise.all([
      started.update('circuits', 'sk-1', { rcdType: null }),
      started.update('circuits', 'sk-1', { rcdSelective: true }),
    ])

    expect(first).toMatchObject({ outcome: 'queued' })
    expect(second).toMatchObject({
      outcome: 'refused',
      message: 'Selektiv ist nur ein RCD mit Typ. Bitte zuerst den Typ wählen.',
    })
  })

  it('queues nothing a form changed on a circuit that the change of another device would leave broken, and says why', async () => {
    // The form opened with a type of RCD; another device took it away since.
    // Selective on its own would leave a selective RCD without a type, which
    // the server refuses for the whole transmission.
    const started = await withCircuit({
      ...circuit,
      rcdType: null,
      rcdSelective: false,
      version: 5,
    })
    const opened = { designation: 'F3', rcdType: 'a', rcdSelective: false }
    const saved = await started.update(
      'circuits',
      'sk-1',
      { ...opened, rcdSelective: true },
      opened,
    )

    expect(saved).toMatchObject({
      outcome: 'refused',
      message: 'Selektiv ist nur ein RCD mit Typ. Bitte zuerst den Typ wählen.',
    })
    expect(started.status().pending).toBe(0)
    await started.synchronise()
    expect(server.operations()).toEqual([])
  })

  it.each<{
    readonly what: string
    readonly held: RecordState
    readonly part: ConflictPart
    readonly values: Readonly<Record<string, unknown>>
  }>([
    {
      what: 'a curve that goes with the protective device',
      held: { ...circuit, tripCharacteristic: 'd', version: 5 },
      part: {
        fields: ['tripCharacteristic'],
        wanted: { tripCharacteristic: 'c' },
        seen: { tripCharacteristic: 'b' },
        found: { tripCharacteristic: 'd' },
      },
      values: { tripCharacteristic: 'c' },
    },
    {
      // The server takes the selective along with the type (#1021), and the
      // device sends it along itself, so that it holds what the server will.
      what: 'a type taken away from a selective RCD',
      held: { ...circuit, rcdSelective: true, version: 5 },
      part: {
        fields: ['rcdType', 'rcdSelective'],
        wanted: { rcdType: null },
        seen: { rcdType: 'a', rcdSelective: false },
        found: { rcdType: 'a', rcdSelective: true },
      },
      values: { rcdType: null, rcdSelective: false },
    },
  ])(
    'takes $what as an ordinary change, and closes the conflict',
    async ({ held, part, values }) => {
      server.open = [aboutTheCircuit(part)]

      const started = await withCircuit(held)

      inOffice(started)
      await userEvent
        .setup()
        .click(await screen.findByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
      await screen.findByText('Keine Konflikte')
      await started.synchronise()

      expect(server.operations()).toEqual([{ entity: 'circuits', kind: 'update', values }])
      expect(server.resolved).toEqual(['k-7'])
    },
  )
})

describe('a deletion the server kept back (opengewerk#1397)', () => {
  const about = (recordId: string) =>
    conflict({
      recordId,
      fields: [],
      wanted: { deletedAt: '2026-09-20T07:30:00.000Z' },
      seen: {},
      found: {},
    })

  it.each([
    ['in the office', inOffice],
    ['on site', onSite],
  ] as const)('is said to be one %s, and deletes once it is taken', async (_where, shown) => {
    server.open = [about('n-1')]

    const started = await client({ notes: [note] })

    shown(started)

    expect(screen.getByRole('region', { name: 'Regal drei umräumen' })).toBeTruthy()
    expect(screen.getByText('Das Gerät wollte den Eintrag löschen.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByText(/steht inzwischen dasselbe/)).toBeNull()

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    await vi.waitFor(() => {
      expect(server.resolved).toEqual(['k-1'])
    })
    await started.synchronise()

    expect(server.operations()).toEqual([{ entity: 'notes', kind: 'delete', values: {} }])
    expect(server.sent.flat().map(({ baseVersion }) => baseVersion)).toEqual([2])
  })

  it('deletes nothing that came in after it was decided, and says so', async () => {
    server.open = [about('n-1')]

    const store = await openLocalStore(`decisions${String((counter += 1))}`)
    const started = await client({ notes: [note] }, store)
    const queue = store.queue.bind(store)
    let kept: () => void = () => {}
    const busy = new Promise<void>((resolve) => {
      kept = resolve
    })

    inOffice(started)
    // Another change is being kept, and the decision waits for its turn.
    vi.spyOn(store, 'queue').mockImplementationOnce(async (operation) => {
      await busy

      return queue(operation)
    })
    void started.create('notes', { title: 'Leiter', text: 'im Flur' })
    fireEvent.click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    server.pulls.push({
      changes: [{ entity: 'notes', rows: [{ ...note, version: 3, text: 'Erst Regal vier' }] }],
      cursor: 2,
      hasMore: false,
    })
    await act(() => started.synchronise())
    kept()
    expect((await screen.findByRole('alert')).textContent).toBe(changedSince)
    await started.synchronise()

    expect(server.operations().map(({ kind }) => kind)).toEqual(['create'])
    expect(server.resolved).toEqual([])
  })

  it('says first that the record was changed while the card stood there, and deletes it the next time', async () => {
    server.open = [about('n-1')]

    const started = await client({ notes: [note] })
    const takes = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    }

    inOffice(started)
    server.pulls.push({
      changes: [{ entity: 'notes', rows: [{ ...note, version: 3, kind: 'warning' }] }],
      cursor: 2,
      hasMore: false,
    })
    await act(() => started.synchronise())
    takes()
    expect((await screen.findByRole('alert')).textContent).toBe(changedSince)
    expect(server.operations()).toEqual([])
    expect(server.resolved).toEqual([])

    takes()
    await vi.waitFor(() => {
      expect(server.resolved).toEqual(['k-1'])
    })
    await started.synchronise()
    expect(server.sent.flat()).toMatchObject([{ kind: 'delete', baseVersion: 3 }])
  })

  it.each([
    ['as well where it was changed here since and that still waits', 2],
    ['nothing of what was changed here before and still waits', 1],
  ])('says %s', async (_what, times) => {
    server.open = [about('n-1')]

    const started = await client({ notes: [note] })
    const here = async () => {
      server.offline = true
      await act(() => started.update('notes', 'n-1', { text: 'Regal sieben leeren' }))
    }

    if (times === 1) {
      await here()
    }

    inOffice(started)

    if (times === 2) {
      await here()
      server.offline = false
      fireEvent.click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
      expect((await screen.findByRole('alert')).textContent).toBe(changedSince)
      expect(server.resolved).toEqual([])
      await started.synchronise()
      expect(server.operations().map(({ kind }) => kind)).toEqual(['update'])
    }

    server.offline = false
    fireEvent.click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    await vi.waitFor(() => {
      expect(server.resolved).toEqual(['k-1'])
    })
    await started.synchronise()
    expect(server.operations().map(({ kind }) => kind)).toEqual(['update', 'delete'])
  })

  it('says so as well where the server has that change by now and no pull has brought it back', async () => {
    server.open = [about('n-1')]

    const started = await client({ notes: [note] })

    inOffice(started)
    vi.spyOn(server, 'pull').mockRejectedValue(new TypeError('Failed to fetch'))
    await act(() => started.update('notes', 'n-1', { text: 'Regal sieben leeren' }))
    await act(() => started.synchronise())
    expect(server.operations().map(({ kind }) => kind)).toEqual(['update'])
    fireEvent.click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    expect((await screen.findByRole('alert')).textContent).toBe(changedSince)
    expect(server.resolved).toEqual([])
  })

  it('says so as well of a record that came to this device only with the card on the screen', async () => {
    server.open = [about('n-9')]

    const started = await client({ notes: [note] })
    const comes = async (version: number, text: string) => {
      server.pulls.push({
        changes: [{ entity: 'notes', rows: [{ ...note, id: 'n-9', version, text }] }],
        cursor: version,
        hasMore: false,
      })
      await act(() => started.synchronise())
    }

    inOffice(started)
    expect(screen.getByRole('heading', { name: 'Nicht mehr sichtbar' })).toBeTruthy()
    await comes(2, 'Regal neun')
    await comes(3, 'Regal zehn')
    fireEvent.click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    expect((await screen.findByRole('alert')).textContent).toBe(changedSince)
    expect(server.operations()).toEqual([])
    expect(server.resolved).toEqual([])
  })

  it('leaves the record where the state in the system is kept', async () => {
    server.open = [about('n-1')]

    const started = await client({ notes: [note] })

    inOffice(started)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Stand im System behalten' }))
    await screen.findByText('Keine Konflikte')
    await started.synchronise()

    expect(server.operations()).toEqual([])
    expect(server.resolved).toEqual(['k-1'])
  })

  it('leaves nothing to decide where the record is not to be seen any more', async () => {
    server.open = [about('n-9')]
    inOffice(await client({ notes: [note] }))

    expect(screen.getByRole('heading', { name: 'Nicht mehr sichtbar' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeNull()
  })

  it.each([
    ['came without its values', {}, 'Schließen'],
    // A change that would have brought the record back is none either.
    ['wanted no deletion', { deletedAt: null }, 'Fassung vom Gerät übernehmen'],
  ])('is not read into a conflict that %s, though the record is here', async (_, wanted, way) => {
    server.open = [conflict({ recordId: 'n-1', fields: [], wanted, seen: {}, found: {} })]
    inOffice(await client({ notes: [note] }))

    expect(screen.queryByText('Das Gerät wollte den Eintrag löschen.')).toBeNull()
    expect(
      ['Fassung vom Gerät übernehmen', 'Schließen'].filter((name) =>
        screen.queryByRole('button', { name }),
      ),
    ).toEqual([way])
  })
})

describe('a conflict whose record the person no longer sees', () => {
  const hidden = () => conflict({ recordId: 'n-9', fields: [], wanted: {}, seen: {}, found: {} })

  it.each([
    ['in the office', inOffice],
    ['on site', onSite],
  ] as const)('says why it is empty %s, and only closes it', async (_where, shown) => {
    server.open = [hidden()]

    const started = await client()

    shown(started)

    expect(screen.getByRole('heading', { name: 'Nicht mehr sichtbar' })).toBeTruthy()
    expect(
      screen.getByText(
        'Diesen Datensatz siehst du nicht mehr, deshalb wurde deine Änderung nicht übernommen.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/Bitte neu ansehen/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stand im System behalten' })).toBeNull()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Schließen' }))
    await started.synchronise()

    expect(server.operations()).toEqual([])
    expect(server.patched).toEqual([])
    expect(server.resolved).toEqual(['k-1'])
  })

  it('is told from a conflict that has values, which keeps its versions', async () => {
    server.open = [conflict()]

    const started = await client({ notes: [note] })

    inOffice(started)

    expect(screen.queryByRole('heading', { name: 'Nicht mehr sichtbar' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Stand im System behalten' })).toBeTruthy()
  })
})

describe('the other way out of a conflict', () => {
  it('shows the fields the application chooses, says what the way does and offers it in place of the version of the device', async () => {
    server.open = [aboutTheLetter()]
    inOffice(await client({ letters: [sentLetter] }))

    const card = screen.getByRole('region', { name: 'Brief ohne Aufschrift' })

    expect(
      within(card)
        .getAllByRole('rowheader')
        .map((cell) => cell.textContent),
    ).toEqual(['place', 'Text'])
    expect(
      within(card).getByText(
        'Der Brief ist schon verschickt. Was hier dazukam, lässt sich als Abschrift anlegen.',
      ),
    ).toBeTruthy()
    expect(within(card).queryByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Als Abschrift anlegen' })).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Stand im System behalten' })).toBeTruthy()
  })

  it('takes every conflict of its group at once, closes them and says what it made', async () => {
    server.open = [
      aboutTheLetter(),
      aboutTheLetter({ id: 'k-6', wanted: { place: 'Keller' } }),
      aboutTheLetter({ id: 'k-7', recordId: 'b-2' }),
    ]

    const started = await client({
      letters: [sentLetter, { ...sentLetter, id: 'b-2', subject: 'Rechnungsliste' }],
    })

    inOffice(started)
    await userEvent
      .setup()
      .click(screen.getAllByRole('button', { name: 'Als Abschrift anlegen' })[1] as HTMLElement)

    const made = await screen.findByRole('status')

    expect(made.textContent).toBe('Angelegt: Abschrift von Mahnung.')
    expect(screen.getByRole('region', { name: 'Als Abschrift angelegt' })).toBeTruthy()
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Als Abschrift anlegen' })).toHaveLength(1)
    })

    await started.synchronise()

    // Once everything is through: the two conflicts of the letter, and not the
    // one of the other letter.
    expect([...server.resolved].sort()).toEqual(['k-5', 'k-6'])

    expect(server.operations()).toEqual([
      {
        entity: 'letters',
        kind: 'create',
        values: {
          subject: 'Abschrift von Mahnung',
          text: 'Mit freundlichem Gruß',
          place: 'Keller',
        },
      },
    ])
  })

  it('shows what the device wrote of a record fixed in the meantime that no way is open for', async () => {
    // A note fixed in the meantime: the probe has no other way for notes. The
    // server puts down only the field that stops the change, as it does.
    server.open = [
      conflict({
        reason: 'record_is_fixed',
        fields: ['status'],
        wanted: { text: 'Regal vier umräumen' },
        seen: { text: 'Regal drei umräumen' },
        found: { status: 'done' },
      }),
    ]
    inOffice(await client({ notes: [note] }))

    const rows = screen.getAllByRole('rowheader').map((cell) => cell.textContent)
    const text = screen.getByRole('row', { name: /^Text/ })

    expect(rows).toEqual(['Text'])
    // The device's text, the system's as this device has it, and what it saw.
    expect(
      within(text)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['Regal vier umräumen', 'Regal drei umräumen', 'Regal drei umräumen'])
    expect(screen.queryByRole('button', { name: 'Als Abschrift anlegen' })).toBeNull()
  })

  it('says why the way could not be taken, and leaves the conflict open', async () => {
    server.open = [aboutTheLetter()]
    inOffice(await client())
    await userEvent.setup().click(screen.getByRole('button', { name: 'Als Abschrift anlegen' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Den Brief gibt es auf diesem Gerät nicht.',
    )
    expect(server.resolved).toEqual([])
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('says so when what it made stands and its conflicts cannot be closed yet', async () => {
    server.open = [aboutTheLetter()]

    const started = await client({ letters: [sentLetter] })

    server.refuseResolve = true
    inOffice(started)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Als Abschrift anlegen' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Die Abschrift steht. Die Konflikte schließen sich erst mit Verbindung.',
    )
    expect(screen.getByRole('status').textContent).toBe('Angelegt: Abschrift von Mahnung.')
  })

  it('shows only what the device wanted for a record that is nowhere else, and names it by that', async () => {
    server.open = [aboutTheLetter()]
    inOffice(await client())

    expect(
      screen.getByRole('table', {
        name: 'Was das Gerät an Mit freundlichem Gruß schreiben wollte',
      }),
    ).toBeTruthy()
    expect(screen.getAllByRole('columnheader').map((head) => head.textContent)).toEqual([
      'Feld',
      'Auf dem Gerät',
    ])
    expect(row(/Text/)).toEqual(['Mit freundlichem Gruß'])
  })

  it.each([
    ['wanted it marked as deleted', { deletedAt: '2026-09-20T07:30:00.000Z' }],
    // Written before the server said so (opengewerk#1397).
    ['wanted nothing written', {}],
  ])('says that the device wanted to delete where it %s', async (_, wanted) => {
    server.open = [aboutTheLetter({ wanted })]
    inOffice(await client({ letters: [sentLetter] }))

    expect(screen.getByText('Das Gerät wollte den Eintrag löschen.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByRole('button', { name: 'Als Abschrift anlegen' })).toBeTruthy()
  })

  it('is not offered where the application has none', async () => {
    server.open = [aboutTheLetter()]

    const { otherWay: _none, ...without } = probeRecords

    inOffice(await client({ letters: [sentLetter] }), probeApplication({ records: without }))

    expect(screen.queryByRole('button', { name: 'Als Abschrift anlegen' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeTruthy()
    // What the device wrote of the letter, not only the field that stops it.
    expect(screen.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual([
      'Text',
      'Stand',
      'place',
    ])
  })
})

describe('a field that holds many answers at once (opengewerk#1367)', () => {
  /** A label that lists what lies on a shelf, "Farbe: rot; Größe: 3". */
  const read = (value: SyncValue | undefined) =>
    Object.fromEntries(
      (typeof value === 'string' ? value : '')
        .split('; ')
        .filter(Boolean)
        .map((part) => part.split(': ') as [string, string]),
    )
  const listed = (answers: Record<string, string>) =>
    Object.entries(answers)
      .map((pair) => pair.join(': '))
      .join('; ')

  /** Every answer the device changed, over what is there by now. */
  const apart: TakeApart = (_client, asked, _record, found) => {
    const [wanted, seen, theirs] = [
      read(asked.wanted['text']),
      read(asked.seen['text']),
      read(found),
    ]
    const mine = Object.keys(wanted).filter((key) => wanted[key] !== seen[key])
    const taken = { ...theirs, ...Object.fromEntries(mine.map((key) => [key, wanted[key] ?? ''])) }

    return {
      answers: Object.keys(taken)
        .filter((key) => taken[key] !== theirs[key])
        .map((key) => ({
          key,
          label: key,
          wanted: taken[key] ?? 'fehlt',
          seen: seen[key] ?? 'fehlt',
          found: theirs[key] ?? 'fehlt',
        })),
      taken: listed(taken),
    }
  }

  const listing = (load: () => Promise<TakeApart>) =>
    probeApplication({
      records: {
        ...probeRecords,
        manyInOne: { notes: { field: 'text', along: ['weightGrams'], load } },
      },
    })

  const clashing = conflict({
    wanted: { text: 'Farbe: rot; Größe: 3; Ort: hier', weightGrams: 5 },
    seen: { text: 'Farbe: blau; Größe: 3; Ort: hier', weightGrams: 4 },
    found: { text: 'Farbe: grün; Größe: 3; Ort: hier' },
  })

  it('stands on the card as its answers, those alone that the device would change', async () => {
    server.open = [clashing]
    inOffice(
      await client({ notes: [{ ...note, text: 'Farbe: grün; Größe: 3; Ort: hier' }] }),
      listing(() => Promise.resolve(apart)),
    )

    await screen.findByRole('row', { name: /^Farbe/ })
    expect(row(/^Farbe/)).toEqual(['rot', 'grün', 'blau'])
    // The two others hold the same on both sides, and what only travels along says nothing.
    expect(screen.getAllByRole('row')).toHaveLength(2)
  })

  it('is compared with nothing where the system holds nothing by now', async () => {
    server.open = [clashing]
    inOffice(
      await client({ notes: [{ ...note, text: null }] }),
      listing(() => Promise.resolve(apart)),
    )

    await screen.findByRole('row', { name: /^Farbe/ })
    expect(row(/^Farbe/)).toEqual(['rot', 'fehlt', 'blau'])
  })

  it('takes over the answers of the device and leaves those entered since', async () => {
    server.open = [clashing]
    // Another tab or person went on after the conflict: a new size.
    onSite(
      await client({ notes: [{ ...note, text: 'Farbe: grün; Größe: 4; Ort: hier' }] }),
      listing(() => Promise.resolve(apart)),
    )

    await screen.findByText('Feld: Farbe')
    // What was put down with the conflict is older than what the server sent last.
    expect(screen.queryByText('Feld: Größe')).toBeNull()
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    await waitFor(() => {
      expect(server.operations().at(-1)?.values['text']).toBe('Farbe: rot; Größe: 4; Ort: hier')
    })
  })

  it.each([
    // One size more is on its way into the outbox as somebody clicks: what is
    // taken over was put together without it, and says so to the server.
    [4, null],
    [3, 7],
  ])(
    'goes out as put together over what stood on the card, a size of %d entered as somebody clicks',
    async (size, baseVersion) => {
      const text = 'Farbe: grün; Größe: 3; Ort: hier'

      server.open = [clashing]

      const started = await client({ notes: [{ ...note, version: 7, text }] })

      inOffice(
        started,
        listing(() => Promise.resolve(apart)),
      )
      await screen.findByRole('row', { name: /^Farbe/ })
      server.offline = true
      void started.update('notes', 'n-1', {
        text: `Farbe: grün; Größe: ${String(size)}; Ort: hier`,
      })
      fireEvent.click(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
      await waitFor(() => {
        expect(started.status().pending).toBe(size === 3 ? 1 : 2)
      })
      server.offline = false
      await started.synchronise()

      const taken = server.sent.flat().at(-1)

      expect(taken?.baseVersion).toBe(baseVersion)
      expect(taken?.patches.find((patch) => patch.field === 'text')).toEqual({
        field: 'text',
        from: text,
        to: 'Farbe: rot; Größe: 3; Ort: hier',
      })
    },
  )

  it('is not taken over before the answers are to be seen', async () => {
    let come: (take: TakeApart) => void = () => {}
    const load = () =>
      new Promise<TakeApart>((resolve) => {
        come = resolve
      })

    server.open = [clashing]
    inOffice(await client({ notes: [note] }), listing(load))

    const take = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Fassung vom Gerät übernehmen',
    })

    expect(screen.getByText('Wird geladen.')).toBeTruthy()
    expect(take.disabled).toBe(true)
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Stand im System behalten' }).disabled,
    ).toBe(false)

    come(apart)

    await screen.findByRole('row', { name: /^Farbe/ })
    expect(take.disabled).toBe(false)
  })

  it.each([
    ['office', inOffice],
    ['site', onSite],
  ])('says so where the answers could not be loaded, and takes none over (%s)', async (_, show) => {
    server.open = [clashing]
    show(
      await client({ notes: [note] }),
      listing(() => Promise.reject(new Error('offline'))),
    )

    expect(
      await screen.findByText('Die Angaben ließen sich nicht laden. Bitte die Seite neu laden.'),
    ).toBeTruthy()
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Fassung vom Gerät übernehmen' })
        .disabled,
    ).toBe(true)
  })

  it('shows what only travels along where the conflict is about it', async () => {
    server.open = [{ ...clashing, fields: ['weightGrams'], found: { weightGrams: 7 } }]
    inOffice(
      await client({ notes: [{ ...note, text: 'Farbe: rot; Größe: 3; Ort: hier' }] }),
      listing(() => Promise.resolve(apart)),
    )

    await screen.findByRole('row', { name: /Gewicht/ })
    expect(row(/Gewicht/)).toEqual(['0,005 kg', '0,007 kg', '0,004 kg'])
    expect(screen.queryByText('Auf dem Gerät und im System steht inzwischen dasselbe.')).toBeNull()
  })

  it('says that both sides came to the same', async () => {
    server.open = [clashing]
    inOffice(
      await client({ notes: [{ ...note, text: 'Farbe: rot; Größe: 3; Ort: hier' }] }),
      listing(() => Promise.resolve(apart)),
    )

    expect(
      await screen.findByText('Auf dem Gerät und im System steht inzwischen dasselbe.'),
    ).toBeTruthy()
  })
})

describe('a conflict the application decides itself', () => {
  /** An application that decides the first note itself, and the second with it. */
  function deciding() {
    return probeApplication({
      records: {
        ...probeRecords,
        ownDecision: (asked) =>
          asked.recordId === 'n-1' ? (
            <DecisionFrame kind="Notiz" title="Zweimal notiert" reason="Diese Notiz gibt es schon.">
              <button type="button">Ist dieselbe</button>
            </DecisionFrame>
          ) : asked.recordId === 'n-2' ? null : undefined,
      },
    })
  }

  const notes = [
    note,
    { ...note, id: 'n-2', text: 'Regal vier' },
    { ...note, id: 'n-3', text: 'Regal fünf' },
  ]

  it('shows the card of the application in place of its own, in the frame of the office', async () => {
    server.open = [conflict()]
    inOffice(await client({ notes }), deciding())

    const card = screen.getByRole('region', { name: 'Zweimal notiert' })

    expect(within(card).getByText('Diese Notiz gibt es schon.')).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Ist dieselbe' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('shows no card for a conflict that is decided with another one, and its own for every other', async () => {
    server.open = [
      conflict(),
      conflict({ id: 'k-2', recordId: 'n-2' }),
      conflict({ id: 'k-3', recordId: 'n-3' }),
    ]
    onSite(await client({ notes }), deciding())

    expect(screen.getAllByRole('heading', { level: 2 }).map((head) => head.textContent)).toEqual([
      'Zweimal notiert',
      'Regal fünf',
    ])
    expect(screen.getAllByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toHaveLength(1)
    // Nothing is closed by leaving a card out: the three are still to decide.
    expect(screen.getByText('3 Konflikte warten auf eine Entscheidung.')).toBeTruthy()
    expect(server.resolved).toEqual([])
  })

  it('leaves every conflict to the foundation where the application decides none itself', async () => {
    server.open = [conflict()]
    onSite(await client({ notes }))

    expect(screen.getByRole('button', { name: 'Fassung vom Gerät übernehmen' })).toBeTruthy()
  })
})

describe('an entry the server refused', () => {
  it('shows what the device wanted to make, and lets it go with everything after it', async () => {
    const started = await client()

    refusing(400, 'Unbekanntes Feld: quatsch')
    await started.create('notes', { text: 'Regal vier' })
    await started.synchronise()
    inOffice(started)

    const card = screen.getByRole('region', { name: 'Regal vier' })

    expect(within(card).getByText('Notiz')).toBeTruthy()
    expect(within(card).getByText('Unbekanntes Feld: quatsch')).toBeTruthy()
    expect(within(card).getByText(/Verwerfen nimmt ihn samt den späteren Änderungen/)).toBeTruthy()
    expect(row(/Text/)).toEqual(['Regal vier'])
    expect(screen.queryByText(/Nichts zu entscheiden/)).toBeNull()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Eintrag verwerfen' }))

    expect(await screen.findByText(/Nichts zu entscheiden/)).toBeTruthy()
    expect(started.list('notes')).toEqual([])
    expect(started.status().pending).toBe(0)
  })

  it('names a refused change and a refused deletion, and sends them again on demand', async () => {
    const started = await client({ notes: [note] })

    refusing(403, 'Dafür fehlt das Recht.')
    await started.update('notes', 'n-1', { text: 'Regal fünf' })
    await started.synchronise()
    inOffice(started)

    expect(screen.getByText(/Verwerfen nimmt sie von diesem Gerät/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Änderung verwerfen' })).toBeTruthy()

    const pulls = server.pulled

    await userEvent.setup().click(screen.getByRole('button', { name: 'Erneut senden' }))
    await waitFor(() => {
      expect(server.pulled).toBeGreaterThan(pulls)
      // Asleep while the round runs: a click on it before its end does nothing.
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Änderung verwerfen' }).disabled,
      ).toBe(false)
    })

    await userEvent.setup().click(screen.getByRole('button', { name: 'Änderung verwerfen' }))
    await started.remove('notes', 'n-1')
    await started.synchronise()

    expect(await screen.findByText('Das Gerät wollte den Eintrag löschen.')).toBeTruthy()
    expect(
      screen.getByText(/Erneut senden hilft nur, wenn der Grund inzwischen behoben ist/),
    ).toBeTruthy()
  })
})

describe('"Abgleich" in the office', () => {
  it('says that nothing is to decide, and when this device last exchanged', async () => {
    inOffice(await client())

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(screen.getByRole('heading', { level: 1, name: 'Abgleich' })).toBeTruthy()
    expect(state.getByText('Zuletzt abgeglichen')).toBeTruthy()
    expect(state.getByText(clockTime(now))).toBeTruthy()
    expect(state.getByText('Nichts wartet, nichts zu entscheiden')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Keine Konflikte' }).textContent).toContain(
      'Nichts zu entscheiden.',
    )
  })

  it('counts what waits and what is to decide, and says when there is no connection', async () => {
    const started = await client({ notes: [note] })

    server.offline = true
    await started.create('notes', { text: 'Eins' })
    await started.synchronise()
    inOffice(started)

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(
      state.getByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeTruthy()
    expect(state.getByText('1 Vorgang wartet')).toBeTruthy()
    expect(state.queryByText('Nichts wartet, nichts zu entscheiden')).toBeNull()

    await started.create('notes', { text: 'Zwei' })

    expect(await state.findByText('2 Vorgänge warten')).toBeTruthy()
  })

  it('counts one conflict and several, and the refused entry', async () => {
    server.open = [conflict(), conflict({ id: 'k-2' })]

    const started = await client({ notes: [note] })

    inOffice(started)

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(state.getByText('2 Konflikte, bitte entscheiden')).toBeTruthy()
    await userEvent
      .setup()
      .click(screen.getAllByRole('button', { name: 'Stand im System behalten' })[0] as HTMLElement)
    expect(await state.findByText('1 Konflikt, bitte entscheiden')).toBeTruthy()

    refusing(400, 'Nein.')
    await started.create('notes', { text: 'Drei' })
    await started.synchronise()

    expect(await state.findByText('Eine Änderung abgelehnt, bitte entscheiden')).toBeTruthy()
  })

  it('does not claim there is no connection while a change is still on its way', async () => {
    const started = await client()

    server.push = () => new Promise<OperationReceipt[]>(() => {})
    await started.create('notes', { text: 'Unterwegs' })
    inOffice(started)

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(await state.findByText('1 Vorgang wartet')).toBeTruthy()
    expect(
      state.queryByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeNull()
  })

  /**
   * A tab of a newer build pulls for the store (opengewerk#899). The strip
   * over the screen offers to load it again; the card and the line under the
   * entry say it as well, and not that nothing waits.
   */
  it('says to load the page again where a newer build pulls for the store', async () => {
    const started = await outdatedClient()

    inOffice(started)

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(
      state.getByText(
        'In einem anderen Tab läuft eine neuere Fassung. Bitte diese Seite neu laden.',
      ),
    ).toBeTruthy()
    expect(state.queryByText('Nichts wartet, nichts zu entscheiden')).toBeNull()

    render(
      <SyncProvider client={started}>
        <SyncNote />
      </SyncProvider>,
    )

    // Red, as when the exchange fails: somebody has to load the page.
    expect(screen.getByText('Bitte Seite neu laden').className).toContain('text-conflict')
  })

  it('says when there is no connection, even when nothing waits', async () => {
    const started = await client()

    server.offline = true
    await started.synchronise()
    inOffice(started)

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(
      state.getByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeTruthy()
    expect(state.queryByText('Nichts wartet, nichts zu entscheiden')).toBeNull()
  })

  /**
   * The state of the client names what needs somebody first, a refused change
   * before a conflict before a missing connection, and the line was asked of
   * that state: with a conflict open and no network it was missing, and
   * whoever decided learned only at the card that the decision did not get
   * out (#494).
   */
  it('says when there is no connection while a conflict is open as well', async () => {
    server.open = [conflict()]

    const started = await client({ notes: [note] })

    server.offline = true
    await started.create('notes', { text: 'Eins' })
    await started.synchronise()
    inOffice(started)

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(state.getByText('1 Konflikt, bitte entscheiden')).toBeTruthy()
    expect(state.getByText('1 Vorgang wartet')).toBeTruthy()
    expect(
      state.getByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeTruthy()
  })

  it('says when there is no connection while a refused change waits as well', async () => {
    const started = await client()

    refusing(400, 'Nein.')
    await started.create('notes', { text: 'Drei' })
    await started.synchronise()
    server.offline = true
    server.push = () => Promise.reject(new TypeError('Failed to fetch'))
    await started.synchronise()
    inOffice(started)

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(state.getByText('Eine Änderung abgelehnt, bitte entscheiden')).toBeTruthy()
    expect(
      state.getByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeTruthy()
  })

  it('says nothing of the connection over a conflict while the device has one', async () => {
    server.open = [conflict()]
    inOffice(await client({ notes: [note] }))

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(state.getByText('1 Konflikt, bitte entscheiden')).toBeTruthy()
    expect(
      state.queryByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeNull()
  })

  /**
   * A server that answered and refused the exchange leaves a reason behind as
   * well, and the line said "Keine Verbindung" over it, on a device that has
   * one, with "sobald wieder Netz da ist" for something no network cures
   * (#545). The strip over the page had the sentence of the server all along.
   */
  it('says the sentence of the server that answered and refused, not that the connection is missing', async () => {
    const started = await client()

    server.pull = () =>
      Promise.reject(new RequestRefused(403, 'Abgleichen darf dieser Zugang nicht.'))
    await started.create('notes', { text: 'Eins' })
    await started.synchronise()
    inOffice(started)

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(state.getByText('Abgleichen darf dieser Zugang nicht.')).toBeTruthy()
    expect(
      state.queryByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeNull()
    // Nor that all is well.
    expect(state.queryByText('Nichts wartet, nichts zu entscheiden')).toBeNull()
  })

  it('does not say that all is well over a refused exchange with nothing waiting', async () => {
    const started = await client()

    server.pull = () =>
      Promise.reject(new RequestRefused(403, 'Abgleichen darf dieser Zugang nicht.'))
    await started.synchronise()
    inOffice(started)

    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(state.getByText('Abgleichen darf dieser Zugang nicht.')).toBeTruthy()
    expect(state.queryByText('Nichts wartet, nichts zu entscheiden')).toBeNull()
  })

  it('offers no second exchange while one runs', async () => {
    const started = await client()
    let answer: (result: PullResult) => void = () => {}

    inOffice(started)
    server.pull = () =>
      new Promise<PullResult>((resolve) => {
        answer = resolve
      })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Jetzt abgleichen' }))

    await waitFor(() => {
      expect(isLocked(screen.getByRole('button', { name: 'Jetzt abgleichen' }))).toBe(true)
    })
    answer({ changes: [], cursor: 2, hasMore: false })
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Jetzt abgleichen' }).disabled,
      ).toBe(false)
    })
  })

  it('says so before this device ever exchanged', async () => {
    server.offline = true

    const started = await SyncClient.start({
      store: await openLocalStore(`decisions${String((counter += 1))}`),
      transport: server,
      writer: server,
      rules: probeRules,
      deviceId: 'device',
      entities: ['notes'],
      onSignedOut: () => {},
    })

    inOffice(started)

    expect(screen.getByText('Noch nicht abgeglichen')).toBeTruthy()
  })

  it('exchanges at once on demand', async () => {
    const started = await client()

    inOffice(started)
    server.open = [conflict()]
    server.pulls.push({ changes: [{ entity: 'notes', rows: [note] }], cursor: 2, hasMore: false })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Jetzt abgleichen' }))

    expect(await screen.findByRole('region', { name: 'Regal drei umräumen' })).toBeTruthy()
  })

  it('shows both versions as cards on a phone', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    server.open = [conflict()]
    inOffice(await client({ notes: [note] }))

    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText('Auf dem Gerät: Regal drei leeren')).toBeTruthy()
    expect(screen.getByText('Im System: Regal drei umräumen')).toBeTruthy()
    expect(screen.getByText('Das Gerät sah: Regal drei prüfen')).toBeTruthy()
  })
})

describe('"Konflikte" on site', () => {
  it('says that nothing is to decide, and when this device last exchanged', async () => {
    onSite(await client())

    const state = within(screen.getByRole('list', { name: 'Stand des Abgleichs' }))

    expect(screen.getByRole('heading', { level: 1, name: 'Konflikte' })).toBeTruthy()
    expect(state.getByText(`Zuletzt abgeglichen um ${clockTime(now)}.`)).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Keine Konflikte' })).toBeTruthy()
  })

  it('counts what waits, and says when there is no connection', async () => {
    const started = await client({ notes: [note] })

    server.offline = true
    await started.create('notes', { text: 'Eins' })
    await started.synchronise()
    onSite(started)

    const state = within(screen.getByRole('list', { name: 'Stand des Abgleichs' }))

    expect(
      state.getByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeTruthy()
    expect(state.getByText('1 Änderung wartet auf dem Gerät.')).toBeTruthy()

    await started.create('notes', { text: 'Zwei' })

    expect(await state.findByText('2 Änderungen warten auf dem Gerät.')).toBeTruthy()
  })

  it('counts several conflicts and one, and the refused entry', async () => {
    server.open = [conflict(), conflict({ id: 'k-2' })]

    const started = await client({ notes: [note] })

    onSite(started)

    const state = within(screen.getByRole('list', { name: 'Stand des Abgleichs' }))

    expect(state.getByText('2 Konflikte warten auf eine Entscheidung.')).toBeTruthy()
    await userEvent
      .setup()
      .click(screen.getAllByRole('button', { name: 'Stand im System behalten' })[0] as HTMLElement)
    expect(await state.findByText('Ein Konflikt wartet auf eine Entscheidung.')).toBeTruthy()

    refusing(400, 'Nein.')
    await started.create('notes', { text: 'Drei' })
    await started.synchronise()

    expect(
      await state.findByText('Eine Änderung wurde abgelehnt und wartet auf eine Entscheidung.'),
    ).toBeTruthy()
  })

  it('says when there is no connection while a conflict is open as well', async () => {
    server.open = [conflict()]

    const started = await client({ notes: [note] })

    server.offline = true
    await started.create('notes', { text: 'Eins' })
    await started.synchronise()
    onSite(started)

    const state = within(screen.getByRole('list', { name: 'Stand des Abgleichs' }))

    expect(state.getByText('Ein Konflikt wartet auf eine Entscheidung.')).toBeTruthy()
    expect(state.getByText('1 Änderung wartet auf dem Gerät.')).toBeTruthy()
    expect(
      state.getByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeTruthy()
  })

  it('says when there is no connection while a refused change waits as well', async () => {
    const started = await client()

    refusing(400, 'Nein.')
    await started.create('notes', { text: 'Drei' })
    await started.synchronise()
    server.offline = true
    server.push = () => Promise.reject(new TypeError('Failed to fetch'))
    await started.synchronise()
    onSite(started)

    const state = within(screen.getByRole('list', { name: 'Stand des Abgleichs' }))

    expect(
      state.getByText('Eine Änderung wurde abgelehnt und wartet auf eine Entscheidung.'),
    ).toBeTruthy()
    expect(
      state.getByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeTruthy()
  })

  /**
   * On site the line was asked of the state alone, and the state is the same
   * for a change on its way as for one that cannot get out: the screen said
   * "Keine Verbindung" over a send that worked, as the strip once did (#223).
   */
  it('does not claim there is no connection while a change is still on its way', async () => {
    const started = await client()

    server.push = () => new Promise<OperationReceipt[]>(() => {})
    await started.create('notes', { text: 'Unterwegs' })
    onSite(started)

    const state = within(screen.getByRole('list', { name: 'Stand des Abgleichs' }))

    expect(await state.findByText('1 Änderung wartet auf dem Gerät.')).toBeTruthy()
    expect(
      state.queryByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeNull()
  })

  it('says the sentence of the server that answered and refused, not that the connection is missing', async () => {
    const started = await client()

    server.pull = () =>
      Promise.reject(new RequestRefused(403, 'Abgleichen darf dieser Zugang nicht.'))
    await started.create('notes', { text: 'Eins' })
    await started.synchronise()
    onSite(started)

    const state = within(screen.getByRole('list', { name: 'Stand des Abgleichs' }))

    // The device has a connection, and no network cures a right that is missing (#545).
    expect(state.getByText('Abgleichen darf dieser Zugang nicht.')).toBeTruthy()
    expect(
      state.queryByText('Keine Verbindung. Übertragen wird, sobald wieder Netz da ist.'),
    ).toBeNull()
  })

  it('says so before this device ever exchanged, and tries again on demand', async () => {
    server.offline = true

    const started = await SyncClient.start({
      store: await openLocalStore(`decisions${String((counter += 1))}`),
      transport: server,
      writer: server,
      rules: probeRules,
      deviceId: 'device',
      entities: ['notes'],
      onSignedOut: () => {},
    })

    onSite(started)

    expect(screen.getByText('Noch nicht abgeglichen.')).toBeTruthy()

    server.offline = false
    server.open = [conflict()]
    server.pulls.push({ changes: [{ entity: 'notes', rows: [note] }], cursor: 2, hasMore: false })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Erneut versuchen' }))

    expect(await screen.findByRole('region', { name: 'Regal drei umräumen' })).toBeTruthy()
    expect(screen.getByText(`Zuletzt abgeglichen um ${clockTime(now)}.`)).toBeTruthy()
  })

  /**
   * A tab of a newer build pulls for the store (opengewerk#899). The strip
   * says so, and this screen does not show the strip: it says it itself, and
   * trying again gives way to loading the page.
   */
  it('says to load the page again where a newer build pulls for the store', async () => {
    const started = await outdatedClient()
    const reload = vi.fn()

    vi.stubGlobal('location', { ...globalThis.location, reload })
    onSite(started)

    const state = within(screen.getByRole('list', { name: 'Stand des Abgleichs' }))

    expect(
      state.getByText(
        'In einem anderen Tab läuft eine neuere Fassung. Bitte diese Seite neu laden.',
      ),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Neu laden' }))

    expect(reload).toHaveBeenCalled()
  })

  it('puts each field with the two versions one over the other', async () => {
    server.open = [conflict()]

    const started = await client({ notes: [note] })

    onSite(started)

    const card = within(screen.getByRole('region', { name: 'Regal drei umräumen' }))

    expect(card.getByText('Notiz')).toBeTruthy()
    expect(card.getByText('Feld: Text')).toBeTruthy()
    expect(card.getByText('Auf dem Gerät').parentElement?.textContent).toBe(
      'Auf dem GerätRegal drei leeren',
    )
    expect(card.getByText('Im System').parentElement?.textContent).toBe(
      'Im SystemRegal drei umräumen',
    )
    expect(card.getByText('Das Gerät sah: Regal drei prüfen')).toBeTruthy()
    expect(card.getByText(`Erfasst ${moment(recordedAt)} auf diesem Gerät.`)).toBeTruthy()

    await userEvent
      .setup()
      .click(card.getByRole('button', { name: 'Fassung vom Gerät übernehmen' }))
    await screen.findByRole('region', { name: 'Keine Konflikte' })
    await started.synchronise()

    expect(server.operations()).toEqual([
      { entity: 'notes', kind: 'update', values: { text: 'Regal drei leeren' } },
    ])
  })

  it('offers the other way and the sentence of a conflict no version settles, at its size', async () => {
    server.open = [
      aboutTheLetter(),
      conflict({
        id: 'k-9',
        entity: 'letter_seals',
        recordId: 's-1',
        wanted: { label: 'Siegel A' },
        seen: {},
        found: {},
      }),
    ]

    const started = await client()

    onSite(started)

    const letter = within(screen.getByRole('region', { name: 'Mit freundlichem Gruß' }))

    // Only what the device wanted, for a letter that is nowhere else.
    expect(letter.queryByText('Im System')).toBeNull()
    expect(letter.getByText('Feld: Text')).toBeTruthy()
    expect(
      letter.getByText(
        'Der Brief ist schon verschickt. Was hier dazukam, lässt sich als Abschrift anlegen.',
      ),
    ).toBeTruthy()
    expect(letter.getByRole('button', { name: 'Als Abschrift anlegen' })).toBeTruthy()

    const seal = within(screen.getByRole('region', { name: 'Siegel A' }))

    expect(
      seal.getByText(
        'Das Siegel gilt nicht, der Brief hat sich beim Siegeln geändert. Bitte neu siegeln.',
      ),
    ).toBeTruthy()
    await userEvent.setup().click(seal.getByRole('button', { name: 'Verstanden' }))

    await waitFor(() => {
      expect(server.resolved).toEqual(['k-9'])
    })
    await started.synchronise()
    expect(server.operations()).toEqual([])
    expect(server.patched).toEqual([])
  })

  it('offers no second try while one runs', async () => {
    const started = await client()
    let answer: (result: PullResult) => void = () => {}

    onSite(started)
    server.pull = () =>
      new Promise<PullResult>((resolve) => {
        answer = resolve
      })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Erneut versuchen' }))

    expect(isLocked(screen.getByRole('button', { name: 'Erneut versuchen' }))).toBe(true)
    answer({ changes: [], cursor: 2, hasMore: false })
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Erneut versuchen' }).disabled,
      ).toBe(false)
    })
  })

  it('takes the other way at its size, and says what it made', async () => {
    server.open = [aboutTheLetter()]
    onSite(await client({ letters: [sentLetter] }))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Als Abschrift anlegen' }))

    expect((await screen.findByRole('status')).textContent).toBe('Angelegt: Abschrift von Mahnung.')
    expect(screen.getByRole('region', { name: 'Als Abschrift angelegt' })).toBeTruthy()
    expect(await screen.findByRole('region', { name: 'Keine Konflikte' })).toBeTruthy()
  })

  it('shows an entry the server refused at its size, and lets it go', async () => {
    const started = await client()

    refusing(400, 'Unbekanntes Feld: quatsch')
    await started.create('notes', { text: 'Regal vier' })
    await started.synchronise()
    onSite(started)

    expect(screen.getByRole('heading', { level: 2, name: 'Regal vier' })).toBeTruthy()
    expect(screen.getByText('Feld: Text')).toBeTruthy()
    expect(screen.getByText('Unbekanntes Feld: quatsch')).toBeTruthy()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Eintrag verwerfen' }))

    expect(await screen.findByRole('region', { name: 'Keine Konflikte' })).toBeTruthy()
  })
})

describe('what waits on the device for nobody', () => {
  /**
   * A device whose store a version before kept a note and a photo in for
   * nobody, opened now for Anna.
   */
  async function withUnowned(photo: boolean) {
    const tenant = `decisions${String((counter += 1))}`
    const before = await openLocalStore(tenant)

    await before.queue({
      id: 'op-before',
      entity: 'notes',
      recordId: 'n-before',
      kind: 'create',
      baseVersion: null,
      patches: [{ field: 'text', from: null, to: 'Leiter im Flur fehlt' }],
      recordedAt,
      deviceId: 'device',
    } as unknown as Operation)

    if (photo) {
      await before.keepFile(
        { sha256: 'f'.repeat(64), bytes: new ArrayBuffer(4), mediaType: 'image/jpeg' },
        true,
      )
    }

    before.close()

    const started = await SyncClient.start({
      store: await openLocalStore(tenant, 'anna'),
      transport: server,
      writer: server,
      rules: probeRules,
      deviceId: 'device',
      entities: ['notes'],
      onSignedOut: () => {},
    })

    await started.synchronise()

    return { started, tenant }
  }

  it('is shown in the office under a strip, and goes out once the person says it is theirs', async () => {
    const { started } = await withUnowned(false)

    render(
      <InProbe>
        <Shell entry="office">
          <SyncProvider client={started}>
            <SyncStatusBar conflictsLink={(className) => <a className={className}>Ansehen</a>} />
            <SyncScreen />
          </SyncProvider>
        </Shell>
      </InProbe>,
    )

    expect(screen.getByText('Auf diesem Gerät wartet 1 Änderung ohne Person.')).toBeTruthy()

    const card = within(screen.getByRole('region', { name: '1 Änderung ohne Person' }))
    const state = within(screen.getByRole('region', { name: 'Stand des Abgleichs' }))

    expect(row(/Leiter im Flur fehlt/)).toEqual([
      'Leiter im Flur fehlt',
      'Angelegt',
      moment(recordedAt),
    ])
    expect(card.getByText('Notiz')).toBeTruthy()
    expect(state.getByText('1 Änderung ohne Person')).toBeTruthy()
    expect(state.queryByText('Nichts wartet, nichts zu entscheiden')).toBeNull()
    expect(server.sent.flat()).toEqual([])

    await userEvent.setup().click(card.getByRole('button', { name: 'Das sind meine, senden' }))

    await waitFor(() => {
      expect(server.operations()).toEqual([
        { entity: 'notes', kind: 'create', values: { text: 'Leiter im Flur fehlt' } },
      ])
    })
    expect(await screen.findByRole('region', { name: 'Keine Konflikte' })).toBeTruthy()
    expect(screen.queryByText('Auf diesem Gerät wartet 1 Änderung ohne Person.')).toBeNull()
  })

  it('is let go on site, with its photo, and none of it goes out', async () => {
    const { started, tenant } = await withUnowned(true)

    onSite(started)

    const state = within(screen.getByRole('list', { name: 'Stand des Abgleichs' }))
    const card = within(screen.getByRole('region', { name: '1 Änderung und 1 Datei ohne Person' }))

    expect(state.getByText('1 Änderung und 1 Datei ohne Person warten auf dem Gerät.')).toBeTruthy()
    expect(card.getByText('Leiter im Flur fehlt')).toBeTruthy()
    expect(card.getByText(`Angelegt, ${moment(recordedAt)}`)).toBeTruthy()
    expect(card.getByText('Foto')).toBeTruthy()

    await userEvent.setup().click(card.getByRole('button', { name: 'Verwerfen' }))

    expect(await screen.findByRole('region', { name: 'Keine Konflikte' })).toBeTruthy()
    await started.synchronise()
    expect(server.sent.flat()).toEqual([])
    expect(await waitingIn(tenant)).toBe(0)
  })

  it('says when the store could not be read, and keeps the card for another try', async () => {
    const { started } = await withUnowned(false)

    vi.spyOn(started, 'adoptUnowned').mockRejectedValueOnce(new Error('abgebrochen'))
    inOffice(started)

    const card = within(screen.getByRole('region', { name: '1 Änderung ohne Person' }))

    await userEvent.setup().click(card.getByRole('button', { name: 'Das sind meine, senden' }))

    expect((await card.findByRole('alert')).textContent).toBe(
      'Die Ablage auf diesem Gerät ließ sich gerade nicht lesen. Bitte erneut versuchen.',
    )
    expect(card.getByRole('button', { name: 'Das sind meine, senden' })).toBeTruthy()
  })
})
