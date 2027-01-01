import {
  type Operation,
  type OperationReceipt,
  syncRules,
  type SyncValue,
  type TenantId,
} from '@opengewerk/platform-domain'
import { probePolicies } from '@opengewerk/platform-domain/testing'
import { eq, inArray, sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { type ProbeFoundation, probeFoundation } from '../authentication/probe-application.js'
import { Database, type TenantTransaction } from '../database/database.js'
import { newId } from '../database/identifier.js'
import { asSomebodyElse } from '../database/one-connection.js'
import { standingInLine } from '../database/test-database.js'
import {
  closeConflict,
  OperationRefused,
  mostOpenConflicts,
  openConflicts,
  serverSync,
  type SyncCheck,
  type SyncCheckContext,
  UnknownFieldError,
} from './apply.js'
import {
  letterLines,
  letters,
  letterSeals,
  notes,
  nothing,
  probeSyncMade,
  probeSyncRules,
  shelves,
} from './probe-sync.js'
import { syncConflicts } from '../database/schema/sync.js'
import { syncTables } from './tables.js'

/**
 * The sync on the server, for records no application of the organisation has
 * (ADR 0010): shelves, notes on them, letters and their lines. Whatever the
 * mechanism does here it does without knowing an entity by name, and what the
 * probe application adds is the kind of thing every application adds: a rule
 * it asks before the database does, and a figure the server puts in.
 */

const north = { id: newId<'tenant'>(), name: 'Mandant Nord' }
const south = { id: newId<'tenant'>(), name: 'Mandant Süd' }

/** Whoever sent a transmission, in the words of the probe application. */
interface Courier {
  readonly name: string
}

const courier: Courier = { name: 'Olga' }

/** A note needs a text, which its form asks before anything is queued. */
const noteText: SyncCheck<Courier> = ({ operation, values }) =>
  operation.entity === 'notes' && 'text' in values && String(values['text']).trim() === ''
    ? { kind: 'client', message: 'Eine Notiz braucht einen Text.' }
    : null

/** A closed shelf takes no new notes: a conflict about the one note, and the rest lands. */
const closedShelf: SyncCheck<Courier> = async ({ tx, operation, values }) => {
  if (operation.entity !== 'notes' || typeof values['shelfId'] !== 'string') {
    return null
  }

  const [shelf] = await tx
    .select({ closed: shelves.closed })
    .from(shelves)
    .where(eq(shelves.id, values['shelfId'] as never))

  return shelf?.closed ? { kind: 'conflict', reason: 'record_is_fixed', fields: ['shelfId'] } : null
}

/**
 * What a device may not keep is taken out on the way in: a private note keeps
 * its place and loses its words. The kind of thing an application does with a
 * field it takes and does not store, the place of somebody without consent.
 */
const privateText: SyncCheck<Courier> = ({ operation, values }) => {
  if (operation.entity === 'notes' && String(values['text'] ?? '').startsWith('privat:')) {
    values['text'] = '(privat)'
  }

  return null
}

/**
 * A note "Regal anlegen" makes a shelf as it is written: a check that writes,
 * as an application draws a number in the same transaction.
 */
const shelfAlong: SyncCheck<Courier> = async ({ tx, tenantId, operation, values }) => {
  if (operation.entity === 'notes' && values['text'] === 'Regal anlegen') {
    await tx.insert(shelves).values({ id: newId<'shelf'>(), tenantId, label: 'Aus einer Notiz' })
  }

  return null
}

/** Who sent a note, written into nothing but this list, so that a test can see the sender arrive. */
const senders: string[] = []

/**
 * What followed a written operation, in the order it was written: the entity,
 * the kind and what the operation wrote of its text, its total or its seal.
 */
const followed: string[] = []

/**
 * What follows a seal, as an application follows a signature: the letter is
 * sealed in the same transaction, and takes no second seal. A letter nobody
 * can deliver is refused only then, from what the seal writes.
 */
async function sealTheLetter({ tx, operation, values }: SyncCheckContext<Courier>) {
  followed.push(
    [
      operation.entity,
      operation.kind,
      String(values['text'] ?? values['total'] ?? values['sealedBy'] ?? ''),
    ].join(':'),
  )

  if (operation.entity !== 'letter_seals') {
    return
  }

  // The seal is written by now and found, as an application counts the
  // signatures of a record with the new one among them.
  const [seal] = await tx
    .select({ id: letterSeals.id })
    .from(letterSeals)
    .where(eq(letterSeals.id, operation.recordId as never))

  if (!seal) {
    throw new Error('The seal is not written yet')
  }

  const letterId = values['letterId'] as never
  const [letter] = await tx
    .select({ subject: letters.subject })
    .from(letters)
    .where(eq(letters.id, letterId))

  if (letter?.subject === 'Unzustellbar') {
    throw new Error('Dieser Brief lässt sich nicht zustellen.')
  }

  await tx.update(letters).set({ status: 'sealed' }).where(eq(letters.id, letterId))
}

const sync = serverSync<Courier>({
  rules: probeSyncRules,
  tables: syncTables({ shelves, notes, letters, letterLines, letterSeals }),
  checks: [
    noteText,
    ({ operation, sender }) => {
      if (operation.entity === 'notes') {
        senders.push(sender.name)
      }

      return null
    },
    closedShelf,
    privateText,
    shelfAlong,
    // A line of 4711 pieces takes itself out of sight as it is checked, after
    // it was read and before it is written, for the test of what a push does
    // with a record that leaves the sight of the person meanwhile.
    async ({ tx, operation }) => {
      if (
        operation.entity === 'letter_lines' &&
        operation.patches.some((patch) => patch.field === 'quantity' && patch.to === 4711)
      ) {
        // Through a sequence, which a try taken back does not take back, as it
        // does not a change another transaction committed.
        await tx.execute(sql`select nextval('probe_out_of_sight')`)
      }

      return null
    },
  ],
  complete: ({ operation, values, current, sender }) => {
    if (operation.entity === 'letter_seals') {
      // Named after whoever sent it, whatever a device says.
      return { ...values, sealedBy: sender.name }
    }

    if (operation.entity !== 'letter_lines') {
      return values
    }

    const quantity = Number(values['quantity'] ?? current?.['quantity'] ?? 1)
    const price = Number(values['price'] ?? current?.['price'] ?? 0)

    return { ...values, total: quantity * price }
  },
  afterWrite: sealTheLetter,
})

let foundation: ProbeFoundation
let admin: Pool
let database: Database

function inTenant<Result>(
  tenantId: TenantId,
  work: (tx: TenantTransaction) => Promise<Result>,
  deviceId = 'probe-phone',
): Promise<Result> {
  return database.forTenant({ tenantId, userId: 'olga', reason: 'sync', deviceId }, work)
}

function operation(over: {
  entity: string
  recordId: string
  kind?: Operation['kind']
  patches?: { field: string; from?: SyncValue; to: SyncValue }[]
  deviceId?: string
}): Operation {
  return {
    id: newId<'operation'>(),
    entity: over.entity,
    recordId: over.recordId,
    kind: over.kind ?? 'create',
    baseVersion: null,
    patches: (over.patches ?? []).map((patch) => ({
      field: patch.field,
      from: patch.from ?? null,
      to: patch.to,
    })),
    recordedAt: new Date(),
    deviceId: over.deviceId ?? 'probe-phone',
  }
}

/** Olga on one of her devices, whose conflicts these are: she sends every transmission here. */
const olgaOn = (deviceId: string) => ({ deviceId, userId: 'olga' })

/** The tables of the sync, which say whether a record of a conflict is seen. */
const tablesOfTheSync = (entity: string) => sync.tableFor(entity)

function send(tenantId: TenantId, operations: readonly Operation[]) {
  return inTenant(tenantId, (tx) => sync.applyOperations(tx, tenantId, operations, courier))
}

const outcomes = (receipts: readonly OperationReceipt[]) =>
  receipts.map(({ outcome, reason, fields }) => ({ outcome, reason, fields }))

beforeAll(async () => {
  foundation = await probeFoundation(probeSyncMade)
  admin = await foundation.kit.connect()
  database = Database.connect(foundation.kit.applicationDatabaseUrl())
}, 60_000)

beforeEach(async () => {
  await foundation.empty()
  await foundation.tenants(admin, [north, south])
  senders.length = 0
  followed.length = 0
})

afterAll(async () => {
  await database.close()
  await admin.end()
  foundation.remove()
})

describe('applying what a device queued up', () => {
  it('creates a record and gives it its place in the stream of the tenant', async () => {
    const shelfId = newId<'shelf'>()
    const receipts = await send(north.id, [
      operation({
        entity: 'shelves',
        recordId: shelfId,
        patches: [{ field: 'label', to: 'Keller' }],
      }),
    ])

    expect(outcomes(receipts)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])

    const pulled = await inTenant(north.id, (tx) => sync.changesSince(tx, 0))
    const rows = pulled.changes.find((change) => change.entity === 'shelves')?.rows ?? []

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: shelfId, label: 'Keller', version: 1 })
    expect(Number(rows[0]?.['changeSequence'])).toBeGreaterThan(0)

    // The device of the transmission is on the row, and stays there.
    const [stored] = await inTenant(north.id, (tx) =>
      tx
        .select()
        .from(shelves)
        .where(eq(shelves.id, shelfId as never)),
    )

    expect(stored?.deviceId).toBe('probe-phone')
    expect(rows[0]).not.toHaveProperty('deviceId')
    expect(pulled.cursor).toBe(Number(rows[0]?.['changeSequence']))
    expect(pulled.hasMore).toBe(false)
  })

  it('answers the same transmission twice with the receipt of the first, and writes nothing twice', async () => {
    const queued = [
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [{ field: 'text', to: 'Zähler ablesen' }],
      }),
    ]

    await send(north.id, queued)
    const again = await send(north.id, queued)

    expect(outcomes(again)).toEqual([{ outcome: 'applied', reason: 'already_seen', fields: [] }])
    expect(await inTenant(north.id, (tx) => tx.select().from(notes))).toHaveLength(1)
  })

  it('takes two changes of different fields from two devices, and keeps the second of two on the same field for a person', async () => {
    const shelfId = newId<'shelf'>()
    const noteId = newId<'note'>()

    await send(north.id, [
      operation({
        entity: 'shelves',
        recordId: shelfId,
        patches: [{ field: 'label', to: 'Keller' }],
      }),
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [{ field: 'text', to: 'Zähler ablesen' }],
      }),
    ])

    // Two devices that saw the same note, each writing down something else.
    const first = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Zähler abgelesen' }],
        deviceId: 'phone-a',
      }),
    ])
    const second = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Zähler fehlt' }],
        deviceId: 'phone-b',
      }),
    ])
    // And a third that changes another field nobody touched.
    const third = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'shelfId', from: null, to: shelfId }],
        deviceId: 'phone-c',
      }),
    ])

    expect(outcomes(first)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
    expect(outcomes(second)).toEqual([
      { outcome: 'conflict', reason: 'changed_elsewhere', fields: ['text'] },
    ])
    expect(outcomes(third)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])

    const [note] = await inTenant(north.id, (tx) => tx.select().from(notes))

    expect(note).toMatchObject({ text: 'Zähler abgelesen', shelfId, version: 3 })

    // The three pictures a person decides by: what the device wanted, what it
    // thought was there, and what was.
    const open = await inTenant(north.id, (tx) =>
      openConflicts(tx, olgaOn('phone-b'), tablesOfTheSync),
    )

    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({
      entity: 'notes',
      recordId: noteId,
      reason: 'changed_elsewhere',
      fields: ['text'],
      wanted: { text: 'Zähler fehlt' },
      seen: { text: 'Zähler ablesen' },
      found: { text: 'Zähler abgelesen' },
      deviceId: 'phone-b',
      // The person of the transaction that sent it.
      userId: 'olga',
    })

    // The conflict is the device's whose change it was (GHSA-4jfj-cxqw-qgpj): another
    // device of the tenant neither gets it nor closes it, and neither does
    // somebody else on the same device (opengewerk-haustechnik#360).
    const lenaOnPhoneB = { deviceId: 'phone-b', userId: 'lena' }

    expect(
      await inTenant(north.id, (tx) => openConflicts(tx, olgaOn('phone-a'), tablesOfTheSync)),
    ).toEqual([])
    expect(
      await inTenant(north.id, (tx) => closeConflict(tx, open[0]!.id, olgaOn('phone-a'))),
    ).toBe(false)
    expect(
      await inTenant(north.id, (tx) => openConflicts(tx, lenaOnPhoneB, tablesOfTheSync)),
    ).toEqual([])
    expect(await inTenant(north.id, (tx) => closeConflict(tx, open[0]!.id, lenaOnPhoneB))).toBe(
      false,
    )

    expect(
      await inTenant(north.id, (tx) => closeConflict(tx, open[0]!.id, olgaOn('phone-b'))),
    ).toBe(true)
    expect(
      await inTenant(north.id, (tx) => closeConflict(tx, open[0]!.id, olgaOn('phone-b'))),
    ).toBe(false)
    expect(
      await inTenant(north.id, (tx) => openConflicts(tx, olgaOn('phone-b'), tablesOfTheSync)),
    ).toEqual([])
  })

  /**
   * All open conflicts of a device went out in one answer, each with the
   * values of its fields, and nothing limited how many there were. The list
   * holds the oldest up to its limit; the next come when these are decided.
   */
  it('shows the values of a record only to whoever a pull would hand it', async () => {
    const noteId = newId<'note'>()

    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [{ field: 'text', to: 'Zähler ablesen' }],
      }),
    ])
    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'text', from: 'Zähler abgelesen', to: 'Zähler fehlt' }],
      }),
    ])

    const notesAway = () => (entity: string) => (entity === 'notes' ? sql`false` : undefined)
    const [hidden] = await inTenant(north.id, (tx) =>
      openConflicts(tx, olgaOn('probe-phone'), tablesOfTheSync, undefined, notesAway),
    )
    const [shown] = await inTenant(north.id, (tx) =>
      openConflicts(tx, olgaOn('probe-phone'), tablesOfTheSync),
    )

    expect(hidden).toMatchObject({ recordId: noteId, fields: [], wanted: {}, seen: {}, found: {} })
    expect(shown).toMatchObject({ recordId: noteId, found: { text: 'Zähler ablesen' } })
  })

  it('says of a deletion it kept back that it was one (opengewerk#1397)', async () => {
    const noteId = newId<'note'>()

    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [{ field: 'text', to: 'Zähler ablesen' }],
      }),
    ])

    const deletion = {
      ...operation({ entity: 'notes', recordId: noteId, kind: 'delete' }),
      baseVersion: 0,
    }

    await send(north.id, [deletion])

    const listed = await inTenant(north.id, (tx) =>
      openConflicts(tx, olgaOn('probe-phone'), tablesOfTheSync),
    )

    const kept = listed.find(({ recordId }) => recordId === noteId)

    expect(kept).toMatchObject({ reason: 'changed_elsewhere', fields: [] })
    expect(kept?.wanted).toEqual({ deletedAt: deletion.recordedAt.toISOString() })
    expect(kept?.seen).toEqual({})
    expect(kept?.found).toEqual({})
  })

  it('keeps no conflict of a refused change or create without a field', async () => {
    const recordId = newId<'note'>()
    const answer = await send(north.id, [
      operation({ entity: 'notes', recordId, kind: 'update', patches: [] }),
      operation({ entity: 'stamps', recordId, kind: 'create', patches: [] }),
      operation({
        entity: 'notes',
        recordId,
        kind: 'update',
        patches: [{ field: 'text', to: 'Zähler ablesen' }],
      }),
    ])

    expect(outcomes(answer)).toEqual([
      { outcome: 'skipped', reason: 'nothing_to_do', fields: [] },
      { outcome: 'skipped', reason: 'nothing_to_do', fields: [] },
      { outcome: 'conflict', reason: 'record_missing', fields: [] },
    ])

    const listed = await inTenant(north.id, (tx) =>
      openConflicts(tx, olgaOn('probe-phone'), tablesOfTheSync),
    )

    expect(
      listed.filter((conflict) => conflict.recordId === recordId).map(({ wanted }) => wanted),
    ).toEqual([{ text: 'Zähler ablesen' }])
  })

  // A change or a deletion of a record the person may not see is answered as
  // one of a record that is not there (GHSA-qg23-8ww6-j93h): not applied,
  // nothing of the server in its conflict, and the same answer whatever the
  // device thought the record held.
  it('answers a change to a record kept from the person as one to a record that is not there', async () => {
    const noteId = newId<'note'>()
    const unknown = newId<'note'>()
    const keptWhileNamed = (entity: string) =>
      entity === 'notes' ? sql`${notes.text} not like '%Schlüssel%'` : undefined
    const sendNarrowed = (operations: readonly Operation[]) =>
      inTenant(north.id, (tx) =>
        sync.applyOperations(tx, north.id, operations, courier, () => keptWhileNamed),
      )

    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [{ field: 'text', to: 'Schlüssel unter der Matte' }],
      }),
    ])

    const guessed = await sendNarrowed([
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [
          { field: 'text', from: 'Schlüssel unter der Matte', to: 'Schlüssel unter der Matte' },
        ],
      }),
    ])
    const wrong = await sendNarrowed([
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Zähler fehlt' }],
      }),
    ])
    const gone = await sendNarrowed([
      operation({ entity: 'notes', recordId: noteId, kind: 'delete' }),
    ])
    const never = await sendNarrowed([
      operation({
        entity: 'notes',
        recordId: unknown,
        kind: 'update',
        patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Zähler fehlt' }],
      }),
    ])
    const missing = { outcome: 'conflict', reason: 'record_missing', fields: [] }

    expect(
      [...guessed, ...wrong, ...gone, ...never].map((receipt) => outcomes([receipt])[0]),
    ).toEqual([missing, missing, missing, missing])

    const [note] = await inTenant(north.id, (tx) =>
      tx.select().from(notes).where(eq(notes.id, noteId)),
    )

    expect(note).toMatchObject({ text: 'Schlüssel unter der Matte', version: 1, deletedAt: null })

    const kept = await inTenant(north.id, (tx) =>
      tx.select().from(syncConflicts).where(eq(syncConflicts.recordId, noteId)),
    )

    expect(kept).toHaveLength(3)
    expect(JSON.stringify(kept.map((conflict) => conflict.found))).not.toContain('Schlüssel')

    // A record in sight takes the change as before.
    const inSight = newId<'note'>()

    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: inSight,
        patches: [{ field: 'text', to: 'Zähler ablesen' }],
      }),
    ])

    expect(
      outcomes(
        await sendNarrowed([
          operation({
            entity: 'notes',
            recordId: inSight,
            kind: 'update',
            patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Zähler abgelesen' }],
          }),
        ]),
      ),
    ).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
  })

  // A line is made under a letter only while the person sees the letter: one
  // out of sight is one that is not there, and the answer is the same as for
  // a letter that never was (GHSA-284x-98pp-pwh3).
  it('makes no line under a letter out of sight, and answers it as under one that is not there', async () => {
    const letterId = newId<'letter'>()
    const lettersAway = () => (entity: string) =>
      entity === 'letters' ? sql`${letters.subject} <> 'Geheim'` : undefined
    const lineUnder = (letter: string) =>
      inTenant(north.id, (tx) =>
        sync.applyOperations(
          tx,
          north.id,
          [
            operation({
              entity: 'letter_lines',
              recordId: newId<'letter-line'>(),
              patches: [
                { field: 'letterId', to: letter },
                { field: 'quantity', to: 1 },
              ],
            }),
          ],
          courier,
          lettersAway,
        ),
      )

    await send(north.id, [
      operation({
        entity: 'letters',
        recordId: letterId,
        patches: [{ field: 'subject', to: 'Geheim' }],
      }),
    ])

    const hidden = await lineUnder(letterId)
    const never = await lineUnder(newId<'letter'>())

    expect(outcomes(hidden)).toEqual(outcomes(never))
    expect(outcomes(hidden)).toMatchObject([{ outcome: 'conflict', reason: 'record_missing' }])
    expect(
      await inTenant(north.id, (tx) =>
        tx.select().from(letterLines).where(eq(letterLines.letterId, letterId)),
      ),
    ).toEqual([])
  })

  // A create under an id the tenant has, out of the person's sight, is
  // answered as the same create under a free id (GHSA-w67h-gjjv-8499): the
  // receipt does not say the id is taken, and nothing is written to the
  // record that has it, nor by a change that follows in the same queue.
  it('answers a create under an id taken out of sight as one under a free id', async () => {
    const noteId = newId<'note'>()
    const keptWhileNamed = (entity: string) =>
      entity === 'notes' ? sql`${notes.text} not like '%Schlüssel%'` : undefined

    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [{ field: 'text', to: 'Schlüssel unter der Matte' }],
      }),
    ])

    const [taken, free, changed] = await inTenant(north.id, (tx) =>
      sync.applyOperations(
        tx,
        north.id,
        [
          operation({
            entity: 'notes',
            recordId: noteId,
            patches: [{ field: 'text', to: 'Zähler ablesen' }],
          }),
          operation({
            entity: 'notes',
            recordId: newId<'note'>(),
            patches: [{ field: 'text', to: 'Zähler ablesen' }],
          }),
          operation({
            entity: 'notes',
            recordId: noteId,
            kind: 'update',
            patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Zähler abgelesen' }],
          }),
        ],
        courier,
        () => keptWhileNamed,
      ),
    )

    expect(taken).toMatchObject({ outcome: 'applied', reason: null, fields: [], version: 1 })
    expect(taken?.version).toBe(free?.version)
    expect(Object.keys(taken ?? {}).sort()).toEqual(Object.keys(free ?? {}).sort())
    // Made by nobody, so the change after it finds no record in sight.
    expect(outcomes(changed ? [changed] : [])).toEqual([
      { outcome: 'conflict', reason: 'record_missing', fields: [] },
    ])

    const [note] = await inTenant(north.id, (tx) =>
      tx.select().from(notes).where(eq(notes.id, noteId)),
    )

    expect(note).toMatchObject({ text: 'Schlüssel unter der Matte', version: 1 })
    expect(
      await inTenant(north.id, (tx) =>
        tx.select().from(notes).where(eq(notes.text, 'Zähler abgelesen')),
      ),
    ).toEqual([])
    // The create that stood in is taken back: the one under the free id stays.
    expect(
      await inTenant(north.id, (tx) =>
        tx.select({ id: notes.id }).from(notes).where(eq(notes.text, 'Zähler ablesen')),
      ),
    ).toHaveLength(1)
  })

  it('answers a refused create under an id taken out of sight as one under a free id', async () => {
    const noteId = newId<'note'>()
    const shelfId = newId<'shelf'>()
    const cellarId = newId<'shelf'>()
    const hidden = () => (entity: string) => (entity === 'notes' ? sql`false` : undefined)

    await send(north.id, [
      operation({
        entity: 'shelves',
        recordId: shelfId,
        patches: [{ field: 'label', to: 'Archiv' }],
      }),
      operation({
        entity: 'shelves',
        recordId: cellarId,
        patches: [{ field: 'label', to: 'Keller' }],
      }),
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [
          { field: 'text', to: 'Vorher' },
          { field: 'shelfId', to: cellarId },
        ],
      }),
    ])
    await inTenant(north.id, (tx) =>
      tx.update(shelves).set({ closed: true }).where(eq(shelves.id, shelfId)),
    )

    const onTheShelf = (recordId: string) =>
      operation({
        entity: 'notes',
        recordId,
        patches: [
          { field: 'text', to: 'Zähler ablesen' },
          { field: 'shelfId', to: shelfId },
        ],
      })
    const answer = await inTenant(north.id, (tx) =>
      sync.applyOperations(
        tx,
        north.id,
        [onTheShelf(noteId), onTheShelf(newId<'note'>())],
        courier,
        hidden,
      ),
    )
    const fixed = { outcome: 'conflict', reason: 'record_is_fixed', fields: ['shelfId'] }

    expect(outcomes(answer)).toEqual([fixed, fixed])

    const kept = await inTenant(north.id, (tx) =>
      tx.select().from(syncConflicts).where(eq(syncConflicts.recordId, noteId)),
    )

    // Kept as for a free id: nothing of the record that has the id.
    expect(kept).toHaveLength(1)
    expect(kept[0]?.reason).toBe('record_is_fixed')
    expect(kept[0]?.found).toEqual({ shelfId: null })
    expect(JSON.stringify(kept)).not.toContain('Vorher')
  })

  it('answers a second create of a taken id in the same transmission as one of a free id', async () => {
    const taken = newId<'note'>()
    const free = newId<'note'>()

    await send(south.id, [
      operation({ entity: 'notes', recordId: taken, patches: [{ field: 'text', to: 'Süden' }] }),
    ])

    const twice = (recordId: string) => [
      operation({ entity: 'notes', recordId, patches: [{ field: 'text', to: 'Norden' }] }),
      operation({ entity: 'notes', recordId, patches: [{ field: 'text', to: 'Norden' }] }),
    ]
    const [onTaken, onFree] = [
      await send(north.id, twice(taken)),
      await send(north.id, twice(free)),
    ]

    expect(outcomes(onTaken)).toEqual(outcomes(onFree))
    expect(outcomes(onTaken)).toEqual([
      { outcome: 'applied', reason: null, fields: [] },
      { outcome: 'skipped', reason: 'already_there', fields: [] },
    ])
  })

  // A line hangs on its letter (`gateFrom`), and a second create of it that
  // does not name the letter is decided on the line the first one left, not
  // on the one that has the id, nor on the letter that one hangs on.
  describe('a second create of a taken line in the same transmission', () => {
    const lineOn = (lineId: string, letterId?: string) =>
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        patches: [
          ...(letterId ? [{ field: 'letterId', to: letterId }] : []),
          { field: 'quantity', to: 2 },
        ],
      })
    const letterIn = async (tenantId: TenantId) => {
      const letterId = newId<'letter'>()

      await send(tenantId, [
        operation({
          entity: 'letters',
          recordId: letterId,
          patches: [{ field: 'subject', to: 'Angebot' }],
        }),
      ])

      return letterId
    }
    const twice = (
      lineId: string,
      draft: string,
      narrowing?: () => (entity: string) => ReturnType<typeof sql> | undefined,
    ) =>
      inTenant(north.id, (tx) =>
        sync.applyOperations(
          tx,
          north.id,
          [lineOn(lineId, draft), lineOn(lineId)],
          courier,
          narrowing,
        ),
      ).then(outcomes)
    const asForAFreeId = [
      { outcome: 'applied', reason: null, fields: [] },
      { outcome: 'skipped', reason: 'already_there', fields: [] },
    ]

    it('is answered as for a free id when another tenant has the id', async () => {
      const taken = newId<'letter-line'>()

      await send(south.id, [lineOn(taken, await letterIn(south.id))])

      const draft = await letterIn(north.id)

      expect(await twice(newId<'letter-line'>(), draft)).toEqual(asForAFreeId)
      expect(await twice(taken, draft)).toEqual(asForAFreeId)
    })

    it('is answered as for a free id when the letter is closed between the two creates', async () => {
      const taken = newId<'letter-line'>()

      await send(south.id, [lineOn(taken, await letterIn(south.id))])

      const closedBetween = async (lineId: string) => {
        const draft = await letterIn(north.id)
        const seal = operation({
          entity: 'letter_seals',
          recordId: newId<'seal'>(),
          patches: [
            { field: 'letterId', to: draft },
            { field: 'sealedBy', to: 'Olga' },
          ],
        })

        // In this order on the device: the line, the seal, the line again.
        const queued = [lineOn(lineId, draft), seal, lineOn(lineId, draft)].map(
          (queuedOperation, place) => ({
            ...queuedOperation,
            recordedAt: new Date(Date.UTC(2026, 11, 6, 9, 0, place)),
          }),
        )

        return outcomes(await send(north.id, queued))
      }

      const onFree = await closedBetween(newId<'letter-line'>())

      // The seal closes the letter, and the second line finds it closed.
      expect(onFree).toEqual([
        { outcome: 'applied', reason: null, fields: [] },
        { outcome: 'applied', reason: null, fields: [] },
        { outcome: 'conflict', reason: 'record_is_fixed', fields: ['status'] },
      ])
      expect(await closedBetween(taken)).toEqual(onFree)
    })

    it('is answered as for a free id when a line out of sight under a fixed letter has the id', async () => {
      const taken = newId<'letter-line'>()
      const fixed = await letterIn(north.id)

      await send(north.id, [lineOn(taken, fixed)])
      await inTenant(north.id, (tx) =>
        tx.update(letters).set({ status: 'sent' }).where(eq(letters.id, fixed)),
      )

      const draft = await letterIn(north.id)
      const withoutTheFixedOne = () => (entity: string) =>
        entity === 'letter_lines' ? sql`${letterLines.letterId} <> ${fixed}` : undefined

      expect(await twice(newId<'letter-line'>(), draft, withoutTheFixedOne)).toEqual(asForAFreeId)
      expect(await twice(taken, draft, withoutTheFixedOne)).toEqual(asForAFreeId)
    })
  })

  // Two transmissions make the same record: the second read it as free, and
  // the first committed it before the second wrote. That id is taken in this
  // tenant and in sight, and the answer is the one to a record that is there.
  it('answers a create whose id another transmission took meanwhile as already there', async () => {
    const noteId = newId<'note'>()
    const racing = serverSync<Courier>({
      rules: probeSyncRules,
      tables: syncTables({ shelves, notes, letters, letterLines }),
      checks: [
        async ({ operation }) => {
          if (operation.recordId === noteId) {
            await admin.query('insert into notes (id, tenant_id, text) values ($1, $2, $3)', [
              noteId,
              north.id,
              'Schneller',
            ])
          }

          return null
        },
      ],
    })
    const answer = await inTenant(north.id, (tx) =>
      racing.applyOperations(
        tx,
        north.id,
        [
          operation({
            entity: 'notes',
            recordId: noteId,
            patches: [{ field: 'text', to: 'Langsamer' }],
          }),
        ],
        courier,
      ),
    )

    expect(outcomes(answer)).toEqual([{ outcome: 'skipped', reason: 'already_there', fields: [] }])
    expect(
      await inTenant(north.id, (tx) =>
        tx.select({ text: notes.text }).from(notes).where(eq(notes.id, noteId)),
      ),
    ).toEqual([{ text: 'Schneller' }])
  })

  it('knows a taken id again in another spelling within the transmission', async () => {
    const taken = newId<'note'>()
    const free = newId<'note'>()

    await send(south.id, [
      operation({ entity: 'notes', recordId: taken, patches: [{ field: 'text', to: 'Süden' }] }),
    ])

    const spelt = (recordId: string) => [
      operation({ entity: 'notes', recordId, patches: [{ field: 'text', to: 'Norden' }] }),
      operation({
        entity: 'notes',
        recordId: recordId.toUpperCase(),
        patches: [{ field: 'text', to: 'Norden' }],
      }),
      operation({
        entity: 'notes',
        recordId: `{${recordId.replaceAll('-', '')}}`,
        patches: [{ field: 'text', to: 'Norden' }],
      }),
    ]

    expect(outcomes(await send(north.id, spelt(taken)))).toEqual(
      outcomes(await send(north.id, spelt(free))),
    )
  })

  it('keeps the letter of a line locked after a create that stood in', async () => {
    const taken = newId<'letter-line'>()
    const other = newId<'letter'>()
    const draft = newId<'letter'>()

    // A line of the tenant under another letter, which the device does not hold.
    await send(north.id, [
      operation({
        entity: 'letters',
        recordId: other,
        patches: [{ field: 'subject', to: 'Intern' }],
      }),
      operation({
        entity: 'letters',
        recordId: draft,
        patches: [{ field: 'subject', to: 'Angebot' }],
      }),
      operation({
        entity: 'letter_lines',
        recordId: taken,
        patches: [
          { field: 'letterId', to: other },
          { field: 'quantity', to: 1 },
        ],
      }),
    ])

    const withoutTheOther = () => (entity: string) =>
      entity === 'letter_lines' ? sql`${letterLines.letterId} <> ${other}` : undefined
    const locked = await inTenant(north.id, async (tx) => {
      const [receipt] = await sync.applyOperations(
        tx,
        north.id,
        [
          operation({
            entity: 'letter_lines',
            recordId: taken,
            patches: [
              { field: 'letterId', to: draft },
              { field: 'quantity', to: 2 },
            ],
          }),
        ],
        courier,
        withoutTheOther,
      )

      expect(receipt?.outcome).toBe('applied')

      // From another connection, while this transaction still runs: the
      // letter is held as a create of a line of its own would hold it.
      return admin.query('select 1 from letters where id = $1 for update nowait', [draft]).then(
        () => false,
        (error: { code?: string }) => error.code === '55P03',
      )
    })

    expect(locked).toBe(true)
  })

  it('answers a second seal of a taken id as for a free one, after its hook closed the letter', async () => {
    const takenSeal = newId<'seal'>()
    const southern = newId<'letter'>()

    await send(south.id, [
      operation({
        entity: 'letters',
        recordId: southern,
        patches: [{ field: 'subject', to: 'Süden' }],
      }),
      operation({
        entity: 'letter_seals',
        recordId: takenSeal,
        patches: [
          { field: 'letterId', to: southern },
          { field: 'sealedBy', to: 'Susi' },
        ],
      }),
    ])

    const sealedTwice = async (
      sealId: string,
      spelt: (id: string) => string = (id) => id,
      narrowing?: () => (entity: string) => ReturnType<typeof sql> | undefined,
    ) => {
      const letterId = newId<'letter'>()
      const seal = (named: string) =>
        operation({
          entity: 'letter_seals',
          recordId: sealId,
          patches: [
            { field: 'letterId', to: named },
            { field: 'sealedBy', to: 'Olga' },
          ],
        })

      await send(north.id, [
        operation({
          entity: 'letters',
          recordId: letterId,
          patches: [{ field: 'subject', to: 'Angebot' }],
        }),
      ])

      return outcomes(
        await inTenant(north.id, (tx) =>
          sync.applyOperations(
            tx,
            north.id,
            [seal(letterId), seal(spelt(letterId))],
            courier,
            narrowing,
          ),
        ),
      )
    }

    expect(await sealedTwice(takenSeal)).toEqual(await sealedTwice(newId<'seal'>()))
    // The second names the letter in capitals: the same letter all the same.
    const inCapitals = (id: string) => id.toUpperCase()

    expect(await sealedTwice(takenSeal, inCapitals)).toEqual(
      await sealedTwice(newId<'seal'>(), inCapitals),
    )

    // A device that holds only open letters: the seal takes its letter out of
    // sight, and the second seal finds none, whichever id it names.
    const openLettersOnly = () => (entity: string) =>
      entity === 'letters' ? sql`${letters.status} = 'draft'` : undefined

    expect(await sealedTwice(takenSeal, undefined, openLettersOnly)).toEqual(
      await sealedTwice(newId<'seal'>(), undefined, openLettersOnly),
    )
  })

  it('sends no version back for a create that stood in, once the record that has the id is in sight', async () => {
    const noteId = newId<'note'>()
    const keptWhileNamed = () => (entity: string) =>
      entity === 'notes' ? sql`${notes.text} not like '%Schlüssel%'` : undefined

    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [{ field: 'text', to: 'Schlüssel unter der Matte' }],
      }),
    ])

    const create = operation({
      entity: 'notes',
      recordId: noteId,
      patches: [{ field: 'text', to: 'Zähler ablesen' }],
    })

    await inTenant(north.id, (tx) =>
      sync.applyOperations(tx, north.id, [create], courier, keptWhileNamed),
    )

    // The same operation again, from a device that now sees every note.
    const [again] = await send(north.id, [create])

    expect(again).toMatchObject({ outcome: 'applied', reason: 'already_seen' })
    expect(again).not.toHaveProperty('version')
  })

  it('still answers a create the person sent twice, in sight, as already there', async () => {
    const noteId = newId<'note'>()
    const create = () =>
      operation({ entity: 'notes', recordId: noteId, patches: [{ field: 'text', to: 'Zähler' }] })

    await send(north.id, [create()])

    expect(outcomes(await send(north.id, [create()]))).toEqual([
      { outcome: 'skipped', reason: 'already_there', fields: [] },
    ])
  })

  // The key over the ids holds for every tenant, and the policies only hide
  // the row of another one (GHSA-g352-hcgf-h75m): a create under its id is
  // answered as one under a free id, and nothing of either tenant changes.
  it('answers a create under an id of another tenant as one under a free id', async () => {
    const noteId = newId<'note'>()

    await send(south.id, [
      operation({ entity: 'notes', recordId: noteId, patches: [{ field: 'text', to: 'Süden' }] }),
    ])

    const [taken, free] = await send(north.id, [
      operation({ entity: 'notes', recordId: noteId, patches: [{ field: 'text', to: 'Norden' }] }),
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [{ field: 'text', to: 'Norden' }],
      }),
    ])

    expect(taken).toMatchObject({ outcome: 'applied', reason: null, fields: [], version: 1 })
    expect(taken?.version).toBe(free?.version)
    expect(
      await inTenant(north.id, (tx) => tx.select().from(notes).where(eq(notes.id, noteId))),
    ).toEqual([])
    expect(
      await inTenant(south.id, (tx) => tx.select().from(notes).where(eq(notes.id, noteId))),
    ).toMatchObject([{ text: 'Süden', version: 1 }])
  })

  // What a transmission made itself is in sight within it, though the
  // narrowing worked out before does not name it: a letter it made takes a
  // line, and a note it made takes a change, in the same queue.
  it('lets a transmission change and fill what it made itself, out of sight or not', async () => {
    const letterId = newId<'letter'>()
    const noteId = newId<'note'>()
    const nothingNew = () => (entity: string) =>
      entity === 'letters' || entity === 'notes' ? sql`false` : undefined

    const answer = await inTenant(north.id, (tx) =>
      sync.applyOperations(
        tx,
        north.id,
        [
          operation({
            entity: 'letters',
            recordId: letterId,
            patches: [{ field: 'subject', to: 'Angebot' }],
          }),
          operation({
            entity: 'letter_lines',
            recordId: newId<'letter-line'>(),
            patches: [
              { field: 'letterId', to: letterId },
              { field: 'quantity', to: 2 },
            ],
          }),
          operation({
            entity: 'notes',
            recordId: noteId,
            patches: [{ field: 'text', to: 'Zähler ablesen' }],
          }),
          operation({
            entity: 'notes',
            recordId: noteId,
            kind: 'update',
            patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Zähler abgelesen' }],
          }),
        ],
        courier,
        nothingNew,
      ),
    )

    expect(outcomes(answer).map(({ outcome }) => outcome)).toEqual([
      'applied',
      'applied',
      'applied',
      'applied',
    ])
    expect(
      await inTenant(north.id, (tx) =>
        tx.select({ text: notes.text }).from(notes).where(eq(notes.id, noteId)),
      ),
    ).toEqual([{ text: 'Zähler abgelesen' }])
  })

  // An operation sent again is answered by its receipt, with the version its
  // record has now; once the person no longer sees the record, without it,
  // since that version would tell of changes by somebody else.
  it('answers an operation sent again without the version of a record out of sight', async () => {
    const noteId = newId<'note'>()
    const made = operation({
      entity: 'notes',
      recordId: noteId,
      patches: [{ field: 'text', to: 'Zähler ablesen' }],
    })
    const outOfSight = () => (entity: string) => (entity === 'notes' ? sql`false` : undefined)

    await send(north.id, [made])
    await inTenant(north.id, (tx) =>
      tx.update(notes).set({ text: 'Zähler abgelesen' }).where(eq(notes.id, noteId)),
    )

    const inSight = await inTenant(north.id, (tx) =>
      sync.applyOperations(tx, north.id, [made], courier),
    )
    const hidden = await inTenant(north.id, (tx) =>
      sync.applyOperations(tx, north.id, [made], courier, outOfSight),
    )

    expect(inSight.map(({ reason, version }) => ({ reason, version }))).toEqual([
      { reason: 'already_seen', version: 2 },
    ])
    expect(hidden.map(({ reason, version }) => ({ reason, version }))).toEqual([
      { reason: 'already_seen', version: undefined },
    ])
  })

  // A create sent again made nothing in this transmission: a change behind it
  // in the same queue sees the record as any other, and one out of sight is
  // answered as missing.
  it('sees a record as any other behind its create sent again', async () => {
    const noteId = newId<'note'>()
    const made = operation({
      entity: 'notes',
      recordId: noteId,
      patches: [{ field: 'text', to: 'Zähler ablesen' }],
    })
    const outOfSight = () => (entity: string) => (entity === 'notes' ? sql`false` : undefined)

    await inTenant(north.id, (tx) => sync.applyOperations(tx, north.id, [made], courier))

    const again = await inTenant(north.id, (tx) =>
      sync.applyOperations(
        tx,
        north.id,
        [
          made,
          operation({
            entity: 'notes',
            recordId: noteId,
            kind: 'update',
            patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Zähler abgelesen' }],
          }),
        ],
        courier,
        outOfSight,
      ),
    )

    expect(outcomes(again).map(({ outcome, reason }) => [outcome, reason])).toEqual([
      ['applied', 'already_seen'],
      ['conflict', 'record_missing'],
    ])
    expect(
      await inTenant(north.id, (tx) =>
        tx.select({ text: notes.text }).from(notes).where(eq(notes.id, noteId)),
      ),
    ).toEqual([{ text: 'Zähler ablesen' }])
  })

  // A line goes out of sight between the read and the write, as when an
  // assignment is taken away meanwhile and the line keeps its version. The
  // write finds it no longer in sight, reads it again, and answers it as one
  // that is not there, as for a line that never was, also though its letter
  // can no longer be compared.
  it('reads a record again that goes out of sight between reading and writing, and answers it as one that is not there', async () => {
    const letterId = newId<'letter'>()
    const lineId = newId<'letter-line'>()
    const outOfSight = () => (entity: string) =>
      entity === 'letter_lines' ? sql`not (select is_called from probe_out_of_sight)` : undefined
    const changing = (recordId: string) =>
      inTenant(north.id, (tx) =>
        sync.applyOperations(
          tx,
          north.id,
          [
            operation({
              entity: 'letter_lines',
              recordId,
              kind: 'update',
              patches: [{ field: 'quantity', from: 3, to: 4711 }],
            }),
          ],
          courier,
          outOfSight,
        ),
      )

    await send(north.id, [
      operation({
        entity: 'letters',
        recordId: letterId,
        patches: [{ field: 'subject', to: 'Angebot' }],
      }),
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        patches: [
          { field: 'letterId', to: letterId },
          { field: 'quantity', to: 3 },
        ],
      }),
    ])
    await admin.query(
      'create sequence probe_out_of_sight; grant usage, select on sequence probe_out_of_sight to public',
    )

    try {
      const goneMeanwhile = await changing(lineId)

      // The check ran on the row, so the line went out of sight in between.
      expect(
        (
          await admin.query<{ called: boolean }>(
            'select is_called as called from probe_out_of_sight',
          )
        ).rows,
      ).toEqual([{ called: true }])

      const never = await changing(newId<'letter-line'>())

      expect(outcomes(goneMeanwhile)).toEqual(outcomes(never))
      expect(outcomes(goneMeanwhile)).toMatchObject([
        { outcome: 'conflict', reason: 'record_missing' },
      ])
    } finally {
      await admin.query('drop sequence probe_out_of_sight')
    }

    expect(
      await inTenant(north.id, (tx) =>
        tx
          .select({ quantity: letterLines.quantity })
          .from(letterLines)
          .where(eq(letterLines.id, lineId)),
      ),
    ).toEqual([{ quantity: 3 }])
  })

  // Whether a person sees a record can depend on what it holds: a note that
  // holds a word is kept from them here. What the conflict found is just what
  // kept the note from them then, and the list shows what it holds now.
  // The list reads each record only in the fields its conflicts are about,
  // one set of fields at a time: two conflicts about different fields of the
  // same record each show what it holds in theirs.
  it('shows each conflict what a record holds in its own fields, though another asks for others', async () => {
    const noteId = newId<'note'>()

    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [
          { field: 'text', to: 'Zähler ablesen' },
          { field: 'tags', to: '["keller"]' },
        ],
      }),
    ])
    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'text', from: 'Zähler prüfen', to: 'Zähler fehlt' }],
      }),
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'tags', from: '["dach"]', to: '["garage"]' }],
      }),
    ])

    const listed = (
      await inTenant(north.id, (tx) => openConflicts(tx, olgaOn('probe-phone'), tablesOfTheSync))
    ).filter((conflict) => conflict.recordId === noteId)

    expect(listed.map(({ found }) => found)).toEqual([
      { text: 'Zähler ablesen' },
      { tags: '["keller"]' },
    ])
  })

  it('shows what a record holds now, never the value its conflict found', async () => {
    const noteId = newId<'note'>()

    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [{ field: 'text', to: 'Schlüssel unter der Matte' }],
      }),
    ])
    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Zähler fehlt' }],
      }),
    ])

    const keptWhileNamed = () => (entity: string) =>
      entity === 'notes' ? sql`${notes.text} not like '%Schlüssel%'` : undefined
    const listed = async () =>
      (
        await inTenant(north.id, (tx) =>
          openConflicts(tx, olgaOn('probe-phone'), tablesOfTheSync, undefined, keptWhileNamed),
        )
      ).filter((conflict) => conflict.recordId === noteId)

    expect(
      (await listed()).map(({ fields, wanted, seen, found }) => ({ fields, wanted, seen, found })),
    ).toEqual([{ fields: [], wanted: {}, seen: {}, found: {} }])

    await inTenant(north.id, (tx) =>
      tx.update(notes).set({ text: 'Zähler abgelesen' }).where(eq(notes.id, noteId)),
    )

    const [shown] = await listed()

    expect(shown).toMatchObject({
      fields: ['text'],
      wanted: { text: 'Zähler fehlt' },
      seen: { text: 'Zähler ablesen' },
      found: { text: 'Zähler abgelesen' },
    })
    expect(JSON.stringify(shown)).not.toContain('Schlüssel')
  })

  it('lists the oldest open conflicts of a device up to the limit, and the next ones after', async () => {
    const recorded = ['2026-10-01T08:00:00Z', '2026-10-01T09:00:00Z', '2026-10-01T10:00:00Z']

    for (const at of recorded) {
      await admin.query(
        `insert into sync_conflicts
           (tenant_id, operation_id, entity, record_id, reason, fields, wanted, seen, found,
            device_id, user_id, recorded_at)
         values ($1, $2, 'notes', $3, 'changed_elsewhere', '{}', '{}', '{}', '{}', 'phone-z', 'olga', $4)`,
        [north.id, newId<'operation'>(), newId<'note'>(), at],
      )
    }

    const first = await inTenant(north.id, (tx) =>
      openConflicts(tx, olgaOn('phone-z'), tablesOfTheSync, 2),
    )

    expect(first.map((conflict) => conflict.recordedAt.toISOString())).toEqual([
      '2026-10-01T08:00:00.000Z',
      '2026-10-01T09:00:00.000Z',
    ])

    await inTenant(north.id, (tx) => closeConflict(tx, first[0]!.id, olgaOn('phone-z')))

    const next = await inTenant(north.id, (tx) =>
      openConflicts(tx, olgaOn('phone-z'), tablesOfTheSync, 2),
    )

    expect(next.map((conflict) => conflict.recordedAt.toISOString())).toEqual([
      '2026-10-01T09:00:00.000Z',
      '2026-10-01T10:00:00.000Z',
    ])
    expect(mostOpenConflicts).toBe(200)
  })

  it('keeps master data to a connection: a change from a device is a conflict, online only', async () => {
    const shelfId = newId<'shelf'>()

    await send(north.id, [
      operation({
        entity: 'shelves',
        recordId: shelfId,
        patches: [{ field: 'label', to: 'Keller' }],
      }),
    ])
    const changed = await send(north.id, [
      operation({
        entity: 'shelves',
        recordId: shelfId,
        kind: 'update',
        patches: [{ field: 'label', from: 'Keller', to: 'Dachboden' }],
      }),
    ])

    expect(outcomes(changed)).toEqual([{ outcome: 'conflict', reason: 'online_only', fields: [] }])
  })

  it('lets a line be written while its letter is a draft, puts in the total, and keeps the line once the letter is sent', async () => {
    const letterId = newId<'letter'>()
    const lineId = newId<'letter-line'>()

    const written = await send(north.id, [
      operation({
        entity: 'letters',
        recordId: letterId,
        patches: [{ field: 'subject', to: 'Angebot' }],
      }),
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        patches: [
          { field: 'letterId', to: letterId },
          { field: 'quantity', to: 3 },
          { field: 'price', to: 250 },
        ],
      }),
    ])

    expect(outcomes(written).map(({ outcome }) => outcome)).toEqual(['applied', 'applied'])
    expect(await inTenant(north.id, (tx) => tx.select().from(letterLines))).toMatchObject([
      { total: 750 },
    ])

    // The total is the server's: a device that sends one is refused it.
    const reaching = await send(north.id, [
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        kind: 'update',
        patches: [{ field: 'total', from: 750, to: 1 }],
      }),
    ])

    expect(outcomes(reaching)).toEqual([
      { outcome: 'conflict', reason: 'set_by_server', fields: ['total'] },
    ])

    // Sent, which only the server does.
    await inTenant(north.id, (tx) =>
      tx.update(letters).set({ status: 'sent' }).where(eq(letters.id, letterId)),
    )

    const late = await send(north.id, [
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        kind: 'update',
        patches: [{ field: 'quantity', from: 3, to: 4 }],
      }),
    ])

    expect(outcomes(late)).toEqual([
      { outcome: 'conflict', reason: 'record_is_fixed', fields: ['status'] },
    ])
  })

  it('asks the letter a line moves to, not the letter it leaves', async () => {
    const sent = newId<'letter'>()
    const draft = newId<'letter'>()
    const lineId = newId<'letter-line'>()

    await send(north.id, [
      operation({ entity: 'letters', recordId: sent, patches: [{ field: 'subject', to: 'Alt' }] }),
      operation({ entity: 'letters', recordId: draft, patches: [{ field: 'subject', to: 'Neu' }] }),
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        patches: [
          { field: 'letterId', to: sent },
          { field: 'price', to: 100 },
        ],
      }),
    ])
    await inTenant(north.id, (tx) =>
      tx.update(letters).set({ status: 'sent' }).where(eq(letters.id, sent)),
    )

    const moved = await send(north.id, [
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        kind: 'update',
        patches: [{ field: 'letterId', from: sent, to: draft }],
      }),
    ])

    expect(outcomes(moved)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
  })

  it('writes what a check of the application left of the values, not what the device sent', async () => {
    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [{ field: 'text', to: 'privat: Code 4711' }],
      }),
    ])

    expect(await inTenant(north.id, (tx) => tx.select().from(notes))).toMatchObject([
      { text: '(privat)' },
    ])
  })

  it('writes what the checks left also for an application that puts in no values of its own', async () => {
    const bare = serverSync<Courier>({
      rules: probeSyncRules,
      tables: syncTables({ shelves, notes, letters, letterLines }),
      checks: [privateText],
    })

    await inTenant(north.id, (tx) =>
      bare.applyOperations(
        tx,
        north.id,
        [
          operation({
            entity: 'notes',
            recordId: newId<'note'>(),
            patches: [{ field: 'text', to: 'privat: Code 4711' }],
          }),
        ],
        courier,
      ),
    )

    expect(await inTenant(north.id, (tx) => tx.select().from(notes))).toMatchObject([
      { text: '(privat)' },
    ])
  })

  it('shows an application every operation of a transmission before the first one writes (opengewerk#1094)', async () => {
    const first = newId<'note'>()
    const second = newId<'note'>()
    const seen: { readonly records: string[]; readonly written: number }[] = []
    const after: number[] = []
    const locking = serverSync<Courier>({
      rules: probeSyncRules,
      tables: syncTables({ shelves, notes, letters, letterLines }),
      beforeOperations: async ({ tx, operations }) => {
        seen.push({
          records: operations.map((given) => given.recordId).sort(),
          written: (
            await tx
              .select()
              .from(notes)
              .where(inArray(notes.id, [first, second]))
          ).length,
        })
      },
      afterOperations: async ({ tx }) => {
        after.push(
          (
            await tx
              .select()
              .from(notes)
              .where(inArray(notes.id, [first, second]))
          ).length,
        )
      },
    })

    await inTenant(north.id, (tx) =>
      locking.applyOperations(
        tx,
        north.id,
        [
          operation({
            entity: 'notes',
            recordId: first,
            patches: [{ field: 'text', to: 'Zähler ablesen' }],
          }),
          operation({
            entity: 'notes',
            recordId: second,
            patches: [{ field: 'text', to: 'Sicherung prüfen' }],
          }),
        ],
        courier,
      ),
    )

    expect(seen).toEqual([{ records: [first, second].sort(), written: 0 }])
    // And once more after the last one wrote (opengewerk#1087).
    expect(after).toEqual([2])
  })

  it('shows an application after a transmission only what it wrote, and nothing of one sent again (opengewerk#1087)', async () => {
    const shown: string[][] = []
    const following = serverSync<Courier>({
      rules: probeSyncRules,
      tables: syncTables({ shelves, notes, letters, letterLines }),
      afterOperations: ({ operations }) => {
        shown.push(operations.map((given) => given.recordId))
      },
    })
    const note = newId<'note'>()
    const elsewhere = newId<'note'>()

    await send(south.id, [
      operation({
        entity: 'notes',
        recordId: elsewhere,
        patches: [{ field: 'text', to: 'Süden' }],
      }),
    ])

    const transmission = [
      operation({
        entity: 'notes',
        recordId: note,
        patches: [{ field: 'text', to: 'Zähler ablesen' }],
      }),
      // Kept as a conflict: nothing was written for it.
      operation({ entity: 'cellars', recordId: newId<'note'>() }),
      // Answered as applied under an id of another tenant, and written by
      // nobody (GHSA-g352-hcgf-h75m).
      operation({
        entity: 'notes',
        recordId: elsewhere,
        patches: [{ field: 'text', to: 'Norden' }],
      }),
    ]

    await inTenant(north.id, (tx) => following.applyOperations(tx, north.id, transmission, courier))

    expect(shown).toEqual([[note]])

    // Sent again, as by a device that lost the connection after the server
    // committed: every operation seen before.
    await inTenant(north.id, (tx) => following.applyOperations(tx, north.id, transmission, courier))

    expect(shown).toEqual([[note]])
  })

  it('lets the application write a new record itself, and only the operation it takes', async () => {
    const taken: string[] = []
    // Writes a note itself, with a text of its own, and leaves every other
    // create to the sync.
    const writing = serverSync<Courier>({
      rules: probeSyncRules,
      tables: syncTables({ shelves, notes, letters, letterLines }),
      insert: async ({ tx, operation: made, values, tenantId }, recordId) => {
        if (made.entity !== 'notes' || values['text'] !== 'selbst') {
          return undefined
        }

        taken.push(recordId)

        // The values it is handed, as the sync would write them.
        const written = await tx
          .insert(notes)
          .values({ id: recordId as never, tenantId, text: values['text'] as string })
          .onConflictDoNothing({ target: notes.id })
          .returning({ id: notes.id })

        return written.length === 0 ? 'taken' : 'written'
      },
    })
    const own = newId<'note'>()
    const plain = newId<'note'>()
    const receipts = await inTenant(north.id, (tx) =>
      writing.applyOperations(
        tx,
        north.id,
        [
          operation({ entity: 'notes', recordId: own, patches: [{ field: 'text', to: 'selbst' }] }),
          operation({
            entity: 'notes',
            recordId: plain,
            patches: [{ field: 'text', to: 'wie immer' }],
          }),
        ],
        courier,
      ),
    )

    expect(outcomes(receipts)).toEqual([
      { outcome: 'applied', reason: null, fields: [] },
      { outcome: 'applied', reason: null, fields: [] },
    ])
    expect(receipts[0]?.version).toEqual(expect.any(Number))
    expect(taken).toEqual([own])

    const { rows } = await admin.query<{ id: string; text: string }>(
      'select id, text from notes where id = any($1)',
      [[own, plain]],
    )

    expect(Object.fromEntries(rows.map((row) => [row.id, row.text]))).toEqual({
      [own]: 'selbst',
      [plain]: 'wie immer',
    })
  })

  it('keeps the operation as a conflict where the application refuses to write it, and writes nothing', async () => {
    const drawn = newId<'note'>()
    const refusing = serverSync<Courier>({
      rules: probeSyncRules,
      tables: syncTables({ shelves, notes, letters, letterLines }),
      // What `complete` writes goes back with the refusal, as a number drawn would.
      complete: async ({ tx, tenantId, values }) => {
        await tx.insert(notes).values({ id: drawn as never, tenantId, text: 'drawn by complete' })

        return values
      },
      insert: () => ({ kind: 'conflict', reason: 'record_missing', fields: ['text'] }),
    })
    const note = newId<'note'>()
    const receipts = await inTenant(north.id, (tx) =>
      refusing.applyOperations(
        tx,
        north.id,
        [operation({ entity: 'notes', recordId: note, patches: [{ field: 'text', to: 'nie' }] })],
        courier,
      ),
    )

    expect(outcomes(receipts)).toEqual([
      { outcome: 'conflict', reason: 'record_missing', fields: ['text'] },
    ])
    expect((await admin.query('select 1 from notes where id = $1', [note])).rows).toEqual([])
    expect((await admin.query('select 1 from notes where id = $1', [drawn])).rows).toEqual([])
  })

  it('answers a taken id the application finds as any taken id, and stands in (GHSA-g352-hcgf-h75m)', async () => {
    const elsewhere = newId<'note'>()

    await send(south.id, [
      operation({
        entity: 'notes',
        recordId: elsewhere,
        patches: [{ field: 'text', to: 'Süden' }],
      }),
    ])

    const asked: string[] = []
    const writing = serverSync<Courier>({
      rules: probeSyncRules,
      tables: syncTables({ shelves, notes, letters, letterLines }),
      insert: async ({ tx, tenantId }, recordId) => {
        asked.push(recordId)

        const written = await tx
          .insert(notes)
          .values({ id: recordId as never, tenantId, text: 'von der Anwendung' })
          .onConflictDoNothing({ target: notes.id })
          .returning({ id: notes.id })

        return written.length === 0 ? 'taken' : 'written'
      },
    })
    const receipts = await inTenant(north.id, (tx) =>
      writing.applyOperations(
        tx,
        north.id,
        [
          operation({
            entity: 'notes',
            recordId: elsewhere,
            patches: [{ field: 'text', to: 'Norden' }],
          }),
        ],
        courier,
      ),
    )

    expect(outcomes(receipts)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
    // Asked for the id of the device, then for the one the create stood in under.
    expect(asked).toHaveLength(2)
    expect(asked[0]).toBe(elsewhere)
    expect(asked[1]).not.toBe(elsewhere)
    expect(
      (await admin.query<{ text: string }>('select text from notes where id = $1', [elsewhere]))
        .rows,
    ).toEqual([{ text: 'Süden' }])
  })

  it('leaves nothing a hook notes under the transaction from a create that stood in (GHSA-g352-hcgf-h75m)', async () => {
    const noted = new WeakMap<object, string[]>()
    const shown: string[][] = []
    const noting = serverSync<Courier>({
      rules: probeSyncRules,
      tables: syncTables({ shelves, notes, letters, letterLines }),
      afterWrite: ({ tx, operation }) => {
        noted.set(tx, [...(noted.get(tx) ?? []), operation.recordId])
      },
      afterOperations: ({ tx }) => {
        shown.push(noted.get(tx) ?? [])
      },
    })
    const note = newId<'note'>()
    const elsewhere = newId<'note'>()

    await send(south.id, [
      operation({
        entity: 'notes',
        recordId: elsewhere,
        patches: [{ field: 'text', to: 'Süden' }],
      }),
    ])
    await inTenant(north.id, (tx) =>
      noting.applyOperations(
        tx,
        north.id,
        [
          operation({
            entity: 'notes',
            recordId: elsewhere,
            patches: [{ field: 'text', to: 'Norden' }],
          }),
          operation({
            entity: 'notes',
            recordId: note,
            patches: [{ field: 'text', to: 'Norden' }],
          }),
        ],
        courier,
      ),
    )

    expect(shown).toEqual([[note]])
  })

  it('refuses the transmission, and does not stand in, when a write beside the record hits a taken id', async () => {
    const elsewhere = newId<'note'>()

    await send(south.id, [
      operation({
        entity: 'notes',
        recordId: elsewhere,
        patches: [{ field: 'text', to: 'Süden' }],
      }),
    ])

    let asked = 0
    const besides = serverSync<Courier>({
      rules: probeSyncRules,
      tables: syncTables({ shelves, notes, letters, letterLines }),
      // A broken application: every note it completes writes a second one
      // under an id another tenant has.
      complete: async ({ tx, tenantId, values }) => {
        asked += 1
        await tx.insert(notes).values({ id: elsewhere, tenantId, text: 'Daneben' } as never)

        return values
      },
    })
    const error = await inTenant(north.id, (tx) =>
      besides.applyOperations(
        tx,
        north.id,
        [
          operation({
            entity: 'notes',
            recordId: newId<'note'>(),
            patches: [{ field: 'text', to: 'Norden' }],
          }),
        ],
        courier,
      ),
    ).catch((thrown: unknown) => thrown)

    // Refused as it always was: the id of the record itself is free, and only
    // a conflict on that id stands in.
    expect(error).toBeInstanceOf(OperationRefused)
    expect(asked).toBe(1)
  })

  it('marks a deleted record instead of removing it, so that a device that was away hears of it', async () => {
    const noteId = newId<'note'>()

    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [{ field: 'text', to: 'Zähler ablesen' }],
      }),
    ])
    const { cursor } = await inTenant(north.id, (tx) => sync.changesSince(tx, 0))
    const deleted = await send(north.id, [
      operation({ entity: 'notes', recordId: noteId, kind: 'delete' }),
    ])

    expect(outcomes(deleted)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])

    const later = await inTenant(north.id, (tx) => sync.changesSince(tx, cursor))
    const rows = later.changes.find((change) => change.entity === 'notes')?.rows ?? []

    expect(rows).toHaveLength(1)
    expect(rows[0]?.['deletedAt']).not.toBeNull()
  })

  it('records an entity nothing in the schema keeps as a conflict, not as an error', async () => {
    // Parcels have a policy and no table in this application.
    const receipts = await send(north.id, [
      operation({
        entity: 'parcels',
        recordId: newId<'parcel'>(),
        patches: [{ field: 'label', to: 'Karton' }],
      }),
    ])

    expect(outcomes(receipts)).toEqual([
      { outcome: 'conflict', reason: 'unknown_entity', fields: [] },
    ])
  })
})

describe('what the application asks of an operation', () => {
  it('refuses the whole transmission over a mistake only the client can make, and names the operation', async () => {
    const fine = operation({
      entity: 'shelves',
      recordId: newId<'shelf'>(),
      patches: [{ field: 'label', to: 'Keller' }],
    })
    const blank = operation({
      entity: 'notes',
      recordId: newId<'note'>(),
      patches: [{ field: 'text', to: '   ' }],
    })

    const refused = await send(north.id, [fine, blank]).catch((error: unknown) => error)

    expect(refused).toBeInstanceOf(OperationRefused)
    expect((refused as OperationRefused).operationId).toBe(blank.id)
    expect((refused as OperationRefused).cause).toBeInstanceOf(UnknownFieldError)
    expect((refused as OperationRefused).message).toBe('Eine Notiz braucht einen Text.')
    // One transaction: the shelf before it is not there either.
    expect(await inTenant(north.id, (tx) => tx.select().from(shelves))).toEqual([])
  })

  it('keeps an operation a check of the application turns down for a person, and lets the rest land', async () => {
    const shelfId = newId<'shelf'>()

    await send(north.id, [
      operation({
        entity: 'shelves',
        recordId: shelfId,
        patches: [{ field: 'label', to: 'Keller' }],
      }),
    ])
    await inTenant(north.id, (tx) =>
      tx.update(shelves).set({ closed: true }).where(eq(shelves.id, shelfId)),
    )

    const receipts = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [
          { field: 'text', to: 'Zähler ablesen' },
          { field: 'shelfId', to: shelfId },
        ],
      }),
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [{ field: 'text', to: 'Licht prüfen' }],
      }),
    ])

    expect(outcomes(receipts)).toEqual([
      { outcome: 'conflict', reason: 'record_is_fixed', fields: ['shelfId'] },
      { outcome: 'applied', reason: null, fields: [] },
    ])
    expect(await inTenant(north.id, (tx) => tx.select().from(notes))).toMatchObject([
      { text: 'Licht prüfen' },
    ])
  })

  it('asks the checks in the order the application gave, with whoever sent the transmission', async () => {
    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [{ field: 'text', to: 'Zähler ablesen' }],
      }),
    ])
    // A blank note is refused by the first check, before the second sees it.
    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [{ field: 'text', to: '' }],
      }),
    ]).catch(() => undefined)

    expect(senders).toEqual(['Olga'])
  })

  it('asks the gate of the parent a deletion takes the record from, whatever its fields name', async () => {
    const sent = newId<'letter'>()
    const draft = newId<'letter'>()
    const lineId = newId<'letter-line'>()

    await send(north.id, [
      operation({ entity: 'letters', recordId: sent, patches: [{ field: 'subject', to: 'Alt' }] }),
      operation({ entity: 'letters', recordId: draft, patches: [{ field: 'subject', to: 'Neu' }] }),
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        patches: [{ field: 'letterId', to: sent }],
      }),
    ])
    await inTenant(north.id, (tx) =>
      tx.update(letters).set({ status: 'sent' }).where(eq(letters.id, sent)),
    )

    // The line of the sent letter, deleted with a field that names the draft.
    const deleted = await send(north.id, [
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        kind: 'delete',
        patches: [{ field: 'letterId', from: sent, to: draft }],
      }),
    ])

    expect(outcomes(deleted)).toEqual([
      { outcome: 'conflict', reason: 'record_is_fixed', fields: ['status'] },
    ])

    const [line] = await inTenant(north.id, (tx) =>
      tx.select().from(letterLines).where(eq(letterLines.id, lineId)),
    )

    expect(line).toMatchObject({ letterId: sent, deletedAt: null })
  })

  it('refuses a field named twice, which the gate would ask with one value and the write take with the other', async () => {
    const sent = newId<'letter'>()
    const draft = newId<'letter'>()
    const lineId = newId<'letter-line'>()

    await send(north.id, [
      operation({ entity: 'letters', recordId: sent, patches: [{ field: 'subject', to: 'Alt' }] }),
      operation({ entity: 'letters', recordId: draft, patches: [{ field: 'subject', to: 'Neu' }] }),
    ])
    await inTenant(north.id, (tx) =>
      tx.update(letters).set({ status: 'sent' }).where(eq(letters.id, sent)),
    )

    const refused = await send(north.id, [
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        patches: [
          { field: 'letterId', to: draft },
          { field: 'letterId', to: sent },
        ],
      }),
    ]).catch((error: unknown) => error)

    expect((refused as OperationRefused).cause).toBeInstanceOf(UnknownFieldError)
    expect((refused as OperationRefused).message).toBe(
      'Dieses Feld steht zweimal in einer Änderung: letterId',
    )
    expect(await inTenant(north.id, (tx) => tx.select().from(letterLines))).toEqual([])
  })

  it('keeps the stamp of the record out of a conflict, whatever fields the change named', async () => {
    const shelfId = newId<'shelf'>()

    await send(north.id, [
      operation({
        entity: 'shelves',
        recordId: shelfId,
        patches: [{ field: 'label', to: 'Keller' }],
      }),
    ])

    // A shelf is changed online only, so this is a conflict on every field it names.
    const changed = await send(north.id, [
      operation({
        entity: 'shelves',
        recordId: shelfId,
        kind: 'update',
        patches: [
          { field: 'label', from: 'Keller', to: 'Boden' },
          { field: 'updatedAt', from: null, to: '2020-01-01T00:00:00.000Z' },
          { field: 'updatedBy', from: null, to: 'olga' },
          { field: 'deviceId', from: null, to: 'probe-phone' },
        ],
      }),
    ])

    expect(outcomes(changed).map(({ outcome }) => outcome)).toEqual(['conflict'])

    const [open] = await inTenant(north.id, (tx) =>
      openConflicts(tx, olgaOn('probe-phone'), tablesOfTheSync),
    )

    expect(Object.keys(open?.found ?? {}).filter((field) => field !== 'label')).toEqual([])

    // And where a conflict written before this kept the stamp, the list leaves it out.
    await admin.query(
      `update sync_conflicts set found = found || '{"updatedAt": "2026-11-08T08:00:00.000Z", "deviceId": "probe-phone"}'::jsonb`,
    )

    const [kept] = await inTenant(north.id, (tx) =>
      openConflicts(tx, olgaOn('probe-phone'), tablesOfTheSync),
    )

    expect(Object.keys(kept?.found ?? {})).toEqual(['label'])
  })

  it('refuses a field the table does not have, with the name of the field', async () => {
    const refused = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [
          { field: 'text', to: 'Zähler ablesen' },
          { field: 'colour', to: 'rot' },
        ],
      }),
    ]).catch((error: unknown) => error)

    expect((refused as OperationRefused).cause).toBeInstanceOf(UnknownFieldError)
    expect((refused as OperationRefused).message).toBe('Unbekanntes Feld: colour')
  })
})

describe('what follows a written operation', () => {
  /** A letter and a seal on it, as a device sends them in one transmission. */
  function letterWithSeal(subject: string, sealedBy?: string) {
    const letterId = newId<'letter'>()
    const sealId = newId<'letter-seal'>()

    return {
      letterId,
      sealId,
      operations: [
        operation({
          entity: 'letters',
          recordId: letterId,
          patches: [{ field: 'subject', to: subject }],
        }),
        operation({
          entity: 'letter_seals',
          recordId: sealId,
          patches: [
            { field: 'letterId', to: letterId },
            ...(sealedBy === undefined ? [] : [{ field: 'sealedBy', to: sealedBy }]),
          ],
        }),
      ],
    }
  }

  it('writes what comes of a seal in the same transaction, and the letter takes no second one', async () => {
    // A device that names somebody else: the server names the sender.
    const { letterId, sealId, operations } = letterWithSeal('Angebot', 'Jemand anderes')

    expect(outcomes(await send(north.id, operations))).toEqual([
      { outcome: 'applied', reason: null, fields: [] },
      { outcome: 'applied', reason: null, fields: [] },
    ])

    const [letter] = await inTenant(north.id, (tx) =>
      tx.select().from(letters).where(eq(letters.id, letterId)),
    )
    const [seal] = await inTenant(north.id, (tx) =>
      tx.select().from(letterSeals).where(eq(letterSeals.id, sealId)),
    )

    expect(letter?.status).toBe('sealed')
    expect(seal?.sealedBy).toBe('Olga')
    // Shown the values as they were written, the name the server put in among them.
    expect(followed).toEqual(['letters:create:', 'letter_seals:create:Olga'])

    // A second seal finds the letter sealed: a conflict, and nothing follows it.
    const second = operation({
      entity: 'letter_seals',
      recordId: newId<'letter-seal'>(),
      patches: [{ field: 'letterId', to: letterId }],
    })

    expect(outcomes(await send(north.id, [second]))).toEqual([
      { outcome: 'conflict', reason: 'record_is_fixed', fields: ['status'] },
    ])
    expect(await inTenant(north.id, (tx) => tx.select().from(letterSeals))).toHaveLength(1)
    expect(followed).toHaveLength(2)
  })

  it('is shown what the checks and the server made of the values, for a change and a deletion too', async () => {
    const noteId = newId<'note'>()
    const letterId = newId<'letter'>()

    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [{ field: 'text', to: 'privat: Schlüssel unter der Matte' }],
      }),
      operation({
        entity: 'letters',
        recordId: letterId,
        patches: [{ field: 'subject', to: 'Rechnung' }],
      }),
      operation({
        entity: 'letter_lines',
        recordId: newId<'letter-line'>(),
        patches: [
          { field: 'letterId', to: letterId },
          { field: 'quantity', to: 3 },
          { field: 'price', to: 250 },
        ],
      }),
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'text', from: '(privat)', to: 'Zähler ablesen' }],
      }),
      operation({ entity: 'notes', recordId: noteId, kind: 'delete' }),
    ])

    expect(followed).toEqual([
      'notes:create:(privat)',
      'letters:create:',
      'letter_lines:create:750',
      'notes:update:Zähler ablesen',
      'notes:delete:',
    ])
  })

  it('is not asked for an operation that was skipped or kept as a conflict', async () => {
    const shelfId = newId<'shelf'>()
    const queued = [
      operation({
        entity: 'shelves',
        recordId: shelfId,
        patches: [{ field: 'label', to: 'Keller' }],
      }),
    ]

    await send(north.id, queued)
    await inTenant(north.id, (tx) =>
      tx.update(shelves).set({ closed: true }).where(eq(shelves.id, shelfId)),
    )
    followed.length = 0

    // The same transmission again, and the same record made by another operation.
    const again = await send(north.id, queued)
    const anew = await send(north.id, [
      operation({
        entity: 'shelves',
        recordId: shelfId,
        patches: [{ field: 'label', to: 'Keller' }],
      }),
    ])
    const onTheClosedShelf = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [
          { field: 'text', to: 'Zu spät' },
          { field: 'shelfId', to: shelfId },
        ],
      }),
    ])

    expect(outcomes(again)).toEqual([{ outcome: 'applied', reason: 'already_seen', fields: [] }])
    expect(outcomes(anew)).toEqual([{ outcome: 'skipped', reason: 'already_there', fields: [] }])
    expect(outcomes(onTheClosedShelf)).toEqual([
      { outcome: 'conflict', reason: 'record_is_fixed', fields: ['shelfId'] },
    ])
    expect(followed).toEqual([])
  })

  it('refuses the transmission with what it throws, naming the operation, and takes back what went before', async () => {
    const before = operation({
      entity: 'notes',
      recordId: newId<'note'>(),
      patches: [{ field: 'text', to: 'Davor' }],
    })
    const { operations } = letterWithSeal('Unzustellbar')
    const seal = operations[1]
    const refused = await send(north.id, [before, ...operations]).catch((error: unknown) => error)

    expect(refused).toBeInstanceOf(OperationRefused)
    expect((refused as OperationRefused).operationId).toBe(seal?.id)
    expect((refused as OperationRefused).message).toBe('Dieser Brief lässt sich nicht zustellen.')
    expect(await inTenant(north.id, (tx) => tx.select().from(notes))).toEqual([])
    expect(await inTenant(north.id, (tx) => tx.select().from(letters))).toEqual([])
    expect(await inTenant(north.id, (tx) => tx.select().from(letterSeals))).toEqual([])
  })
})

/**
 * A gate and a transaction that fixes its record at the same moment
 * (opengewerk#582). Two that merely start together meet only when the timing
 * allows, so one of them holds the letter until the other stands in line
 * behind it.
 */
describe('a gate while its record is being fixed', () => {
  /** A draft with a line on it, as a device sent them. */
  async function draftWithLine() {
    const letterId = newId<'letter'>()
    const lineId = newId<'letter-line'>()

    await send(north.id, [
      operation({
        entity: 'letters',
        recordId: letterId,
        patches: [{ field: 'subject', to: 'Angebot' }],
      }),
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        patches: [
          { field: 'letterId', to: letterId },
          { field: 'quantity', to: 3 },
        ],
      }),
    ])

    return { letterId, lineId }
  }

  it('lets a line wait for a transaction that is sending its letter, and asks the letter it left', async () => {
    const { letterId, lineId } = await draftWithLine()
    let held = () => {}
    let release = () => {}
    const holding = new Promise<void>((resolve) => {
      held = resolve
    })
    const released = new Promise<void>((resolve) => {
      release = resolve
    })

    // Sent in a transaction that has not ended, as an application fixes a
    // record while the line of a device is on its way.
    const sending = inTenant(north.id, async (tx) => {
      await tx.update(letters).set({ status: 'sent' }).where(eq(letters.id, letterId))
      held()
      await released
    })

    try {
      await holding

      const late = send(north.id, [
        operation({
          entity: 'letter_lines',
          recordId: lineId,
          kind: 'update',
          patches: [{ field: 'quantity', from: 3, to: 4 }],
        }),
      ])

      await standingInLine(admin, 1)
      release()
      await sending

      expect(outcomes(await late)).toEqual([
        { outcome: 'conflict', reason: 'record_is_fixed', fields: ['status'] },
      ])
    } finally {
      release()
    }

    expect(
      await inTenant(north.id, (tx) =>
        tx.select({ quantity: letterLines.quantity }).from(letterLines),
      ),
    ).toEqual([{ quantity: 3 }])
  })

  it('lets the second of two seals sent at once wait at the gate, not in a circle with the first', async () => {
    const { letterId } = await draftWithLine()
    const seal = (deviceId: string) =>
      inTenant(
        north.id,
        (tx) =>
          sync.applyOperations(
            tx,
            north.id,
            [
              operation({
                entity: 'letter_seals',
                recordId: newId<'letter-seal'>(),
                patches: [{ field: 'letterId', to: letterId }],
                deviceId,
              }),
            ],
            courier,
          ),
        deviceId,
      )
    const holder = await admin.connect()
    let settled: PromiseSettledResult<readonly OperationReceipt[]>[]

    try {
      await holder.query('begin')
      await holder.query('select id from letters where id = $1 for update', [letterId])

      // Held shared, each would wait for the other once its seal changes the
      // letter, and the database would end one of them with an error.
      const both = [seal('probe-phone'), seal('probe-tablet')]

      await standingInLine(admin, 2)
      await holder.query('commit')
      settled = await Promise.allSettled(both)
    } finally {
      holder.release()
    }

    expect(settled.map((each) => each.status)).toEqual(['fulfilled', 'fulfilled'])
    expect(
      settled
        .flatMap((each) => (each.status === 'fulfilled' ? outcomes(each.value) : []))
        .map(({ outcome, reason }) => `${outcome}:${String(reason)}`)
        .sort(),
    ).toEqual(['applied:null', 'conflict:record_is_fixed'])
    expect(await inTenant(north.id, (tx) => tx.select().from(letterSeals))).toHaveLength(1)
  })
})

describe('two transmissions to the same record (opengewerk#1074)', () => {
  /** A draft with a line of three on it, and a note, as a device sent them. */
  async function records() {
    const letterId = newId<'letter'>()
    const lineId = newId<'letter-line'>()
    const noteId = newId<'note'>()

    await send(north.id, [
      operation({
        entity: 'letters',
        recordId: letterId,
        patches: [{ field: 'subject', to: 'Angebot' }],
      }),
      operation({
        entity: 'letter_lines',
        recordId: lineId,
        patches: [
          { field: 'letterId', to: letterId },
          { field: 'quantity', to: 3 },
        ],
      }),
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [{ field: 'text', to: 'Zähler ablesen' }],
      }),
    ])

    return { letterId, lineId, noteId }
  }

  /**
   * A change that is written in a transaction that has not ended, while a
   * transmission is on its way: it reads what was there before, and its
   * write waits for this one.
   */
  async function whileChanging<Result>(
    change: (tx: TenantTransaction) => Promise<unknown>,
    transmission: () => Promise<Result>,
  ): Promise<Result> {
    let held = () => {}
    let release = () => {}
    const holding = new Promise<void>((resolve) => {
      held = resolve
    })
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    const changing = inTenant(
      north.id,
      async (tx) => {
        await change(tx)
        held()
        await released
      },
      'office',
    )

    let late: Promise<Result> | null = null

    try {
      // A change that fails ends the test with its error, not with a wait.
      await Promise.race([holding, changing])

      late = transmission()
      // Handled from the start: one that fails before it waits is no
      // rejection nobody took (CodeRabbit on #1074).
      late.catch(() => undefined)

      await standingInLine(admin, 1)
      release()
      await changing

      return await late
    } finally {
      release()
      // A wait that failed lets the transmission and the change end before
      // the test does, without hiding the failure that ended it.
      await late?.catch(() => undefined)
      await changing.catch(() => undefined)
    }
  }

  it('keeps a change made in between for a person, instead of writing past it', async () => {
    const { noteId } = await records()

    const receipts = await whileChanging(
      (tx) => tx.update(notes).set({ text: 'Zähler abgelesen' }).where(eq(notes.id, noteId)),
      () =>
        send(north.id, [
          operation({
            entity: 'notes',
            recordId: noteId,
            kind: 'update',
            patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Zähler fehlt' }],
          }),
        ]),
    )

    expect(outcomes(receipts)).toEqual([
      { outcome: 'conflict', reason: 'changed_elsewhere', fields: ['text'] },
    ])
    expect(await inTenant(north.id, (tx) => tx.select({ text: notes.text }).from(notes))).toEqual([
      { text: 'Zähler abgelesen' },
    ])
  })

  it('works out what the server puts in from the record as the change in between left it', async () => {
    const { lineId } = await records()

    const receipts = await whileChanging(
      (tx) => tx.update(letterLines).set({ price: 5 }).where(eq(letterLines.id, lineId)),
      () =>
        send(north.id, [
          operation({
            entity: 'letter_lines',
            recordId: lineId,
            kind: 'update',
            patches: [{ field: 'quantity', from: 3, to: 4 }],
          }),
        ]),
    )

    expect(outcomes(receipts)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
    expect(
      await inTenant(north.id, (tx) =>
        tx
          .select({
            quantity: letterLines.quantity,
            price: letterLines.price,
            total: letterLines.total,
          })
          .from(letterLines),
      ),
    ).toEqual([{ quantity: 4, price: 5, total: 20 }])
  })

  it('takes back what a check wrote in a try that found the record changed, and keeps it of the try that wrote', async () => {
    const { noteId } = await records()

    const receipts = await whileChanging(
      (tx) =>
        tx
          .update(notes)
          .set({ tags: ['eilig'] })
          .where(eq(notes.id, noteId)),
      () =>
        send(north.id, [
          operation({
            entity: 'notes',
            recordId: noteId,
            kind: 'update',
            patches: [{ field: 'text', from: 'Zähler ablesen', to: 'Regal anlegen' }],
          }),
        ]),
    )

    expect(outcomes(receipts)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
    expect(
      await inTenant(north.id, (tx) =>
        tx.select({ id: shelves.id }).from(shelves).where(eq(shelves.label, 'Aus einer Notiz')),
      ),
    ).toHaveLength(1)
  })

  it('checks a record again that changed after it was read, instead of refusing it on what it was (CodeRabbit on #1074)', async () => {
    const { noteId } = await records()
    const judged: string[] = []
    let between: (() => Promise<unknown>) | null = () =>
      inTenant(
        north.id,
        (tx) => tx.update(notes).set({ text: 'Zähler frei' }).where(eq(notes.id, noteId)),
        'office',
      )
    const watching = serverSync<Courier>({
      rules: probeSyncRules,
      tables: syncTables({ shelves, notes, letters, letterLines }),
      checks: [
        async ({ operation, current }) => {
          if (operation.entity !== 'notes' || operation.kind !== 'update') {
            return null
          }

          const read = String(current?.['text'] ?? '')
          judged.push(read)

          // Another transaction changes the note and commits, after this one
          // read it and before it judges it.
          if (between) {
            const change = between
            between = null
            await asSomebodyElse(change)
          }

          return read === 'Zähler ablesen'
            ? { kind: 'conflict', reason: 'record_is_fixed', fields: ['marks'] }
            : null
        },
      ],
    })

    const { receipts, ids } = await inTenant(north.id, async (tx) => {
      const applied = await watching.applyOperations(
        tx,
        north.id,
        [
          operation({
            entity: 'notes',
            recordId: noteId,
            kind: 'update',
            patches: [{ field: 'marks', from: '[]', to: '["Keller"]' }],
          }),
        ],
        courier,
      )
      // The ids of transactions the session holds in the one table of locks
      // of the instance: one, as for a write without a second attempt. An
      // attempt that was rolled back and left open held one more until the
      // end (GHSA-9f85-85g8-g7w3).
      const { rows } = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks
             where locktype = 'transactionid' and pid = pg_backend_pid()`,
      )

      return { receipts: applied, ids: rows[0]?.n }
    })

    expect(outcomes(receipts)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
    expect(judged).toEqual(['Zähler ablesen', 'Zähler frei'])
    expect(ids).toBe(1)
  })

  it('judges a line by the letter it is in once the lock of its letter came, not the one it was read in (CodeRabbit on #1074)', async () => {
    const { letterId, lineId } = await records()
    const otherLetter = newId<'letter'>()

    await send(north.id, [
      operation({
        entity: 'letters',
        recordId: otherLetter,
        patches: [{ field: 'subject', to: 'Nachtrag' }],
      }),
    ])

    // The letter is sealed and the line moved out of it in one transaction,
    // which holds the letter while the transmission waits for it.
    const receipts = whileChanging(
      async (tx) => {
        await tx.update(letters).set({ status: 'sealed' }).where(eq(letters.id, letterId))
        await tx
          .update(letterLines)
          .set({ letterId: otherLetter })
          .where(eq(letterLines.id, lineId))
      },
      () =>
        send(north.id, [
          operation({
            entity: 'letter_lines',
            recordId: lineId,
            kind: 'update',
            patches: [{ field: 'quantity', from: 3, to: 4 }],
          }),
        ]),
    )

    // Not refused for the sealed letter it has left: sent back, as a line that
    // went to another parent while it was written.
    await expect(receipts).rejects.toThrow(OperationRefused)
    await expect(receipts.catch((error: unknown) => (error as Error).cause)).resolves.toMatchObject(
      {
        message: expect.stringContaining('went to another parent'),
      },
    )
  })

  it('sends a transmission back whose record went to another parent while it was written, and takes it the next time', async () => {
    const { lineId } = await records()
    const otherLetter = newId<'letter'>()

    await send(north.id, [
      operation({
        entity: 'letters',
        recordId: otherLetter,
        patches: [{ field: 'subject', to: 'Nachtrag' }],
      }),
    ])

    // One operation, sent again as the device sends it: with its id.
    const quantity = operation({
      entity: 'letter_lines',
      recordId: lineId,
      kind: 'update',
      patches: [{ field: 'quantity', from: 3, to: 4 }],
    })
    const change = () => send(north.id, [quantity])

    // The lock of the first letter is held: waiting for the second as well
    // could wait in a circle with a transmission that holds it.
    const sentBack = whileChanging(
      (tx) =>
        tx.update(letterLines).set({ letterId: otherLetter }).where(eq(letterLines.id, lineId)),
      change,
    )

    await expect(sentBack).rejects.toThrow(OperationRefused)
    await expect(sentBack.catch((error: unknown) => (error as Error).cause)).resolves.toMatchObject(
      {
        message: expect.stringContaining('went to another parent'),
      },
    )

    expect(outcomes(await change())).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
    expect(
      await inTenant(north.id, (tx) =>
        tx
          .select({ letterId: letterLines.letterId, quantity: letterLines.quantity })
          .from(letterLines),
      ),
    ).toEqual([{ letterId: otherLetter, quantity: 4 }])
  })

  it('lands two transmissions with a parent and its child in opposite order, each on what the other left', async () => {
    const { letterId, lineId } = await records()
    const transmit = (deviceId: string, operations: readonly Operation[]) =>
      inTenant(north.id, (tx) => sync.applyOperations(tx, north.id, operations, courier), deviceId)
    const holder = await admin.connect()
    let settled: PromiseSettledResult<readonly OperationReceipt[]>[]
    let watched: Promise<PromiseSettledResult<readonly OperationReceipt[]>[]> | undefined
    let ended = false

    try {
      await holder.query('begin')
      await holder.query('select id from letters where id = $1 for update', [letterId])

      const both = [
        transmit('phone-a', [
          operation({
            entity: 'letters',
            recordId: letterId,
            kind: 'update',
            patches: [{ field: 'subject', from: 'Angebot', to: 'Angebot A' }],
            deviceId: 'phone-a',
          }),
          operation({
            entity: 'letter_lines',
            recordId: lineId,
            kind: 'update',
            patches: [{ field: 'price', from: 0, to: 5 }],
            deviceId: 'phone-a',
          }),
        ]),
        transmit('phone-b', [
          operation({
            entity: 'letter_lines',
            recordId: lineId,
            kind: 'update',
            patches: [{ field: 'quantity', from: 3, to: 4 }],
            deviceId: 'phone-b',
          }),
          operation({
            entity: 'letters',
            recordId: letterId,
            kind: 'update',
            patches: [{ field: 'subject', from: 'Angebot', to: 'Angebot B' }],
            deviceId: 'phone-b',
          }),
        ]),
      ]

      // Taken from the start, and waited for when the wait fails.
      watched = Promise.allSettled(both)

      await standingInLine(admin, 2)
      await holder.query('commit')
      ended = true
      settled = await watched
    } finally {
      // Never back into the pool with the lock still held: the transmissions
      // would wait for it, and the tests after this one with them.
      if (!ended) {
        await holder.query('rollback').catch(() => undefined)
        await watched
      }

      holder.release()
    }

    expect(settled.map((each) => each.status)).toEqual(['fulfilled', 'fulfilled'])
    // Whichever came first: both lines land, one subject does, and the other
    // is kept for a person.
    expect(
      settled
        .flatMap((each) => (each.status === 'fulfilled' ? outcomes(each.value) : []))
        .map(({ outcome, reason }) => `${outcome}:${String(reason)}`)
        .sort(),
    ).toEqual(['applied:null', 'applied:null', 'applied:null', 'conflict:changed_elsewhere'])
    expect(
      await inTenant(north.id, (tx) =>
        tx
          .select({
            quantity: letterLines.quantity,
            price: letterLines.price,
            total: letterLines.total,
          })
          .from(letterLines),
      ),
    ).toEqual([{ quantity: 4, price: 5, total: 20 }])
  })
})

describe('a value of JSON or a list', () => {
  /** The details of a note as a device might write them by hand: keys unsorted, spaces. */
  const written = '{ "rooms": 3, "access": { "via": "Hof", "key": null } }'
  /** The same value in the text `jsonText` writes. */
  const asJsonText = '{"access":{"key":null,"via":"Hof"},"rooms":3}'

  async function noteWithDetails() {
    const noteId = newId<'note'>()

    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        patches: [
          { field: 'text', to: 'Zähler ablesen' },
          { field: 'tags', to: '["Keller", "Zähler"]' },
          { field: 'details', to: written },
        ],
      }),
    ])

    return noteId
  }

  async function refusalOf(patch: { field: string; from?: SyncValue; to: SyncValue }) {
    const noteId = await noteWithDetails()
    const refused = await send(north.id, [
      operation({ entity: 'notes', recordId: noteId, kind: 'update', patches: [patch] }),
    ]).catch((error: unknown) => error)

    expect((refused as OperationRefused).cause).toBeInstanceOf(UnknownFieldError)

    return (refused as OperationRefused).message
  }

  it('writes it from its text into the column, and sends it back as the text jsonText writes', async () => {
    const noteId = await noteWithDetails()

    const [note] = await inTenant(north.id, (tx) => tx.select().from(notes))

    expect(note).toMatchObject({
      id: noteId,
      tags: ['Keller', 'Zähler'],
      details: { rooms: 3, access: { via: 'Hof', key: null } },
    })

    const pulled = await inTenant(north.id, (tx) => sync.changesSince(tx, 0))
    const [row] = pulled.changes.find((change) => change.entity === 'notes')?.rows ?? []

    expect(row).toMatchObject({ tags: '["Keller","Zähler"]', details: asJsonText })
  })

  it('compares what a value is and not how a device wrote it, and keeps a change made elsewhere for a person', async () => {
    const noteId = await noteWithDetails()

    // The device that wrote the note saw its own text, not the server's.
    const changed = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'details', from: written, to: '{"rooms": 4}' }],
        deviceId: 'phone-a',
      }),
    ])
    // A second device still held the first value, in the server's text.
    const stale = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'details', from: asJsonText, to: '{"rooms": 2}' }],
        deviceId: 'phone-b',
      }),
    ])

    expect(outcomes(changed)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
    expect(outcomes(stale)).toEqual([
      { outcome: 'conflict', reason: 'changed_elsewhere', fields: ['details'] },
    ])

    // Read from a row that holds a list beside it, which the merge reads as text as well.
    const [conflict] = await inTenant(north.id, (tx) =>
      openConflicts(tx, olgaOn('phone-b'), tablesOfTheSync),
    )

    expect(conflict).toMatchObject({
      wanted: { details: '{"rooms":2}' },
      seen: { details: asJsonText },
      found: { details: '{"rooms":4}' },
    })
  })

  it('refuses a text that is no JSON, before the merge and for the whole transmission', async () => {
    expect(await refusalOf({ field: 'details', from: written, to: 'drei Räume' })).toBe(
      'Dieses Feld nimmt nur JSON als Text: details',
    )
    expect(await refusalOf({ field: 'details', from: 'nicht gelesen', to: '{}' })).toBe(
      'Dieses Feld nimmt nur JSON als Text: details',
    )
  })

  it('refuses what is not a list for a column of a list, and what is not text', async () => {
    expect(await refusalOf({ field: 'tags', from: '["Keller","Zähler"]', to: '"Keller"' })).toBe(
      'Dieses Feld nimmt nur JSON als Text: tags',
    )
    expect(await refusalOf({ field: 'details', from: asJsonText, to: 4 })).toBe(
      'Dieses Feld nimmt nur JSON als Text: details',
    )
  })

  it('takes a list that is never null as empty for a device that saw nothing in it (opengewerk-haustechnik#451)', async () => {
    const noteId = await noteWithDetails()
    // The device holds the note from before the list came, and sends what it
    // saw there: nothing.
    const marked = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'marks', from: null, to: '["Keller"]' }],
      }),
    ])

    expect(outcomes(marked)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])

    // A list that may be null keeps null as what was seen: there it is a value.
    const bare = newId<'note'>()

    await send(north.id, [
      operation({ entity: 'notes', recordId: bare, patches: [{ field: 'text', to: 'Dach' }] }),
    ])

    const tagged = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: bare,
        kind: 'update',
        patches: [{ field: 'tags', from: null, to: '["Dach"]' }],
      }),
    ])

    expect(outcomes(tagged)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
  })

  it('takes null and the text of null as nothing', async () => {
    const noteId = await noteWithDetails()

    const cleared = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [
          { field: 'details', from: asJsonText, to: 'null' },
          { field: 'tags', from: '["Keller","Zähler"]', to: null },
        ],
      }),
    ])

    // A device that kept the text of null saw nothing there, as the server does.
    const again = await send(north.id, [
      operation({
        entity: 'notes',
        recordId: noteId,
        kind: 'update',
        patches: [{ field: 'details', from: 'null', to: '{"rooms": 1}' }],
      }),
    ])

    expect(outcomes(cleared)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])
    expect(outcomes(again)).toEqual([{ outcome: 'applied', reason: null, fields: [] }])

    const pulled = await inTenant(north.id, (tx) => sync.changesSince(tx, 0))
    const [row] = pulled.changes.find((change) => change.entity === 'notes')?.rows ?? []

    expect(row).toMatchObject({ tags: null, details: '{"rooms":1}' })
  })
})

describe('what a device is sent', () => {
  it('sends nothing of a table the application keeps on the server alone, sync columns or not', async () => {
    await send(north.id, [
      operation({
        entity: 'shelves',
        recordId: newId<'shelf'>(),
        patches: [{ field: 'label', to: 'Keller' }],
      }),
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [{ field: 'text', to: 'Nur für den Server' }],
      }),
    ])

    // The same tables, and an application without a policy for the notes:
    // none of its devices knows them, as none knows the files and absences
    // of the people of a business, and whoever may sync is sent none.
    const { notes: _serverOnly, ...policies } = probePolicies
    const serverOnlyNotes = serverSync<Courier>({
      rules: syncRules(policies),
      tables: syncTables({ shelves, notes, letters, letterLines, letterSeals }),
    })
    const pulled = await inTenant(north.id, (tx) => serverOnlyNotes.changesSince(tx, 0))

    expect(pulled.changes.map((change) => change.entity)).toContain('shelves')
    expect(pulled.changes.map((change) => change.entity)).not.toContain('notes')
  })

  it('sends a tenant its own records and nothing of the tenant next door', async () => {
    await send(north.id, [
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [{ field: 'text', to: 'Nord' }],
      }),
    ])
    await send(south.id, [
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [{ field: 'text', to: 'Süd' }],
      }),
    ])

    const pulled = await inTenant(north.id, (tx) => sync.changesSince(tx, 0))

    expect(pulled.changes.flatMap((change) => change.rows.map((row) => row['text']))).toEqual([
      'Nord',
    ])
  })

  it('narrows an entity for a device that may not hold all of it, and leaves the others whole', async () => {
    const keller = newId<'shelf'>()
    const boden = newId<'shelf'>()

    await send(north.id, [
      operation({
        entity: 'shelves',
        recordId: keller,
        patches: [{ field: 'label', to: 'Keller' }],
      }),
      operation({
        entity: 'shelves',
        recordId: boden,
        patches: [{ field: 'label', to: 'Dachboden' }],
      }),
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [
          { field: 'text', to: 'Im Keller' },
          { field: 'shelfId', to: keller },
        ],
      }),
      operation({
        entity: 'notes',
        recordId: newId<'note'>(),
        patches: [
          { field: 'text', to: 'Auf dem Boden' },
          { field: 'shelfId', to: boden },
        ],
      }),
    ])

    // The device of somebody who works in the cellar, and holds no letters.
    const pulled = await inTenant(north.id, (tx) =>
      sync.changesSince(tx, 0, undefined, (entity) =>
        entity === 'notes'
          ? sql`${notes.shelfId} = ${keller}`
          : entity === 'letters'
            ? nothing
            : undefined,
      ),
    )
    const byEntity = Object.fromEntries(
      pulled.changes.map((change) => [
        change.entity,
        change.rows.map((row) => row['label'] ?? row['text']),
      ]),
    )

    expect(byEntity).toEqual({ shelves: ['Keller', 'Dachboden'], notes: ['Im Keller'] })
  })

  it('stops the cursor at the lowest entity that ran into its limit, and says to come back', async () => {
    const queued: Operation[] = []

    for (const label of ['A', 'B', 'C']) {
      queued.push(
        operation({
          entity: 'shelves',
          recordId: newId<'shelf'>(),
          patches: [{ field: 'label', to: label }],
        }),
      )
    }

    for (const text of ['eins', 'zwei', 'drei']) {
      queued.push(
        operation({
          entity: 'notes',
          recordId: newId<'note'>(),
          patches: [{ field: 'text', to: text }],
        }),
      )
    }

    await send(north.id, queued)

    const first = await inTenant(north.id, (tx) => sync.changesSince(tx, 0, 2))
    const shelfRows = first.changes.find((change) => change.entity === 'shelves')?.rows ?? []

    expect(first.hasMore).toBe(true)
    // The second shelf is where shelves stopped, and nothing behind it is skipped.
    expect(first.cursor).toBe(Number(shelfRows[1]?.['changeSequence']))

    // Asked again until nothing more waits, the way a device pulls.
    const seen = new Set<string>()
    let pull = first
    let pulls = 1

    for (;;) {
      for (const change of pull.changes) {
        for (const row of change.rows) {
          seen.add(String(row['label'] ?? row['text']))
        }
      }

      if (!pull.hasMore) {
        break
      }

      const from = pull.cursor
      pull = await inTenant(north.id, (tx) => sync.changesSince(tx, from, 2))
      pulls += 1
    }

    expect([...seen].sort()).toEqual(['A', 'B', 'C', 'drei', 'eins', 'zwei'])
    expect(pulls).toBeGreaterThan(1)
  })

  /**
   * A pull reads its tables one after the other, each as it was committed
   * when its statement began. A transaction that committed in between could
   * leave a lower number in a table already read and a higher one in a table
   * read after it, and a cursor taken from the higher one skipped the lower
   * for good. The cursor goes no further than the last number handed out
   * before the first read. Standing in for such a commit: a counter set back
   * below a row that is already there.
   */
  it('does not move the cursor past the last number handed out before it read', async () => {
    const shelf = newId<'shelf'>()

    await send(north.id, [
      operation({ entity: 'shelves', recordId: shelf, patches: [{ field: 'label', to: 'Spät' }] }),
    ])

    const { rows } = await admin.query<{ next_value: string }>(
      'select next_value from sync_sequences where tenant_id = $1',
      [north.id],
    )
    const handedOut = Number(rows[0]?.next_value)

    await admin.query('update sync_sequences set next_value = $2 where tenant_id = $1', [
      north.id,
      handedOut - 1,
    ])

    try {
      const pulled = await inTenant(north.id, (tx) => sync.changesSince(tx, handedOut - 1))
      const shelves = pulled.changes.find((change) => change.entity === 'shelves')?.rows ?? []

      // The row is sent, and the cursor stays below it, so it comes again.
      expect(shelves.map((row) => row['id'])).toContain(shelf)
      expect(pulled.cursor).toBe(handedOut - 1)
    } finally {
      await admin.query('update sync_sequences set next_value = $2 where tenant_id = $1', [
        north.id,
        handedOut,
      ])
    }
  })
})
