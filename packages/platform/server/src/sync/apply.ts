import {
  type ConflictReason,
  inOutboxOrder,
  type Operation,
  type OperationId,
  type OperationOutcome,
  type OperationReceipt,
  type RecordState,
  sameValue,
  type SyncRules,
  type SyncValue,
  type TenantId,
} from '@opengewerk/platform-domain'
import {
  and,
  asc,
  eq,
  getTableColumns,
  getTableName,
  gt,
  inArray,
  isNull,
  type SQL,
  sql,
} from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'

import type { TenantTransaction } from '../database/database.js'
import { newId } from '../database/identifier.js'
import { syncConflicts, syncOperations, syncSequences } from '../database/schema/sync.js'
import { leftOnTheServer } from './stamp.js'
import { carriesJson, forColumn, inJsonText, toRecordState, travellingRows } from './tables.js'

/**
 * A mistake only the client can make, which refuses the whole transmission
 * with its sentence. Not a conflict: a conflict is two people disagreeing
 * about a value, this is a device sending something its own form would have
 * refused, or reaching for a field that was never its to set.
 */
export class UnknownFieldError extends Error {}

/**
 * The operation a transmission was refused over, with whatever refused it as
 * the cause.
 *
 * The transmission is still refused as a whole: it runs in one transaction,
 * and what went before this operation is rolled back with it. What this adds
 * is the name. Without it a device could only send the same stack again and
 * get the same answer, for ever, and pulled nothing in the meantime. With it,
 * the device can show the one entry and let a person throw it away.
 */
export class OperationRefused extends Error {
  constructor(
    readonly operationId: OperationId,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = 'OperationRefused'
  }
}

/**
 * How an application answers an operation it will not take, and whose
 * mistake that is.
 *
 * `client` is a mistake only the client can make, because its form asks the
 * same rule before anything is queued: the sentence goes back as a refusal of
 * the whole transmission. `conflict` is about this one operation, two changes
 * that each fit and do not fit together, or a record that is gone: it is kept
 * for a person to decide, and the rest of the transmission lands.
 */
export type SyncRefusal =
  | { readonly kind: 'client'; readonly message: string }
  | {
      readonly kind: 'conflict'
      readonly reason: ConflictReason
      readonly fields: readonly string[]
    }

/** What an application answers that writes a new record itself (`insert`). */
export type SyncInsert = 'written' | 'taken' | SyncRefusal | undefined

/** What a check of the application is shown of one operation. */
export interface SyncCheckContext<Sender> {
  readonly tx: TenantTransaction
  readonly tenantId: TenantId
  readonly operation: Operation
  /** The table the operation's entity is kept in. */
  readonly table: PgTable
  /**
   * What the operation writes, field by field, already in the shape of the
   * columns. A check may take a value out or change one, which is what is
   * written then; one that only asks leaves it alone.
   */
  readonly values: Record<string, unknown>
  /** The record as the server holds it, a record marked as deleted included, or null. */
  readonly current: RecordState | null
  /** Whoever sent the transmission, in the words of the application. */
  readonly sender: Sender
  /**
   * Whether a record is in the sight of whoever sent the transmission: the
   * condition its row has to meet, or nothing where every row is, as the
   * pull narrows it and past what the transmission made itself. A check that
   * reads a record the operation names asks it, so that one out of sight is
   * answered as one that is not there (GHSA-2g8f-93q4-fqj4).
   */
  readonly sees: (entity: string, recordId: string) => SQL | undefined
}

/**
 * One question an application asks of an operation before the database does,
 * so that what a device can break is a conflict about one operation or a
 * sentence, and not the refusal of a check in the database that takes the
 * whole transmission with it and says nothing anybody can act on.
 */
export type SyncCheck<Sender> = (
  context: SyncCheckContext<Sender>,
) => Promise<SyncRefusal | null> | SyncRefusal | null

/** What an application tells the sync on the server about itself. */
export interface SyncApplication<Sender> {
  /** Its policies, and the decision made from them (`syncRules`). */
  readonly rules: SyncRules
  /** Its tables by name (`syncTables`). */
  readonly tables: ReadonlyMap<string, PgTable>
  /**
   * Its checks, in the order they are asked. The first that refuses decides
   * the answer, so the order is behaviour: an operation that breaks two rules
   * is answered with the first of them.
   *
   * A check, like `complete`, may be asked for a try that is taken back
   * afterwards: a change whose record changed meanwhile, a create whose id
   * turns out taken in another tenant (`standIn`). What it writes to the
   * database goes back with the try; what it notes anywhere else it notes for
   * the operation it was handed, and not under the transaction for the end of
   * the transmission, which would keep it for a try that never landed.
   */
  readonly checks?: readonly SyncCheck<Sender>[]
  /**
   * The values the server puts in on the way to the database, after every
   * check has passed: a figure it works out, a number it draws. Drawn in the
   * same transaction as the write, so that a transmission refused afterwards
   * takes it back with it. Asked for a try that may be taken back, as the
   * checks are.
   */
  readonly complete?: (
    context: SyncCheckContext<Sender>,
  ) => Promise<Record<string, unknown>> | Record<string, unknown>
  /**
   * What follows an operation once it is written, in the same transaction:
   * what the application does beyond the one row, a signature that completes
   * a record and writes what comes of it. Shown the values as they were
   * written. Not asked for an operation that was skipped or kept as a
   * conflict. What it throws refuses the transmission like any other error,
   * and takes back what went before; a refusal it can foresee belongs in a
   * check.
   */
  readonly afterWrite?: (context: SyncCheckContext<Sender>) => Promise<void> | void
  /**
   * A record the application makes itself for an operation that creates one,
   * where the sync could not write it: a trace that belongs to a place the
   * sender no longer sees, written through a function of the database that
   * checks for itself what the trace needs. Asked after every check and
   * `complete`, with the values as they would be written, inside the
   * savepoint of the create. It writes the values it is handed, adding at most
   * what the row derives where it is written, as its place; `afterWrite` is
   * shown the values as handed. It answers `written` once it wrote the row under
   * the id of the operation, `taken` where that id is taken, which is
   * answered as any taken id, a refusal as a check gives one where what the
   * row needs is not there, and nothing where the sync writes the row as
   * always. It decides for this one operation: every other operation of the
   * transmission stays within what the sender sees, save the record this
   * transmission made itself, as with every record the sync writes.
   */
  readonly insert?: (
    context: SyncCheckContext<Sender>,
    recordId: string,
  ) => Promise<SyncInsert> | SyncInsert
  /**
   * What the application locks before the first operation of a transmission
   * writes anything (opengewerk#1094), shown every operation of it: the rows
   * its operations will lock or write further down, where another
   * transaction locks such a row first and writes after. Every logged write
   * takes the counter of the sync and the chain of the log, so a
   * transmission that wrote first and came to such a row afterwards would
   * wait for that transaction in a circle, and PostgreSQL would end one of
   * the two. Locked in the order of their ids.
   */
  readonly beforeOperations?: (context: SyncTransmissionContext<Sender>) => Promise<void> | void
  /**
   * What the application does once every operation of a transmission is
   * written, in the same transaction (opengewerk#1087): work that follows
   * many operations alike, done once for all of them instead of after each.
   * Shown only the operations this transmission wrote, and not asked where it
   * wrote none: a transmission sent again finds every operation seen before,
   * and nothing follows it twice. What it throws refuses the transmission
   * like any other error.
   */
  readonly afterOperations?: (context: SyncTransmissionContext<Sender>) => Promise<void> | void
  /**
   * What the application notes about what a conflict keeps of the device,
   * measured once as the conflict is written and kept with it (`keptMarks`),
   * for whatever its narrowing later asks of those values
   * (`ConflictNarrowing.shown`). The list of the conflicts then reads no value
   * again: a device may keep a megabyte in a conflict, and asking up to 200
   * of them anew at every call held the process for seconds. The work falls
   * to the transmission that sent the values, under its limits.
   */
  readonly conflictMarks?: (entity: string, kept: KeptOfTheDevice) => readonly string[]
}

/** A transmission as a whole, before its first operation or after its last. */
export interface SyncTransmissionContext<Sender> {
  readonly tx: TenantTransaction
  readonly tenantId: TenantId
  /** Every operation of it, in the order they are applied. */
  readonly operations: readonly Operation[]
  /** Whoever sent the transmission, in the words of the application. */
  readonly sender: Sender
}

export interface ChangedRows {
  readonly entity: string
  readonly rows: readonly Record<string, unknown>[]
}

/** What has changed since a cursor, and where to ask from next. */
export interface Changes {
  readonly changes: readonly ChangedRows[]
  readonly cursor: number
  readonly hasMore: boolean
}

/**
 * How often an operation is read and decided again because another
 * transaction changed its record in between (opengewerk#1074). Each attempt
 * reads what was committed by then, so a second one finds the record as the
 * other transaction left it; only a record changed again and again within the
 * few milliseconds of one attempt needs more. After the last the transmission
 * is refused, and the device sends it again.
 */
const mostAttempts = 5

/**
 * Up to this many operations a transmission locks each of them; a larger one
 * holds its tenant alone (GHSA-9f85-85g8-g7w3). So it takes at most this many
 * locks and one more, whatever it carries.
 */
export const lockedOneByOne = 64

/** How a transmission keeps an operation from being applied twice at once. */
type Locking = 'each' | 'tenant'

/** A try that found its record changed since it was read (opengewerk#1074). */
class ChangedMeanwhile extends Error {}

/** The id a create names is taken, by a row its insert did not write. */
class IdTaken extends Error {}

/** What one try to write an operation came to: turned down by a check, or written. */
type Tried<Sender> =
  | {
      readonly kind: 'refused'
      readonly reason: ConflictReason
      readonly fields: readonly string[]
      /**
       * Refused by the application after `complete` (`insert`): what the try
       * wrote is taken back, a number drawn included.
       */
      readonly afterComplete?: true
    }
  | {
      readonly kind: 'written'
      readonly context: SyncCheckContext<Sender>
      readonly complete: Readonly<Record<string, unknown>>
    }

/** The sync on the server, bound to one application. */
export interface ServerSync<Sender> {
  /** The table of an entity, or null for a name nothing in the schema has. */
  tableFor(entity: string): PgTable | null
  /**
   * Takes what a device has queued up and decides what becomes of it.
   *
   * In recorded order, and one at a time, because two operations on the same
   * record only make sense in the order they happened. The decision itself is
   * not made here but by the rules, so that a device can work out the same
   * answer before it sends anything and show a conflict rather than discover
   * one.
   *
   * Everything runs inside the caller's transaction. Either the whole
   * transmission lands or none of it does, which is what makes sending it again
   * safe.
   */
  applyOperations(
    tx: TenantTransaction,
    tenantId: TenantId,
    operations: readonly Operation[],
    sender: Sender,
    /**
     * What the person may see of an entity, as a pull narrows it for them
     * (`PullScope.narrow`). A change or a deletion of a record outside it is
     * answered as one of a record that is not there (GHSA-qg23-8ww6-j93h):
     * not applied, without a value of the server in its conflict, and the
     * same whatever the device thought the record held. Otherwise a device
     * could write a record it may not read, and learn from the answer
     * whether a value it guessed is the one there. Asked once the
     * transmission holds its lock, so that it says what holds when the
     * operations are applied, not before the transmission waited.
     */
    narrow?: () =>
      Promise<(entity: string) => SQL | undefined> | ((entity: string) => SQL | undefined),
  ): Promise<readonly OperationReceipt[]>
  /**
   * What has happened since the device last asked.
   *
   * Rows that were marked as deleted come along, which is the entire reason for
   * marking them: a row that had simply been removed would not be among the
   * changes, and a device that was offline would keep it forever.
   *
   * The cursor is the change sequence, which counts in the order transactions
   * commit. A cursor on timestamps would skip a row whose transaction started
   * before the last pull and committed after it.
   *
   * The limit is per entity, so the cursor cannot be the highest sequence
   * seen. One entity with more waiting than fits would then hand the device a
   * cursor taken from another one, and everything between the two numbers
   * would be outside the window on the next pull: gone, without an error and
   * without a hint, and hitting exactly the device that was away for a long
   * time. So the cursor stops at the lowest entity that ran into its limit,
   * and `hasMore` says to come back. Rows above that number arrive a second
   * time, which costs a little and is the right way round: sending a row twice
   * is nothing, losing one is forever.
   *
   * `narrow` keeps rows of an entity away from a device that may not hold
   * them all. The cursor is untouched by it; a row left out is simply not
   * sent, and it will not be sent later either.
   */
  changesSince(
    tx: TenantTransaction,
    since: number,
    limit?: number,
    narrow?: (entity: string) => SQL | undefined,
  ): Promise<Changes>
}

/**
 * The sync on the server for one application (ADR 0010): applying an
 * operation, recording what became of it, and the pull by change sequence.
 *
 * The mechanism is the foundation's and the same for every application. What
 * an application adds is in `SyncApplication`: its rules, its tables, the
 * questions it asks of an operation before the database does, and the values
 * the server puts in. Nothing here knows an entity by name.
 */
export function serverSync<Sender>(application: SyncApplication<Sender>): ServerSync<Sender> {
  const { rules, tables } = application
  const checks = application.checks ?? []

  const tableFor = (entity: string): PgTable | null => tables.get(entity) ?? null

  /**
   * The record an operation's record hangs on, when its policy has a
   * `gateFrom`.
   *
   * A line is the case: whether it may be touched follows from the state of
   * what it belongs to, not from anything on the line. The reference is taken
   * from the operation first and from the stored row second, and the order is
   * what makes moving a line between parents safe. A patch that sets the
   * reference is asking to hang the line on a different parent, so it is that
   * parent which has to be in the open state, not the one it is leaving.
   *
   * Returns null when there is no parent to find. The merge turns that into
   * `record_missing`, which is what it is: a line whose parent is gone belongs
   * to nothing.
   *
   * The parent is locked until the transmission ends (opengewerk#582). Read
   * without a lock, a transaction that is fixing it at the same moment was
   * not waited for: the line was asked against the state from before, and
   * landed after whatever the fixing had read of the lines. With the lock, a
   * line waits for that transaction and is asked against what it left, and a
   * transaction that comes later waits for the line.
   *
   * The lock is the one an update takes, not a shared one. What follows a
   * line in the same transmission often changes the parent: a signature
   * writes its record down. Two transmissions that each held the parent
   * shared and then wanted to change it would wait for each other in a
   * circle; with this lock the second waits at the gate and finds the parent
   * as the first left it.
   */
  async function parentFor(
    tx: TenantTransaction,
    operation: Operation,
    current: RecordState | null,
    sees: Sees,
  ): Promise<RecordState | null> {
    const inherited = rules.policyFor(operation.entity)?.gateFrom
    const reference = parentReference(operation, current)

    if (!inherited || reference === null) {
      return null
    }

    const table = tableFor(inherited.entity)

    if (!table) {
      throw new Error(
        `The policy of ${operation.entity} names an entity nothing knows: ${inherited.entity}`,
      )
    }

    const id = (getTableColumns(table) as Record<string, PgColumn>)['id']

    if (!id) {
      throw new Error(`The table ${inherited.entity} has no id to find a record by`)
    }

    // As the person may see it (GHSA-284x-98pp-pwh3): a parent out of sight
    // is one that is not there, and nothing is made under it.
    const kept = sees(inherited.entity, reference)
    const found = await tx
      .select()
      .from(table)
      .where(kept === undefined ? eq(id, reference) : and(eq(id, reference), kept))
      .for('no key update')

    return found[0] ? toRecordState(table, found[0] as Record<string, unknown>) : null
  }

  /**
   * The id of the record the operation's record hangs on, by its policy's
   * `gateFrom`, or null where there is none.
   *
   * A deletion writes none of its fields and takes the record from the
   * parent it is under: that parent decides. Asked for the one a field of the
   * deletion named, the line of a sent letter was deleted by naming a draft.
   */
  function parentReference(operation: Operation, current: RecordState | null): string | null {
    const inherited = rules.policyFor(operation.entity)?.gateFrom

    if (!inherited) {
      return null
    }

    const patched =
      operation.kind === 'delete'
        ? undefined
        : operation.patches.find((patch) => patch.field === inherited.reference)
    const reference = patched ? patched.to : (current?.[inherited.reference] ?? null)

    return typeof reference === 'string' ? reference : null
  }

  /**
   * The columns an operation may write, refusing the ones it may not.
   *
   * The second guard against a reserved field, after the merge. Not redundant:
   * the merge decides, this one writes, and a path that reaches the write
   * without passing the decision would otherwise put the value in. The fields
   * the server reserves are exactly the ones where that must not happen
   * quietly, so the cheaper of the two checks sits where it cannot be skipped.
   */
  function columnsFor(table: PgTable, fields: readonly string[]): Record<string, PgColumn> {
    const columns = getTableColumns(table) as Record<string, PgColumn>
    const picked: Record<string, PgColumn> = {}

    for (const field of fields) {
      if (rules.isSetByServer(getTableName(table), field)) {
        // Not a conflict, a mistake in the client. A conflict is two people
        // disagreeing about a value; this is a device reaching for something
        // that was never its to set.
        throw new UnknownFieldError(`Dieses Feld setzt der Server: ${field}`)
      }

      const column = columns[field]

      if (!column) {
        throw new UnknownFieldError(`Unbekanntes Feld: ${field}`)
      }

      picked[field] = column
    }

    return picked
  }

  /**
   * What an operation has to be before anything is decided about it or
   * written down, refusing it as a mistake of the client otherwise.
   *
   * A field named twice was asked for its first value and written with its
   * last, so a line passed the gate of an open letter and landed under a
   * fixed one.
   */
  function formed(operation: Operation): void {
    const named = new Set<string>()

    for (const patch of operation.patches) {
      if (named.has(patch.field)) {
        throw new UnknownFieldError(`Dieses Feld steht zweimal in einer Änderung: ${patch.field}`)
      }

      named.add(patch.field)
    }
  }

  /**
   * The operation with what it brings for a column of JSON or a list in the
   * text `jsonText` writes, `from` as well as `to`, so that the merge compares
   * values and not how a device wrote them (`inJsonText`).
   *
   * A text that is no such value is a mistake only the client can make: the
   * text it patches comes from the server or from `jsonText`.
   */
  function withJsonText(table: PgTable, operation: Operation): Operation {
    const columns = getTableColumns(table) as Record<string, PgColumn>

    return {
      ...operation,
      patches: operation.patches.map((patch) => {
        const column = columns[patch.field]

        if (!column || !carriesJson(column)) {
          return patch
        }

        // A list that is never null was empty for a device that saw nothing
        // in it: it holds the row from before the column came, and the column
        // came empty (opengewerk-haustechnik#451). Read as null, every first
        // change to it from such a device would be a conflict.
        const from =
          patch.from === null && column.dataType === 'array' && column.notNull
            ? '[]'
            : inJsonText(column, patch.from)
        const to = inJsonText(column, patch.to)

        if (from === undefined || to === undefined) {
          throw new UnknownFieldError(`Dieses Feld nimmt nur JSON als Text: ${patch.field}`)
        }

        return { ...patch, from, to }
      }),
    }
  }

  /**
   * The version a record has now, for the receipt of an operation applied to
   * it (opengewerk#959); none for a table or row this server does not hold.
   */
  async function versionNow(
    tx: TenantTransaction,
    entity: string,
    recordId: string,
    kept?: SQL,
  ): Promise<number | undefined> {
    const table = tableFor(entity)
    const columns = table ? (getTableColumns(table) as Record<string, PgColumn>) : {}
    const id = columns['id']
    const version = columns['version']

    if (!table || !id || !version) {
      return undefined
    }

    const [row] = await tx
      .select({ version })
      .from(table)
      .where(kept === undefined ? eq(id, recordId) : and(eq(id, recordId), kept))

    return typeof row?.version === 'number' ? row.version : undefined
  }

  /**
   * The answer to a create under an id that is taken where the person cannot
   * look: by a record of the tenant out of their sight, or by one of another
   * tenant, which the key over every tenant finds (GHSA-w67h-gjjv-8499,
   * GHSA-g352-hcgf-h75m). Answered as the same create under an id nobody has
   * would be: that create is applied under a fresh id, with every check,
   * trigger and `afterWrite` it would meet, and taken back whole, and its
   * receipt is kept for the operation the device sent. Nothing of it stays,
   * and nothing is written to the record that holds the id.
   *
   * This does not hide the id for good. The record is not in the next pull,
   * a change to it is answered as one to a record that is not there, and the
   * same operation sent again finds no version. What it takes away is the
   * answer to the create itself, which until now said in one step whether
   * the id was taken.
   *
   * Kept apart from what the transmission made (`standIns`): a record out of
   * sight does not come into sight because the device pretended to make it.
   * And run on a transaction object of its own over the same connection: the
   * savepoint takes back what it wrote in the database, and whatever a check
   * or a hook of the application notes under the transaction object, a draft
   * to refresh at the end, stays with that object and goes with it.
   */
  async function standIn(
    tx: TenantTransaction,
    tenantId: TenantId,
    sent: Operation,
    operation: Operation,
    sender: Sender,
    locking: Locking,
    sees: Sees,
  ): Promise<OperationReceipt> {
    // The parent as it is before, read and locked outside the savepoint: a
    // create of its own holds that lock to the end of the transaction, and
    // so does this one.
    const before = await parentFor(tx, operation, null, sees)

    await tx.execute(sql`savepoint opengewerk_sync_stand_in`)

    let stood: OperationReceipt
    let left: StandingState | null = null
    const shadowId = newId<'record'>()

    try {
      const apart = new Proxy(tx, {})

      stood = await applyOne(
        apart,
        tenantId,
        { ...sent, id: newId<'operation'>(), recordId: shadowId },
        sender,
        locking,
        sees,
        true,
      )

      // The row the create left under the fresh id, before it is taken back:
      // what a second create of the id in this transmission is decided on,
      // as one of a record made here would be (`stoodIn`).
      const table = tableFor(operation.entity)
      const id = table ? (getTableColumns(table) as Record<string, PgColumn>)['id'] : undefined

      if (stood.outcome === 'applied' && table && id) {
        const [row] = await apart.select().from(table).where(eq(id, shadowId))
        const state = row ? toRecordState(table, row as Record<string, unknown>) : null

        // And its parent as the create and its hooks left it: a seal that
        // closes its letter, as a create of a record made here would have.
        left =
          state === null
            ? null
            : { row: state, before, after: await parentFor(apart, operation, state, sees) }
      }
    } finally {
      await tx.execute(sql`rollback to savepoint opengewerk_sync_stand_in`)
      await tx.execute(sql`release savepoint opengewerk_sync_stand_in`)
    }

    // An applied create is kept under the fresh id: sent again, it finds no
    // version, even once the record that has the id comes into sight, since
    // nothing of it was written there. A conflict is kept under the id the
    // device sent, which is where its list shows it.
    const receipt = await record(
      application.conflictMarks,
      tx,
      tenantId,
      stood.outcome === 'applied' ? { ...operation, recordId: shadowId } : operation,
      {
        outcome: stood.outcome,
        reason: stood.reason,
        fields: stood.fields,
        current: null,
        version: stood.version,
      },
    )

    standIns.add(receipt)

    if (left !== null) {
      standingStates.set(receipt, left)
    }

    return receipt
  }

  async function applyOne(
    tx: TenantTransaction,
    tenantId: TenantId,
    sent: Operation,
    sender: Sender,
    locking: Locking,
    sees: Sees,
    standingIn = false,
    stoodIn: ReadonlyMap<string, StandingState> = new Map(),
  ): Promise<OperationReceipt> {
    // The marks of a conflict, measured once: a create that stands in writes
    // its conflict only to take it back, and `standIn` keeps the one that
    // stays, measured then.
    const marksOf = standingIn ? undefined : application.conflictMarks

    // One at a time for one operation, until the transaction ends. The
    // question below was asked without it: a device that sent its queue again
    // while the first transmission was still being applied found no receipt,
    // applied the operation a second time and failed on the receipt of the
    // first, and the whole transmission was refused over an operation that
    // had been taken (opengewerk-haustechnik#31). Now the second waits here,
    // asks once the first is through and is told what became of it. A large
    // transmission holds its tenant alone instead (`applyOperations`).
    //
    // The lock is on the id, written the one way a uuid is, so that the same
    // id in capitals meets it too, in a key space of its own beside the named
    // locks of the foundation. Two transmissions take their locks in the same
    // order, the one of the outbox they came from (`inOutboxOrder`), so they
    // do not wait for each other in a circle.
    if (locking === 'each') {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('opengewerk.sync_operation'), hashtext((${sent.id})::uuid::text))`,
      )
    }

    const seen = await tx
      .select({
        outcome: syncOperations.outcome,
        entity: syncOperations.entity,
        recordId: syncOperations.recordId,
      })
      .from(syncOperations)
      .where(eq(syncOperations.id, sent.id))

    const already = seen[0]

    if (already) {
      // The receipt is the whole answer to "the same transmission twice". A
      // device that lost the connection after the server committed sends its
      // queue again, and that is the ordinary case, not the exception. For one
      // applied, the version its record has now, which holds it
      // (opengewerk#959), of the record it was applied to then; none for a
      // record the person no longer sees (GHSA-qg23-8ww6-j93h), whose
      // version would say that somebody else changed it.
      const version =
        already.outcome === 'applied'
          ? await versionNow(
              tx,
              already.entity,
              already.recordId,
              sees(already.entity, already.recordId),
            )
          : undefined

      return {
        operationId: sent.id,
        outcome: already.outcome,
        reason: 'already_seen',
        fields: [],
        ...(version === undefined ? {} : { version }),
      }
    }

    const table = tableFor(sent.entity)

    if (!table) {
      return await record(marksOf, tx, tenantId, sent, {
        outcome: 'conflict',
        reason: 'unknown_entity',
        fields: [],
      })
    }

    const columns = getTableColumns(table) as Record<string, PgColumn>
    const id = columns['id']

    if (!id) {
      throw new Error(`The table ${sent.entity} has no id to find a record by`)
    }

    const operation = withJsonText(table, sent)

    formed(operation)

    // Read, decided and written as one step that holds only while nothing
    // else changes the record in between (opengewerk#1074). Read without a
    // lock, two transmissions to the same record both saw the same state, and
    // the later one wrote past what the earlier had changed: a change was lost
    // without a conflict, or a rule over two fields broke only at the write
    // and took the whole transmission along. A lock on the read is not the
    // way out; it waited in a circle with the counter of changes and with
    // the parent `parentFor` locks. So a change or a deletion is written only
    // onto the version it was decided on. If that version is gone, another
    // transaction changed the record and committed since, and the operation
    // is read, decided and checked again on what it left. The write waits for
    // a transaction that holds the row, as it did before, and takes no lock
    // the old one did not take.
    let firstParent: string | null = null

    // Whether the record changed since it was read at the start of a try.
    const changedSinceRead = async (db: TenantTransaction, read: RecordState): Promise<boolean> =>
      (await versionNow(db, operation.entity, operation.recordId)) !== read['version']
    const changedEveryTime = (cause?: unknown) =>
      new Error(
        `The record ${operation.recordId} changed under every one of ${String(mostAttempts)} attempts`,
        cause === undefined ? undefined : { cause },
      )

    for (let attempt = 1; ; attempt += 1) {
      // Without a condition on `deletedAt`, unlike a route, and that is the
      // point: a deleted row has to be found here. It is what turns a repeated
      // create into a `skip` instead of a primary key collision, and what lets
      // the merge tell "never existed" apart from "deleted since". The merge
      // refuses the deleted row itself; leaving it out of the query would hide
      // it.
      //
      // A record the person may not see is one that is not there for a change
      // or a deletion (`narrow`), read in the same statement as the record, so
      // that what is decided on is what the person saw; a create keeps finding
      // it, which is what makes a repeated create a skip.
      const kept =
        operation.kind === 'create' ? undefined : sees(operation.entity, operation.recordId)
      const found = await tx
        .select()
        .from(table)
        .where(
          kept === undefined ? eq(id, operation.recordId) : and(eq(id, operation.recordId), kept),
        )
      const current = found[0] ? toRecordState(table, found[0] as Record<string, unknown>) : null
      const parent = parentReference(operation, current)

      // A record that went to another parent while it was being written: the
      // lock of the first is held, and waiting for the second as well could
      // wait in a circle with a transmission that holds the second and wants
      // the first. The transmission goes back to the device, which sends it
      // again (CodeRabbit on #1074). A record gone out of sight since the
      // first try has no parent to compare; it is one that is not there.
      if (attempt === 1) {
        firstParent = parent
      } else if (current !== null && parent !== firstParent) {
        throw new Error(
          `The record ${operation.recordId} went to another parent while it was being written`,
        )
      }

      // A create of an id this transmission stood in for already: as a create
      // of a record it made itself would be, the record found again.
      const stood =
        operation.kind === 'create'
          ? stoodIn.get(keyOf(operation.entity, operation.recordId))
          : undefined
      const repeated = stood !== undefined

      // A create under an id the tenant has, out of the person's sight: not
      // the device's own create arriving twice, which it sees.
      if (
        operation.kind === 'create' &&
        !repeated &&
        current !== null &&
        !(await inSight(
          tx,
          table,
          id,
          operation.recordId,
          sees(operation.entity, operation.recordId),
        ))
      ) {
        return await standIn(tx, tenantId, sent, operation, sender, locking, sees)
      }

      // A repeated create is decided on the row the create that stood in
      // left, and never on the one that has the id: nothing of that row, not
      // even the parent it hangs on, goes into the answer.
      const parentRecord = !repeated
        ? await parentFor(tx, operation, current, sees)
        : asLeft(stood, await parentFor(tx, operation, stood.row, sees))

      // The lock of the parent may have been waited for, and under read
      // committed the record, read before it, is then older than the parent
      // read after it: a line read in one letter, judged by the letter it has
      // left since (CodeRabbit on #1074). A record that changed meanwhile is
      // read again.
      if (
        !repeated &&
        parentRecord !== null &&
        current !== null &&
        (await changedSinceRead(tx, current))
      ) {
        if (attempt >= mostAttempts) {
          throw changedEveryTime()
        }

        continue
      }

      // Decided on the row the create that stood in left, as a second create
      // of a record made here is decided on that record, and nothing of the
      // row that has the id goes into a conflict.
      if (repeated) {
        const again = rules.decideMerge(operation, stood.row, parentRecord)

        return await record(
          marksOf,
          tx,
          tenantId,
          operation,
          again.outcome === 'conflict'
            ? { outcome: 'conflict', reason: again.reason, fields: again.fields, current: null }
            : {
                outcome: 'skipped',
                reason: again.outcome === 'skip' ? again.reason : 'already_there',
                fields: [],
              },
        )
      }

      const decision = rules.decideMerge(operation, current, parentRecord)

      if (decision.outcome === 'skip') {
        return await record(marksOf, tx, tenantId, operation, {
          outcome: 'skipped',
          reason: decision.reason,
          fields: [],
        })
      }

      if (decision.outcome === 'conflict') {
        return await record(marksOf, tx, tenantId, operation, {
          outcome: 'conflict',
          reason: decision.reason,
          fields: decision.fields,
          current,
        })
      }

      // Checked, completed and written in a savepoint of its own (CodeRabbit
      // on #1074): a try that finds the record changed is taken back whole,
      // with whatever the checks and `complete` wrote for it, a number drawn
      // included, before the next one reads again. A create has a savepoint
      // of its own below, for an id taken in another tenant. The savepoint is
      // set in SQL and in the same transaction object: the transaction of a
      // tenant is a connection with its own BEGIN, on which a nested
      // transaction of drizzle would commit it, and the hooks keep what they
      // note under that object.
      const tryWrite = async (db: TenantTransaction): Promise<Tried<Sender>> => {
        const patched = columnsFor(
          table,
          operation.patches.map((patch) => patch.field),
        )
        const values: Record<string, unknown> = {}

        for (const patch of operation.patches) {
          const column = patched[patch.field]
          if (column) {
            values[patch.field] = forColumn(column, patch.to)
          }
        }

        const context: SyncCheckContext<Sender> = {
          tx: db,
          tenantId,
          operation,
          table,
          values,
          current,
          sender,
          sees,
        }

        for (const check of checks) {
          const refusal = await check(context)

          if (refusal === null) {
            continue
          }

          // A refusal judged on the record as it was read (CodeRabbit on
          // #1074): one another transaction changed since is read and checked
          // again, and a change that holds on what it left is not turned away.
          if (current !== null && (await changedSinceRead(db, current))) {
            throw new ChangedMeanwhile()
          }

          if (refusal.kind === 'client') {
            throw new UnknownFieldError(refusal.message)
          }

          return { kind: 'refused', reason: refusal.reason, fields: refusal.fields }
        }

        const complete = application.complete ? await application.complete(context) : values

        // The application may write a new record itself (`insert`).
        const ownWrite =
          operation.kind === 'create' && application.insert
            ? await application.insert({ ...context, values: complete }, operation.recordId)
            : undefined

        if (ownWrite === 'taken') {
          throw new IdTaken()
        }

        // Anything else than these four is a mistake of the application, and
        // no row the receipt could stand for.
        const said: unknown = ownWrite

        if (
          said !== undefined &&
          said !== 'written' &&
          said !== 'taken' &&
          (typeof said !== 'object' ||
            said === null ||
            !['conflict', 'client'].includes((said as { kind?: unknown }).kind as string))
        ) {
          throw new Error(`The application answered a create with ${String(said)}`)
        }

        // Refused as a check refuses: the one operation, in words or as a conflict.
        if (typeof ownWrite === 'object') {
          if (ownWrite.kind === 'client') {
            throw new UnknownFieldError(ownWrite.message)
          }

          return {
            kind: 'refused',
            reason: ownWrite.reason,
            fields: ownWrite.fields,
            afterComplete: true,
          }
        }

        if (operation.kind === 'create' && ownWrite === undefined) {
          // Only a conflict on the id of this very row: the key holds for
          // every tenant, and a row of another one, or one another
          // transmission committed since it was read, leaves nothing written
          // and no error. Any other write that runs into a key is refused as
          // it always was.
          const inserted = await db
            .insert(table)
            .values({ ...complete, id: operation.recordId, tenantId } as never)
            .onConflictDoNothing({ target: id })
            .returning({ id })

          if (inserted.length === 0) {
            throw new IdTaken()
          }
        } else if (operation.kind !== 'create') {
          const decidedOn = current?.['version']
          // Still in sight as well (`narrow`): an assignment taken away after
          // the read leaves the version as it was, and the write would land on
          // a record the person no longer sees. It is then read again, and is
          // one that is not there.
          const unchanged = and(
            eq(id, operation.recordId),
            columns['version'] && typeof decidedOn === 'number'
              ? eq(columns['version'], decidedOn)
              : undefined,
            kept,
          )
          const written = await db
            .update(table)
            // A deletion marks the record and does not remove it. A row that
            // is gone is a row a device that was offline never hears about
            // again.
            .set((operation.kind === 'delete' ? { deletedAt: new Date() } : complete) as never)
            .where(unchanged)
            .returning({ id })

          if (written.length === 0) {
            throw new ChangedMeanwhile()
          }
        }

        return { kind: 'written', context, complete }
      }

      let tried: Tried<Sender>

      if (operation.kind === 'create') {
        // In a savepoint of its own, for the one refusal that is about no
        // value the device sent: the id is taken, in another tenant or by a
        // transmission that committed since the record was read.
        await tx.execute(sql`savepoint opengewerk_sync_create`)

        try {
          tried = await tryWrite(tx)
        } catch (error) {
          // Never inside a create that stands in already, under an id drawn
          // for it, which nothing can have taken.
          if (standingIn || !(error instanceof IdTaken)) {
            throw error
          }

          await tx.execute(sql`rollback to savepoint opengewerk_sync_create`)
          await tx.execute(sql`release savepoint opengewerk_sync_create`)

          // Taken by a row the policies show since it was read: another
          // transmission made the record and committed in between. Read and
          // decided again, as a record that is there, in sight or out of it.
          // A row the policies hide, of another tenant or of an area the
          // person is not in, stands in as before.
          const [here] = await tx.select({ id }).from(table).where(eq(id, operation.recordId))

          if (here !== undefined && attempt < mostAttempts) {
            continue
          }

          return await standIn(tx, tenantId, sent, operation, sender, locking, sees)
        }

        // A refusal after `complete` takes back what the try wrote (`insert`).
        if (tried.kind === 'refused' && tried.afterComplete === true) {
          await tx.execute(sql`rollback to savepoint opengewerk_sync_create`)
        }

        await tx.execute(sql`release savepoint opengewerk_sync_create`)
      } else {
        await tx.execute(sql`savepoint opengewerk_sync_try`)

        try {
          tried = await tryWrite(tx)
          await tx.execute(sql`release savepoint opengewerk_sync_try`)
        } catch (error) {
          if (!(error instanceof ChangedMeanwhile)) {
            throw error
          }

          await tx.execute(sql`rollback to savepoint opengewerk_sync_try`)
          // And let go of it: rolled back to, a savepoint stays open, and the
          // next attempt opened its own inside it. Each attempt left one more
          // level whose id took a place in the one table of locks of the
          // instance until the transmission ended (GHSA-9f85-85g8-g7w3).
          await tx.execute(sql`release savepoint opengewerk_sync_try`)

          if (attempt >= mostAttempts) {
            throw changedEveryTime(error)
          }

          continue
        }
      }

      if (tried.kind === 'refused') {
        return await record(marksOf, tx, tenantId, operation, {
          outcome: 'conflict',
          reason: tried.reason,
          fields: tried.fields,
          current,
        })
      }

      if (application.afterWrite) {
        await application.afterWrite({ ...tried.context, tx, values: tried.complete })
      }

      return await record(marksOf, tx, tenantId, operation, {
        outcome: 'applied',
        reason: null,
        fields: [],
        // As the triggers and `afterWrite` left the row (opengewerk#959). The
        // lock of its write holds until the end of the transaction, so nothing
        // else has changed it since.
        version: await versionNow(tx, operation.entity, operation.recordId),
      })
    }
  }

  return {
    tableFor,

    async applyOperations(tx, tenantId, operations, sender, narrowing) {
      const receipts: OperationReceipt[] = []
      const ordered = inOutboxOrder(operations)

      // A transmission locks each of its operations (`applyOne`) up to a few
      // dozen of them; a larger one holds the transmissions of its tenant
      // alone instead, under one lock (GHSA-9f85-85g8-g7w3). Each lock is one
      // of the one table of locks every session of the instance shares, and
      // a transmission of two thousand operations took two thousand of them.
      // Its first write waits for the counter of the tenant anyway, so alone
      // it waits little longer than before. A smaller transmission takes the
      // lock of the tenant shared, so that it and a large one with the same
      // operation, the same queue sent again, still wait for each other.
      // Taken before anything else of the transmission, the lock of the
      // tenant waits holding nothing, and no circle can close over it.
      const locking: Locking = ordered.length > lockedOneByOne ? 'tenant' : 'each'

      await tx.execute(
        locking === 'tenant'
          ? sql`select pg_advisory_xact_lock(hashtext('opengewerk.sync_transmission'), hashtext((${tenantId})::uuid::text))`
          : sql`select pg_advisory_xact_lock_shared(hashtext('opengewerk.sync_transmission'), hashtext((${tenantId})::uuid::text))`,
      )

      if (application.beforeOperations) {
        await application.beforeOperations({ tx, tenantId, operations: ordered, sender })
      }

      // What the person may see, asked now that the transmission holds its
      // lock: an assignment taken away while it waited holds already. What a
      // record holds is asked again where it is written, in the condition of
      // the write; what the person is assigned to holds as it stood here for
      // the whole transmission, as the rights of a route hold as its request
      // came in. Taking the counter of the tenant before asking would turn the
      // order of opengewerk#934 around: a writer locks its row first and the
      // counter after it.
      const narrow = narrowing ? await narrowing() : undefined
      // What this transmission made itself is in sight within it, for a change
      // or a line that follows in the same queue: the narrowing was worked out
      // before, and may name the records it holds by key. A create sent again
      // made nothing now; its record is seen as any other.
      const made = new Set<string>()
      const stoodIn = new Map<string, StandingState>()
      const sees: Sees = (entity, recordId) =>
        made.has(keyOf(entity, recordId)) ? undefined : narrow?.(entity)

      for (const operation of ordered) {
        try {
          const receipt = await applyOne(
            tx,
            tenantId,
            operation,
            sender,
            locking,
            sees,
            false,
            stoodIn,
          )
          const key = keyOf(operation.entity, operation.recordId)

          if (
            operation.kind === 'create' &&
            receipt.outcome === 'applied' &&
            receipt.reason !== 'already_seen'
          ) {
            // A create that stood in for an id taken out of sight made
            // nothing: its id stays out of sight, and a second create of it
            // in this transmission is answered as one of a record made here.
            const left = standingStates.get(receipt)

            if (left !== undefined) {
              stoodIn.set(key, left)
            } else if (!standIns.has(receipt)) {
              made.add(key)
            }
          }

          receipts.push(receipt)
        } catch (error) {
          // Whatever stops one operation still stops the transmission. Which
          // one it was travels with it, so that the answer can say.
          throw new OperationRefused(operation.id, error)
        }
      }

      // Written now, not seen before or kept as a conflict.
      const written = ordered.filter((_, index) => {
        const receipt = receipts[index]

        return (
          receipt?.outcome === 'applied' &&
          receipt.reason !== 'already_seen' &&
          !standIns.has(receipt)
        )
      })

      if (application.afterOperations && written.length > 0) {
        await application.afterOperations({ tx, tenantId, operations: written, sender })
      }

      return receipts
    },

    async changesSince(tx, since, limit = 500, narrow = () => undefined) {
      const changes: ChangedRows[] = []
      let highest = since
      let stoppedAt: number | null = null

      // The last number handed out before the first read. Each statement
      // below sees what was committed when it began, and a number is handed
      // out under the lock of the counter, held until its transaction
      // commits: every number up to this one is committed, and every
      // statement sees its row. A row above it that one statement saw may
      // belong to a transaction that committed after an earlier statement
      // had read its table, with a lower number in that table still unseen.
      // The cursor stays at this number, and such a row comes a second time.
      const [counter] = await tx.select({ value: syncSequences.nextValue }).from(syncSequences)

      for (const [entity, table] of tables) {
        const columns = getTableColumns(table) as Record<string, PgColumn>
        const sequence = columns['changeSequence']

        // Only what a device of the application knows. A table may carry the
        // columns of the sync for its marks and its log and still be the
        // server's alone, as the files and absences of the people of a
        // business are: without a policy no device holds it, so none is sent
        // it either, whatever right it asks with.
        if (!sequence || rules.policyFor(entity) === null) {
          continue
        }

        const rows = await tx
          .select()
          .from(table)
          .where(and(gt(sequence, since), narrow(entity)))
          .orderBy(asc(sequence))
          .limit(limit)

        if (rows.length === 0) {
          continue
        }

        changes.push({ entity, rows: travellingRows(table, rows as Record<string, unknown>[]) })

        let last = since

        for (const row of rows) {
          const at = (row as Record<string, unknown>)['changeSequence']
          last = Math.max(last, Number(at))
        }

        highest = Math.max(highest, last)

        if (rows.length === limit) {
          // Full to the limit, so there may well be more behind it. What
          // follows `last` is still waiting, and the cursor must not move
          // past it.
          stoppedAt = stoppedAt === null ? last : Math.min(stoppedAt, last)
        }
      }

      const reached = stoppedAt ?? highest
      const cursor = counter === undefined ? reached : Math.min(reached, counter.value)

      return { changes, cursor, hasMore: stoppedAt !== null }
    },
  }
}

/**
 * What became of one operation, written down: the receipt that makes a
 * second transmission harmless, and for a conflict the three pictures a person
 * needs to decide it.
 */
async function record(
  marksOf: ((entity: string, kept: KeptOfTheDevice) => readonly string[]) | undefined,
  tx: TenantTransaction,
  tenantId: TenantId,
  operation: Operation,
  result: {
    outcome: OperationOutcome
    reason: string | null
    fields: readonly string[]
    current?: RecordState | null
    /** The version the record has with an applied operation in it (opengewerk#959). */
    version?: number | undefined
  },
): Promise<OperationReceipt> {
  // A change without a field asks for nothing, and there is nothing of it to
  // decide: a conflict without a value is one a deletion emptied
  // (opengewerk#1520).
  if (
    result.outcome === 'conflict' &&
    operation.kind !== 'delete' &&
    operation.patches.length === 0 &&
    result.fields.length === 0
  ) {
    result = { outcome: 'skipped', reason: 'nothing_to_do', fields: [] }
  }

  if (result.outcome === 'conflict') {
    const interesting =
      result.fields.length > 0 ? result.fields : operation.patches.map((p) => p.field)
    // A deletion has no patches and says what it wanted by the mark it would
    // have set: without it, its conflict looked like one whose values the
    // person may not see any more (opengewerk#1397).
    const wanted: Record<string, SyncValue> =
      operation.kind === 'delete'
        ? { deletedAt: operation.recordedAt.toISOString() }
        : Object.fromEntries(operation.patches.map((patch) => [patch.field, patch.to]))
    const seen = Object.fromEntries(operation.patches.map((patch) => [patch.field, patch.from]))

    await tx.insert(syncConflicts).values({
      tenantId,
      operationId: operation.id,
      entity: operation.entity,
      recordId: operation.recordId,
      reason: result.reason as never,
      fields: result.fields,
      wanted,
      seen,
      keptMarks: marksOf ? marksOf(operation.entity, { wanted, seen }) : null,
      // Only the fields in question. The rest of the record is on the device
      // already, and a conflict list that repeats it buries the three values
      // somebody actually has to look at. Never the stamp, which no answer
      // hands out (`leftOnTheServer`): a change that named it ran into a
      // conflict first and copied when the record last changed, who changed
      // it and from which device, and the list lets it through, since what it
      // strips it finds by the change sequence of a whole record.
      found: Object.fromEntries(
        interesting
          .filter((field) => !leftOnTheServer.includes(field))
          .map((field) => [field, result.current?.[field] ?? null]),
      ),
      deviceId: operation.deviceId,
      // The person of the transaction, which is the session that sent it:
      // every transmission runs in `forTenant` with the identity of its
      // request. A device can pass from hand to hand, so it alone does not
      // say whose the conflict is (opengewerk-haustechnik#360).
      userId: sql`nullif(current_setting('app.user_id', true), '')`,
      recordedAt: operation.recordedAt,
    })
  }

  await tx.insert(syncOperations).values({
    id: operation.id,
    tenantId,
    entity: operation.entity,
    recordId: operation.recordId,
    outcome: result.outcome,
    deviceId: operation.deviceId,
  })

  return {
    operationId: operation.id,
    outcome: result.outcome,
    reason: result.reason,
    fields: result.fields,
    ...(result.version === undefined ? {} : { version: result.version }),
  }
}

/** A conflict as the table keeps it. */
export type SyncConflictRow = typeof syncConflicts.$inferSelect

/**
 * Whose conflicts a request asks about: the device of its session and the
 * person signed in on it, both from the session and never from the request.
 */
export interface ConflictOwner {
  readonly deviceId: string
  readonly userId: string
}

/** The conflicts of one device and one person on it, and nobody else's. */
function ownedBy(owner: ConflictOwner): SQL | undefined {
  return and(
    eq(syncConflicts.deviceId, owner.deviceId as never),
    eq(syncConflicts.userId, owner.userId),
  )
}

/**
 * Whether a conflict holds a value of a record on the server: what the server
 * found there, or what the device had seen of it. A conflict about a record
 * that was not there for the person when it came, a record made on the
 * device for one, holds neither, only what the person put in.
 */
function holdsValuesOfTheServer(conflict: SyncConflictRow): boolean {
  return [conflict.found, conflict.seen].some((values) =>
    Object.values(values).some((value) => value !== null),
  )
}

/**
 * The records among those of the conflicts that the person asking sees, as
 * they are now, by entity and id: asked in the transaction of the request, so
 * under its row level security, and narrowed as a pull would narrow them for
 * the person (`narrow`). A record a pull would not hand them was told by its
 * conflict all the same: an update sent for the attendance of a colleague,
 * whose record a pull keeps from whoever reads only their own, came back with
 * what it holds. A record marked as deleted is seen; a record of an entity
 * nothing knows is not. Asked per conflict: each gets its record as one
 * query read it, in the fields it is about.
 */
async function seenRecords(
  tx: TenantTransaction,
  conflicts: readonly SyncConflictRow[],
  tableFor: (entity: string) => PgTable | null,
  narrow: (entity: string) => SQL | undefined,
): Promise<(conflict: SyncConflictRow) => RecordState | undefined> {
  const seen = new Map<string, RecordState>()
  const selectionOf = (conflict: SyncConflictRow, columns: Record<string, PgColumn>) =>
    [...new Set(Object.keys(conflict.found))]
      .filter((field) => field !== 'id' && Object.hasOwn(columns, field))
      .sort()

  for (const entity of new Set(conflicts.map((conflict) => conflict.entity))) {
    const table = tableFor(entity)
    const id = table ? (getTableColumns(table) as Record<string, PgColumn>)['id'] : undefined

    if (!table || !id) {
      continue
    }

    // The id and the fields each conflict is about, and no more: what goes
    // out is what the record holds in them. A protocol may hold a megabyte,
    // and the whole rows of 200 conflicts were read for a few fields each.
    // Asked once per set of fields, so that one conflict about the values
    // does not read the values of every other record. Each conflict takes
    // its record from the query of its own fields, so that no two of them
    // come from two moments.
    const columns = getTableColumns(table) as Record<string, PgColumn>
    const bySelection = new Map<string, { fields: string[]; ids: string[] }>()

    for (const conflict of conflicts.filter((one) => one.entity === entity)) {
      const fields = selectionOf(conflict, columns)
      const key = fields.join(',')
      const group = bySelection.get(key) ?? { fields, ids: [] }

      group.ids.push(conflict.recordId)
      bySelection.set(key, group)
    }

    for (const [selection, { fields, ids }] of bySelection) {
      const rows = await tx
        .select(
          Object.fromEntries([
            ['id', id],
            ...fields.map((field) => [field, columns[field] as PgColumn] as const),
          ]) as Record<string, PgColumn>,
        )
        .from(table)
        .where(and(inArray(id, ids), narrow(entity)))

      for (const row of rows as Record<string, unknown>[]) {
        seen.set(`${entity}:${String(row['id'])}:${selection}`, toRecordState(table, row))
      }
    }
  }

  return (conflict) => {
    const table = tableFor(conflict.entity)

    return table
      ? seen.get(
          `${conflict.entity}:${conflict.recordId}:${selectionOf(
            conflict,
            getTableColumns(table) as Record<string, PgColumn>,
          ).join(',')}`,
        )
      : undefined
  }
}

/**
 * Whether a record of an entity is in the sight of whoever sent the
 * transmission: the condition its row has to meet, or nothing where every row
 * is.
 */
type Sees = (entity: string, recordId: string) => SQL | undefined

/**
 * The receipts of creates answered for an id taken out of sight (`standIn`):
 * applied as far as the device is told, and made by nobody.
 */
const standIns = new WeakSet<OperationReceipt>()

/** What an applied create that stood in left, read before it was taken back. */
interface StandingState {
  /** The row it made under its fresh id. */
  readonly row: RecordState
  /** The parent the row hangs on, before the create. */
  readonly before: RecordState | null
  /** The same parent as the create and its hooks left it. */
  readonly after: RecordState | null
}

/**
 * The parent a repeated create is decided on: as it is now, with whatever
 * the create that stood in changed on it and nothing changed since, as if
 * that create had stayed. A seal that closed its letter keeps it closed; an
 * operation in between that closed the letter, or opened it again, is seen
 * as it would be after a create that stayed.
 */
function asLeft(stood: StandingState, now: RecordState | null): RecordState | null {
  // Another parent than the one the create that stood in hung on, whatever
  // spelling names it, is read as it is.
  if (
    now === null ||
    stood.before === null ||
    !sameValue(now['id'] ?? null, stood.before['id'] ?? null)
  ) {
    return now
  }

  // The create took its parent out of sight, or away: so it stays for the
  // repeat, as it would after a create that stayed.
  if (stood.after === null) {
    return null
  }

  const merged: Record<string, unknown> = { ...now }

  for (const [field, value] of Object.entries(stood.after)) {
    if (!sameValue(value, stood.before[field]) && sameValue(now[field], stood.before[field])) {
      merged[field] = value
    }
  }

  return merged as RecordState
}

/** The state an applied create that stood in left, by its receipt (`standIn`). */
const standingStates = new WeakMap<OperationReceipt, StandingState>()

/** Whether the record under an id is in sight, as `kept` narrows it. */
async function inSight(
  tx: TenantTransaction,
  table: PgTable,
  id: PgColumn,
  recordId: string,
  kept: SQL | undefined,
): Promise<boolean> {
  if (kept === undefined) {
    return true
  }

  const found = await tx
    .select({ id })
    .from(table)
    .where(and(eq(id, recordId), kept))

  return found.length > 0
}

/**
 * The key of a record within a transmission: the entity and the id as
 * PostgreSQL reads it, whatever spelling the device sent. A uuid in capitals,
 * in braces or without its dashes names the same row, and a set keyed by the
 * spelling would tell two of them apart where the database does not.
 */
function keyOf(entity: string, recordId: string): string {
  const digits = recordId.toLowerCase().replace(/[{}-]/g, '')
  const id = /^[0-9a-f]{32}$/.test(digits)
    ? `${digits.slice(0, 8)}-${digits.slice(8, 12)}-${digits.slice(12, 16)}-${digits.slice(16, 20)}-${digits.slice(20)}`
    : recordId.toLowerCase()

  return `${entity}:${id}`
}

/** The most open conflicts one answer lists, the oldest first. */
export const mostOpenConflicts = 200

/** What a conflict keeps of the device: what it wanted to write and what it had seen. */
export interface KeptOfTheDevice {
  readonly wanted: Readonly<Record<string, SyncValue>>
  readonly seen: Readonly<Record<string, SyncValue>>
}

/**
 * What a conflict keeps of the device, with what the application noted about
 * it as it was written (`conflictMarks`): null where it noted nothing, for a
 * conflict from before the marks as well.
 */
export interface KeptAndMarked extends KeptOfTheDevice {
  readonly marks: readonly string[] | null
}

/**
 * How the conflicts are narrowed for the person: as a pull would narrow the
 * records (`PullScope.narrow`), and, where whether the person sees a record
 * depends on what it holds, whether what a conflict keeps of the device may
 * go out with it (`shown`). The device may have sent it while the person saw
 * more than now, such as a value they had the right to see then.
 */
export type ConflictNarrowing = ((entity: string) => SQL | undefined) & {
  readonly shown?: (entity: string, kept: KeptAndMarked, inSight: boolean) => boolean
}

/**
 * The conflicts one device and the person on it still have to decide, oldest
 * first.
 *
 * Only theirs, never the tenant's. A conflict carries the values the device
 * wanted to write, the ones it had seen and the ones the server found, and the
 * person who decides it is the one whose change it was (ADR 0005). Listing
 * them for everybody with the right to sync handed out values of records a
 * device is no longer given since it holds only its part of the tenant, and
 * let anyone mark somebody else's conflict decided (GHSA-4jfj-cxqw-qgpj,
 * opengewerk-haustechnik#31). The device alone was not enough either: one
 * device passes from hand to hand, and the next person on it saw the
 * conflicts of the one before (opengewerk-haustechnik#360).
 *
 * The values of a record on the server go out only while the person still
 * sees that record, under the row level security of the transaction: a
 * conflict outlives the area somebody worked in. Where the person no longer
 * sees it, the conflict comes without fields and values, so that it can be
 * closed and says no more than that it is there. A conflict without a value
 * of the server keeps what the person put in.
 *
 * What the server holds goes out as it is now, never as the conflict found
 * it: whether the person sees a record can depend on what it holds, and what
 * it held when the conflict came may be just what kept it from them then. A
 * record kept from somebody for a value it held when their device met it
 * showed that value in the list once it held it no longer. What the conflict
 * keeps of the device goes out only where the narrowing lets it (`shown`);
 * otherwise the conflict comes without fields and values.
 */

export async function openConflicts(
  tx: TenantTransaction,
  owner: ConflictOwner,
  tableFor: (entity: string) => PgTable | null,
  most = mostOpenConflicts,
  /** How a pull is narrowed for the person, asked only when there is a conflict to list. */
  narrowing: () => Promise<ConflictNarrowing> | ConflictNarrowing = () => () => undefined,
): Promise<SyncConflictRow[]> {
  // The oldest first and no more than `most`: each carries the values of the
  // fields it is about, and a device with thousands of them got them all in
  // one answer, held in memory at once. Those after them come when these are
  // decided.
  const open = await tx
    .select()
    .from(syncConflicts)
    .where(and(isNull(syncConflicts.resolvedAt), ownedBy(owner)))
    .orderBy(asc(syncConflicts.recordedAt))
    .limit(most)
  const narrowed = open.length === 0 ? null : await narrowing()
  const seen = narrowed === null ? () => undefined : await seenRecords(tx, open, tableFor, narrowed)

  return open.map((conflict) => {
    const current = seen(conflict)
    const keptShown =
      narrowed?.shown === undefined ||
      narrowed.shown(
        conflict.entity,
        { wanted: conflict.wanted, seen: conflict.seen, marks: conflict.keptMarks ?? null },
        current !== undefined,
      )

    if (current === undefined) {
      return holdsValuesOfTheServer(conflict) || !keptShown
        ? { ...conflict, fields: [], wanted: {}, seen: {}, found: {} }
        : // Without the stamp also where a conflict written before kept it (`record`).
          {
            ...conflict,
            found: Object.fromEntries(
              Object.entries(conflict.found).filter(([field]) => !leftOnTheServer.includes(field)),
            ),
          }
    }

    if (!keptShown) {
      return { ...conflict, fields: [], wanted: {}, seen: {}, found: {} }
    }

    // The fields it is about, with what the record holds now.
    return {
      ...conflict,
      found: Object.fromEntries(
        Object.keys(conflict.found)
          .filter((field) => !leftOnTheServer.includes(field))
          .map((field) => [field, current[field] ?? null]),
      ),
    }
  })
}

/**
 * Marks a conflict of this device and this person as decided. What the
 * decision was is a change like any other and comes through the ordinary
 * routes; this only says that nobody has to look at it again. A conflict of
 * another device, or of another person on this one, is not found, as if it
 * did not exist.
 */
export async function closeConflict(
  tx: TenantTransaction,
  id: string,
  owner: ConflictOwner,
): Promise<boolean> {
  const closed = await tx
    .update(syncConflicts)
    .set({ resolvedAt: new Date() })
    .where(and(eq(syncConflicts.id, id as never), ownedBy(owner), isNull(syncConflicts.resolvedAt)))
    .returning({ id: syncConflicts.id })

  return closed.length > 0
}
