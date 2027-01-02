import {
  circuitAlong,
  type ConflictReason,
  type FieldPatch,
  fileSentAgainAfterDays,
  inOutboxOrder,
  type Operation,
  type OperationId,
  type OperationKind,
  type OperationReceipt,
  type RecordState,
  structureProblem,
  type SyncConflict,
  type SyncPolicy,
  type SyncRules,
  type SyncValue,
  jsonText,
  sameValue,
  toSyncValue,
} from '@opengewerk/platform-domain'
import { uuidv7 } from 'uuidv7'

import { holdUpdates } from '../shell/updates.js'
import { byRecord, project, recordKey } from './projection.js'
import {
  adoptedKey,
  checkedForKey,
  checkedKey,
  cursorKey,
  entitiesKey,
  filesNamedIn,
  type LocalStore,
  narrowedKey,
  noVersion,
  placeKey,
  settledKey,
  type FileToSend,
  type StoredFile,
  StoreTakenOver,
  type UnownedChanges,
} from './store.js'
import {
  AnsweredForAnotherAccount,
  isFileDamaged,
  isFileNotChecked,
  isForbidden,
  isOtherAccount,
  isRefusedForGood,
  isUnauthenticated,
  RequestRefused,
  type SyncTransport,
  unreachable,
} from './transport.js'

/**
 * A value a form hands in, as the device would hold it. A list or a value of
 * JSON is held as its text since opengewerk#519 and compared as that text;
 * `sameValue` takes neither.
 */
function asHeld(handed: unknown): SyncValue {
  return handed !== null && typeof handed === 'object' && !(handed instanceof Date)
    ? jsonText(handed)
    : toSyncValue(handed)
}

/** Whether a value a form hands in is the one the device holds. */
function sameAsHeld(held: SyncValue | undefined, handed: unknown): boolean {
  return Object.is(held ?? null, asHeld(handed))
}

/**
 * The fields of what a form hands in that it changed against what it handed
 * when it was opened (opengewerk#1057). A field the opening did not have
 * counts as changed.
 */
function changedSince(opened: Draft, values: Draft): Draft {
  return Object.fromEntries(
    Object.entries(values).filter(
      ([field, value]) => !(field in opened) || !Object.is(asHeld(opened[field]), asHeld(value)),
    ),
  )
}

/**
 * A change as made over what somebody saw, where the device has come to hold
 * something else since. Without a version, for the one it holds is not the one
 * the change was made over, and with it the server would compare nothing.
 */
function asSeen(operation: Operation, seen: Draft): Operation {
  const patches = operation.patches.map((patch) =>
    patch.field in seen ? { ...patch, from: toSyncValue(seen[patch.field]) } : patch,
  )

  return patches.some((patch, at) => !sameValue(patch.from, operation.patches[at]?.from))
    ? { ...operation, baseVersion: null, patches }
    : operation
}

/**
 * The version a deletion stands on once changes made here before it are
 * applied, with the version the record has with each of them: the last one,
 * where they alone account for it. Where somebody else's came between, they do
 * not, and the deletion stays where it was. Counted and not followed one by
 * one, for the answer to a transmission that comes a second time names the
 * version of now with every change in it.
 */
function past(base: number | null, applied: readonly (number | null)[]): number | null {
  const last = applied.at(-1) ?? null

  return base !== null && last === base + applied.length ? last : base
}

const sameRecord = (one: Operation, other: Operation): boolean =>
  one.entity === other.entity && one.recordId === other.recordId

/**
 * Whether a change the server took may be in the version a deletion was made
 * on already. Answered a second time it was applied some time before, and
 * where the row had moved on since the change was made, nobody can tell
 * whether that was the change itself. Counted, it would stand for a version
 * somebody else made since, and the deletion would go over it unseen.
 */
const maybeIn = (change: Operation, answeredAgain: boolean, deletedOn: number | null): boolean =>
  answeredAgain && change.baseVersion !== deletedOn

/**
 * The deletions that wait behind changes of the same record the server has
 * answered, each on the version it stands on by now (opengewerk#1397).
 *
 * A deletion is compared by the version alone, and a change made here counts
 * that up as one of anybody else does: sent as it was made, it was a conflict
 * with the person's own change every time. Where the server kept the change
 * back, the deletion is not to go through either: there is something to
 * decide about the record, and it would be gone. Not where it is gone already:
 * what is deleted twice is no conflict, and the server goes by the version of
 * the deletion for what it took away itself.
 */
function deletionsBehind(
  waiting: readonly Operation[],
  sent: readonly Operation[],
  receipts: ReadonlyMap<OperationId, OperationReceipt>,
): readonly Operation[] {
  return waiting.flatMap((deletion) => {
    if (deletion.kind !== 'delete' || receipts.has(deletion.id)) {
      return []
    }

    const answers = sent
      .filter((each) => sameRecord(each, deletion))
      .flatMap((change) => {
        const receipt = receipts.get(change.id)

        return receipt ? [{ change, receipt }] : []
      })
    const baseVersion = answers.some(
      ({ receipt }) =>
        receipt.outcome === 'conflict' &&
        !(receipt.reason === 'record_missing' && receipt.fields.length === 0),
    )
      ? noVersion
      : past(
          deletion.baseVersion,
          answers
            .filter(
              ({ change, receipt }) =>
                receipt.outcome === 'applied' &&
                !maybeIn(change, receipt.reason === 'already_seen', deletion.baseVersion),
            )
            .map(({ receipt }) => receipt.version ?? null),
        )

    return baseVersion === deletion.baseVersion ? [] : [{ ...deletion, baseVersion }]
  })
}

/**
 * The patches with what the server puts along with them, so that the device
 * holds what the server will (CodeRabbit on #1074): a type of RCD taken away
 * takes selective along (#1021). Left to the server alone, the device went on
 * holding selective, and a later change that set it again sent nothing.
 */
function alongWith(
  entity: string,
  patches: readonly FieldPatch[],
  current: RecordState | null,
): readonly FieldPatch[] {
  const written = Object.fromEntries(patches.map((patch) => [patch.field, patch.to]))
  const added = Object.entries(circuitAlong(entity, written, current)).filter(
    ([field]) => !(field in written),
  )

  return added.length === 0
    ? patches
    : [
        ...patches,
        ...added.map(([field, to]) => ({
          field,
          from: current?.[field] ?? null,
          to: toSyncValue(to),
        })),
      ]
}

/**
 * The patches with what somebody confirms by them: a change that leaves the
 * state its record may be changed in says the fields the policy names as they
 * stand on the device, also where it changes none of them.
 */
function confirming(
  policy: SyncPolicy | null,
  patches: readonly FieldPatch[],
  current: RecordState | null,
): readonly FieldPatch[] {
  const gate = policy?.onlyWhile
  const next = patches.find((patch) => patch.field === gate?.field)

  if (!gate?.confirms || !next || gate.values.some((value) => sameValue(value, next.to))) {
    return patches
  }

  return [
    ...patches,
    ...gate.confirms
      .filter((field) => !patches.some((patch) => patch.field === field))
      .map((field) => ({ field, from: current?.[field] ?? null, to: current?.[field] ?? null })),
  ]
}

/**
 * The way a change that needs a connection reaches the server: at the route
 * that owns the record, not through the outbox.
 */
export interface DirectWriter {
  /** `account` is the person the store was opened for, which the server holds against the session. */
  patch(
    entity: string,
    id: string,
    values: Readonly<Record<string, unknown>>,
    account?: string,
  ): Promise<unknown>
  remove(entity: string, id: string, account?: string): Promise<unknown>
}

/** What the bar at the top of every screen says. */
export type SyncState = 'synced' | 'offline' | 'conflict' | 'refused'

/**
 * An operation the server refused outright, with the sentence it gave.
 *
 * Not a conflict: nobody else changed anything. The operation is wrong in
 * itself, which only a faulty client sends (ADR 0005), or it needs a right the
 * person no longer has. The server refuses the whole transmission over it and
 * names it, and until a person lets it go, nothing queued behind it gets out
 * (#120).
 */
export interface RefusedOperation {
  readonly operation: Operation
  readonly message: string
}

/**
 * What kind of thing went wrong last. The sentence in `trouble` is for people;
 * this is for the places that say something of their own about it, because
 * waiting for a network helps with the first and with neither of the others
 * (#545).
 */
export type SyncTroubleKind =
  /** Nobody answered: no network, or no server at the other end of it. */
  | 'unreachable'
  /**
   * The server answered and refused the exchange: a right that is missing, an
   * address the instance does not trust, a session that ran out.
   */
  | 'exchange_refused'
  /**
   * The server refused a change that goes straight to its route. The exchange
   * is not touched by that, and whoever made the change has the sentence at
   * the form.
   */
  | 'change_refused'
  /**
   * A tab of a newer build pulls for the store of this browser, one that
   * knows more kinds of record (opengewerk#899). This page pulls nothing more
   * into the store until it is loaded again, or until a tab of its own build
   * keeps the store for its kinds again; waiting for a network does not help.
   * A round that ends without a network says so instead: loading the page
   * again needs one.
   */
  | 'outdated'

export interface SyncSnapshot {
  readonly state: SyncState
  /** Operations still waiting in the outbox. */
  readonly pending: number
  readonly conflicts: readonly SyncConflict[]
  /** When the last exchange with the server finished. Null until one has. */
  readonly lastSyncedAt: Date | null
  readonly exchanging: boolean
  /**
   * What the browser claims about the network. A hint and not a measurement:
   * it says online on a hotel network that answers nothing. Used to grey out
   * the one kind of change that cannot be queued, never to decide whether
   * something arrived.
   */
  readonly online: boolean
  /** The last thing that went wrong, for the bar to say out loud. */
  readonly trouble: string | null
  /** What kind of thing that was. Null exactly while `trouble` is. */
  readonly troubleKind: SyncTroubleKind | null
  /**
   * Whether the trouble is one that passes by itself: nobody answered, or the
   * server said that it could not just now. An open page tries again after a
   * while then (`followChanges`); a missing right it does not ask about twice.
   */
  readonly passes: boolean
  /** The operation the outbox is stuck on, until somebody lets it go. */
  readonly refused: RefusedOperation | null
  /**
   * What waits on this device for nobody: changes and files queued before
   * the device recorded whose they are. Nobody sends them until the person
   * signed in says they made them (`adoptUnowned`) or lets them go
   * (`discardUnowned`).
   */
  readonly unowned: UnownedChanges
}

/**
 * Which of the waiting files a round sends, the fewest first. `new` is for a
 * round over a change of somebody else, which tries none the server did not
 * take the last time; `again` for one after a while, which leaves out only those
 * that came in damaged; and `all` for one that somebody asked for.
 */
const filesToSend = ['new', 'again', 'all'] as const

export type FilesToSend = (typeof filesToSend)[number]

/** Nothing waits for nobody. */
const nothingUnowned: UnownedChanges = { operations: [], files: [] }

/** A reason and its kind, which are only ever published together. */
function troubled(troubleKind: SyncTroubleKind, trouble: string) {
  return { trouble, troubleKind, passes: troubleKind === 'unreachable' } as const
}

/** Nothing went wrong, or it is being tried again. */
const untroubled = { trouble: null, troubleKind: null, passes: false } as const

/** A tab of a newer build pulls for the store (opengewerk#899). */
const outdatedTrouble = troubled(
  'outdated',
  'In einem anderen Tab läuft eine neuere Fassung. Bitte diese Seite neu laden.',
)

/**
 * Whether "Keine Verbindung" stands where the state of the exchange is told:
 * when the last attempt ended with nobody answering.
 *
 * Asked of the reason and not of the state of the client. The state names
 * what needs somebody first, a refused change before a conflict before a
 * missing connection, so a device with a conflict and no network said nothing
 * of the network, and whoever decided the conflict learned only at its card
 * that the decision did not get out (#494). One question for every place that
 * says it: the site asked the state alone, and with it claimed a missing
 * connection over every change that was simply on its way.
 *
 * And asked of the kind of the reason, not of whether there is one (#545). A
 * server that answered and refused leaves a reason as well, and "sobald wieder
 * Netz da ist" is not true of a right that is missing or an address the
 * instance does not trust: `exchangeRefusal` has the sentence for that.
 */
export function noConnection(status: Pick<SyncSnapshot, 'troubleKind'>): boolean {
  return status.troubleKind === 'unreachable'
}

/**
 * The sentence of a server that answered and refused the exchange, for the
 * state of the exchange to say as the strip does. Null while that is not what
 * went wrong.
 */
export function exchangeRefusal(
  status: Pick<SyncSnapshot, 'trouble' | 'troubleKind'>,
): string | null {
  return status.troubleKind === 'exchange_refused' ? status.trouble : null
}

/**
 * The sentence that a tab of a newer build pulls for the store of this
 * browser (opengewerk#899), for the state of the exchange to say as the strip
 * does, with a way to load the page again. Null while that is not so.
 */
export function outdatedBuild(
  status: Pick<SyncSnapshot, 'trouble' | 'troubleKind'>,
): string | null {
  return status.troubleKind === 'outdated' ? status.trouble : null
}

export type EditResult =
  | { readonly outcome: 'queued'; readonly id: string }
  | {
      readonly outcome: 'refused'
      readonly reason: ConflictReason
      readonly fields: readonly string[]
      /**
       * The server's own sentence, when it turned a direct write down with
       * one, or the sentence of the rule a part of the structure would not
       * stand by (`structureProblem`). Absent when the device decided
       * otherwise, or nobody answered.
       */
      readonly message?: string
      /** It went out, and nobody said what became of it: it may have come through (#1522). */
      readonly unsure?: true
    }

/** Values on their way in, before anything decides they are patchable. */
export type Draft = Readonly<Record<string, unknown>>

/**
 * The names the client keeps its own bookkeeping under, beside what an
 * application has the device keep for itself. A value kept under one of them
 * would overwrite the cursor, so such a name is refused at the start.
 */
const bookkeeping: readonly string[] = [
  cursorKey,
  narrowedKey,
  settledKey,
  entitiesKey,
  checkedKey,
  checkedForKey,
  adoptedKey,
  placeKey,
]

/**
 * The most one transmission of the outbox carries, as characters of JSON
 * (#202). A device that spent a day without a network sends a day's work,
 * and a change to a long record carries its values twice, as `from` and
 * `to`; in parts of this size an outbox of any length gets out. The server
 * reads eight times as much at `POST /sync`, so that a part that is one large
 * operation on its own, in umlauts that take two bytes, still fits.
 */
export const largestTransmission = 1_000_000

/**
 * The most operations one transmission carries, however small they are. The
 * server takes twice as many (`mostOperationsPerTransmission`) and refuses
 * more, because each is a row, a receipt and a line in the log written in one
 * transaction.
 */
export const mostTransmittedOperations = 1000

/**
 * For how long a round goes by the age of the files it looked at before it
 * pushed (opengewerk#1388): a day, well within the ten between sending a file
 * again (`fileSentAgainAfterDays`) and the server letting go of it.
 */
const filesLookedAtFor = 24 * 60 * 60 * 1000

/**
 * The outbox, in the order it is sent, cut into transmissions of at most
 * `largest` characters and `most` operations. Never reordered: a part ends
 * where the next operation would not fit, and an operation that is larger on
 * its own goes alone. One ends as well where a deletion follows a change of
 * the same record: on which version it stands the answer to that change says
 * (`deletionsBehind`).
 */
export function inTransmissions(
  operations: readonly Operation[],
  largest = largestTransmission,
  most = mostTransmittedOperations,
): readonly (readonly Operation[])[] {
  const parts: Operation[][] = []
  let part: Operation[] = []
  let size = 0

  for (const operation of operations) {
    const length = JSON.stringify(operation).length
    const waits =
      operation.kind === 'delete' &&
      operation.baseVersion !== null &&
      part.some((each) => sameRecord(each, operation))

    if (part.length > 0 && (size + length > largest || part.length >= most || waits)) {
      parts.push(part)
      part = []
      size = 0
    }

    part.push(operation)
    size += length
  }

  if (part.length > 0) {
    parts.push(part)
  }

  return parts
}

/**
 * The reason a refusal reads the way it does, in words a person can act on.
 *
 * Deliberately not a mapping from the reason to a technical phrase. Each of
 * these ends in what to do next, because the alternative is a person looking
 * at "record_is_fixed" on a phone in a cellar.
 */
export const refusalText: Readonly<Record<ConflictReason, string>> = {
  changed_elsewhere: 'Jemand anderes hat das inzwischen geändert. Bitte neu ansehen.',
  record_is_fixed: 'Das ist festgeschrieben und lässt sich nicht mehr ändern.',
  online_only: 'Das geht nur mit Verbindung. Der Eintrag bleibt, bis wieder Netz da ist.',
  record_missing: 'Den Datensatz gibt es nicht mehr.',
  unknown_entity: 'Diese Art von Datensatz kennt die Instanz nicht.',
  set_by_server: 'Dieses Feld vergibt der Server, nicht das Gerät.',
}

/**
 * What a screen says about a refused edit.
 *
 * The server's sentence when there is one. A direct write it turned down
 * carries the reason `online_only`, and on its own that would tell a person
 * with a working connection to wait for one, over a right that is missing or
 * a record that is gone (#254). Otherwise the sentence for the reason.
 */
export function refusalFor(refused: {
  readonly reason: ConflictReason
  readonly message?: string
}): string {
  return refused.message ?? refusalText[refused.reason]
}

/** What a sync client is started with. */
export interface SyncStart {
  readonly store: LocalStore
  readonly transport: SyncTransport
  readonly writer: DirectWriter
  /**
   * The rules of the application (ADR 0010): which records travel, under
   * which policies, and how an operation is decided. The same object the
   * server decides with, so that the device works out the answer the server
   * will give.
   */
  readonly rules: SyncRules
  /**
   * This device, as the sign in already told the server. Handed in rather
   * than minted here: it is settled before a tenant is chosen, and the store
   * only exists once one has been.
   */
  readonly deviceId: string
  /** The kinds of record this build has a screen for, and so keeps. */
  readonly entities: readonly string[]
  /**
   * The names of what this device keeps for itself and never sends, read
   * back at the start; see `keep`.
   */
  readonly keeps?: readonly string[]
  /** Called when the session has expired, so the application can ask again. */
  readonly onSignedOut: () => void
}

/**
 * The offline data layer of ADR 0005, as the interface uses it.
 *
 * Three things live in here and are deliberately not mixed. What the server
 * last said, kept in memory and mirrored into IndexedDB. What this device
 * still wants, in the outbox. And what nobody could reconcile, the conflicts.
 * Every screen reads the first two laid over each other and shows the third
 * in a bar it cannot dismiss.
 *
 * Reads are synchronous. A list must not wait on a promise while somebody
 * types into a filter, and it need not: what one tenant keeps on a device
 * fits in memory many times over, and the disk copy only has to be read once
 * at start.
 */
export class SyncClient {
  private readonly records = new Map<string, Map<string, RecordState>>()
  private outbox: readonly Operation[] = []
  /** The outbox by record, which is what "not sent yet" asks. */
  private pending: ReadonlyMap<string, Operation[]> = new Map()
  /**
   * Operations the server applied that no pull has brought back yet (#181).
   *
   * The outbox lets go of an operation as soon as the server answers, and the
   * row it made arrives only with the pull after that. Laid over nothing in
   * between, a record just entered vanished from its list for a round trip
   * and came back as a new element, and a changed value showed its old one.
   * These stay laid over the server's rows until the next pull has finished;
   * they no longer count as waiting, which they are not.
   */
  private settling: readonly Operation[] = []
  /**
   * For each settling operation, the version its record has with it, as the
   * receipt of the server says (opengewerk#959): a row of that version or a
   * later one carries it. Null where the receipt says none, from a server of
   * an older version; such an operation is carried by no row until a pull
   * goes through.
   */
  private settledAt = new Map<OperationId, number | null>()
  /** Those of them the server had taken before, and answered a second time. */
  private readonly settledAgain = new Set<OperationId>()
  /** What is laid over the server's rows: what settles, then what waits. */
  private laid: ReadonlyMap<string, Operation[]> = new Map()
  private readonly listeners = new Set<() => void>()
  private readonly lists = new Map<string, readonly RecordState[]>()
  private readonly projected = new Map<string, RecordState | null>()
  private readonly binnedLists = new Map<string, readonly RecordState[]>()

  private cursor = 0
  /** The kinds of record this build knows, as the store keeps them (`entitiesKey`). */
  private kinds = ''
  /**
   * The narrowing the rows in the memory of this page were pulled for, as
   * JSON, or null where they were pulled before the server named any. Kept
   * at the start, at a start from the beginning and when the page takes the
   * store as it stands (`catchUp`). Not the one the store keeps: another
   * tab may have gone back to the start for a new one and pulled up to the
   * same cursor again (opengewerk#899), and this page would go on showing rows
   * pulled for the one before.
   */
  private pulledFor: string | null = null
  /**
   * What the rows on this device were narrowed to when the last pull ran
   * through, or null before one has since the narrowing changed. Kept in
   * memory beside the store, for the screens that have to know whether the
   * rows they count are all there are (#314).
   */
  private narrowedNow: Readonly<Record<string, string>> | null = null
  /**
   * How many files made here wait for their upload. Counted and not asked of
   * the store on every exchange: without a file waiting, an exchange goes
   * straight to the outbox, as it did before there were files (#77).
   */
  private filesWaiting = 0
  /**
   * Whether the last pull that ran through found a tab of a newer build
   * pulling for the store (opengewerk#899). Kept between rounds, so that the
   * next one does not take the reason to load the page away while it runs;
   * a pull that writes to the store again, once a tab of this build keeps it
   * for its kinds, sets it back.
   */
  private outdated = false
  /**
   * What this device keeps for itself, by the names the application gave at
   * the start: state that belongs to the device alone and never travels. A
   * stretch of time that is still running is the case it exists for (#76). It
   * becomes a record only when it ends, and until then it is nobody's concern
   * but the phone's.
   */
  private readonly held = new Map<string, string | null>()
  private snapshot: SyncSnapshot = {
    state: 'offline',
    pending: 0,
    conflicts: [],
    lastSyncedAt: null,
    exchanging: false,
    online: true,
    ...untroubled,
    refused: null,
    unowned: nothingUnowned,
  }

  /** Bumped on every change, so React has one number to watch. */
  private generation = 0
  private running: Promise<void> | null = null
  private wanted = false
  /** Which of the waiting files the next round sends. */
  private files: FilesToSend = 'new'
  /**
   * What the server last said to a file it did not take, as long as one waits
   * for that, and whether a later try may go by itself (`passes`).
   */
  private filesRefused: { readonly error: RequestRefused; readonly passes: boolean } | null = null
  /**
   * The files that came in damaged and have a try left (opengewerk#1435), by
   * hash, with what the server said. Their few tries are for somebody who asks.
   */
  private readonly damagedFiles = new Map<string, RequestRefused>()
  /**
   * The files the virus scanner had and could not check (#1285), by hash:
   * sent after the others in the rounds that follow, so that a file that is
   * always refused takes neither their turn nor their share of the hour. In
   * the order they were last refused, each refusal putting its file at the
   * end, so that two refused every time cannot keep a third from its turn.
   */
  private readonly notCheckedFiles = new Set<string>()
  private stopListening: (() => void) | null = null

  private constructor(
    private readonly store: LocalStore,
    private readonly transport: SyncTransport,
    private readonly writer: DirectWriter,
    /** The rules of the application: its policies, and how an operation is decided. */
    private readonly rules: SyncRules,
    readonly deviceId: string,
    /** Called when the session has expired, so the app can ask again. */
    private readonly onSignedOut: () => void,
  ) {}

  /**
   * Opens the local store, reads everything back into memory and starts
   * listening for the network coming and going.
   *
   * Everything a screen needs is in memory when this resolves, which is why it
   * is the one asynchronous step. A device that has been offline for a week
   * shows its data before it has said a word to the server.
   */
  static async start(options: SyncStart): Promise<SyncClient> {
    const { store, transport, writer, rules, deviceId, entities, onSignedOut } = options
    const keeps = options.keeps ?? []
    const taken = keeps.filter((name) => bookkeeping.includes(name))

    if (taken.length > 0) {
      throw new Error(
        `The sync client keeps its own bookkeeping under this name: ${taken.join(', ')}`,
      )
    }

    const client = new SyncClient(store, transport, writer, rules, deviceId, onSignedOut)

    // The list of kinds, cursor, narrowing, settled and rows read, and the
    // store kept for the kinds of this build, in one transaction
    // (opengewerk#899). Read one by one, another tab that went back to the
    // start in between left this page with the rows of one state under the
    // cursor or the narrowing of another; and a tab of a build that knows
    // fewer kinds wrote its list and a page past rows of the others between
    // the list read here and the cursor, and this tab went on from there. A
    // cursor that does not stand comes back as 0 with nothing settled: kept
    // apart, a device closed in between kept a list that vouches for a cursor
    // nobody checked, and a settled answer of the build before said every row
    // of a kind it never pulled was there.
    const pulled = await store.beginPull(entities)

    client.cursor = pulled.cursor ?? 0
    client.kinds = [...entities].sort().join(',')
    client.pulledFor = pulled.narrowed

    for (const entity of entities) {
      const byId = new Map<string, RecordState>()

      for (const row of pulled.rows.get(entity) ?? []) {
        byId.set(String(row['id']), row)
      }

      client.records.set(entity, byId)
    }

    client.outbox = await store.readOutbox()
    client.filesWaiting = await store.countWaitingFiles()

    for (const name of keeps) {
      const held = await store.readMeta(name)

      client.held.set(name, typeof held === 'string' && held !== '' ? held : null)
    }

    client.narrowedNow =
      pulled.settled !== null && pulled.settled !== ''
        ? (JSON.parse(pulled.settled) as Record<string, string>)
        : null
    client.regroup()
    client.snapshot = {
      ...client.snapshot,
      pending: client.outbox.length,
      conflicts: await store.readConflicts(),
      unowned: await store.readUnowned(),
    }
    client.snapshot = {
      ...client.snapshot,
      online: globalThis.navigator?.onLine !== false,
      state: client.decideState(),
    }
    client.watchTheNetwork()

    return client
  }

  private watchTheNetwork(): void {
    const online = () => {
      this.publish({ online: true })
      // Said by the browser and by nobody at the page.
      void this.synchronise({ files: 'again' })
    }
    const offline = () => {
      // The state itself is worked out from the outbox and nowhere else. The
      // browser's flag is a hint and a famously unreliable one: it says online
      // on a hotel network that answers nothing.
      this.publish({ online: false, ...troubled('unreachable', 'Keine Verbindung.') })
    }

    globalThis.addEventListener('online', online)
    globalThis.addEventListener('offline', offline)

    this.stopListening = () => {
      globalThis.removeEventListener('online', online)
      globalThis.removeEventListener('offline', offline)
    }
  }

  stop(): void {
    this.stopListening?.()
    this.stopListening = null
    this.store.close()
  }

  // Reading

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)

    return () => {
      this.listeners.delete(listener)
    }
  }

  /** One number that changes whenever anything a screen shows has changed. */
  version = (): number => this.generation

  status = (): SyncSnapshot => this.snapshot

  /**
   * Everything of one kind that still exists, outbox laid over it.
   *
   * The result is cached per kind and thrown away on the next change, because
   * a hook that memoises on the version number needs the same array back when
   * nothing has happened.
   */
  list(entity: string): readonly RecordState[] {
    const cached = this.lists.get(entity)

    if (cached) {
      return cached
    }

    const seen = new Set<string>()
    const rows: RecordState[] = []

    for (const [id] of this.records.get(entity) ?? []) {
      seen.add(id)

      const row = this.get(entity, id)

      if (row) {
        rows.push(row)
      }
    }

    // Records this device made and has not sent yet exist only in the outbox.
    // Leaving them out would mean a record entered in a cellar disappears
    // from the list the moment the form closes. The same for one the server
    // has taken and no pull has brought back yet.
    for (const operation of [...this.settling, ...this.outbox]) {
      if (operation.entity !== entity || seen.has(operation.recordId)) {
        continue
      }

      seen.add(operation.recordId)

      const row = this.get(entity, operation.recordId)

      if (row) {
        rows.push(row)
      }
    }

    this.lists.set(entity, rows)

    return rows
  }

  /**
   * The records of a kind marked deleted, as the store keeps them
   * (opengewerk#937): no list shows them, but a record that does not change
   * may still show one it named, as its page does. Those this device removed
   * and no pull has brought back yet come as the server last sent them, with
   * their `deletedAt` still empty; one it made and removed before the server
   * sent a row, as it stood before its removal. Cached until the next change, like the
   * lists.
   */
  binned(entity: string): readonly RecordState[] {
    const cached = this.binnedLists.get(entity)

    if (cached) {
      return cached
    }

    const rows: RecordState[] = []

    for (const [id, server] of this.records.get(entity) ?? []) {
      const pending = this.laidOver(server, recordKey(entity, id))
      const laid = project(server, pending, id, this.rules.policyFor)

      if (laid && !sameValue(laid['deletedAt'], null)) {
        rows.push(laid)
      } else if (!laid && pending.some((operation) => operation.kind === 'delete')) {
        // Removed on this device and not back yet: the row as the server last
        // sent it. One the server has not marked deleted can only be this.
        rows.push(server)
      }
    }

    // Made on this device and removed again before the server sent a row:
    // the record as it stood before its removal.
    const known = this.records.get(entity)

    for (const pending of this.laid.values()) {
      const [head] = pending

      if (!head || head.entity !== entity || known?.has(head.recordId)) {
        continue
      }

      const removal = pending.findIndex((operation) => operation.kind === 'delete')

      if (removal > 0) {
        const before = project(null, pending.slice(0, removal), head.recordId, this.rules.policyFor)

        if (before) {
          rows.push(before)
        }
      }
    }

    this.binnedLists.set(entity, rows)

    return rows
  }

  /**
   * One record as the server last sent it, without what waits in the outbox
   * laid over it, or null where this device has none from the server. What a
   * conflict card says the system holds where the server put down no value
   * of its own (#1037).
   */
  confirmed(entity: string, id: string): RecordState | null {
    return this.records.get(entity)?.get(id) ?? null
  }

  /**
   * One record as the screen should show it, or null when it is gone.
   *
   * Cached until the next change, like the lists and for the same reason: a
   * hook that subscribes to this has to get the same object back while nothing
   * has happened, or React sees a new value on every render and never stops.
   */
  get(entity: string, id: string): RecordState | null {
    const key = recordKey(entity, id)
    const cached = this.projected.get(key)

    if (cached !== undefined) {
      return cached
    }

    const server = this.records.get(entity)?.get(id) ?? null
    const laid = project(server, this.laidOver(server, key), id, this.rules.policyFor)

    // A row marked deleted is kept in the store, because a repeated create has
    // to find it. It is not a row any screen shows.
    const shown = laid && sameValue(laid['deletedAt'], null) ? laid : null

    this.projected.set(key, shown)

    return shown
  }

  /**
   * Whether this device holds every row of an entity, as the last answer of
   * the server said, and not only its part of the tenant (#140). What the
   * rows on the device add up to is only true when they are all there; the
   * roles of the person may say otherwise for a while after they changed, the
   * answer of the server does not. And only once the pull that answer started
   * has run through: until its last page is in, the device holds a part
   * (#444).
   */
  holdsAll(entity: string): boolean {
    return this.narrowedNow?.[entity] === 'all'
  }

  /** True while this record has not reached the server yet. */
  isPending(entity: string, id: string): boolean {
    return this.pending.has(recordKey(entity, id))
  }

  /**
   * Whether the server has taken a change of this record that no pull has
   * brought back yet (opengewerk#937): the server has stamped it, the row on
   * this device still carries the stamps of before.
   */
  isSettling(entity: string, id: string): boolean {
    const server = this.records.get(entity)?.get(id)
    const pulled = typeof server?.['version'] === 'number' ? server['version'] : null

    // A pull that brought the row with the change in it ends it, even where a
    // later page of the same pull failed. An older row does not, whenever it
    // came: another tab may have read it before the server took the change
    // and laid it into the store afterwards (opengewerk#959).
    return this.settling.some(
      (operation) =>
        operation.entity === entity &&
        operation.recordId === id &&
        !this.carries(pulled, operation),
    )
  }

  /**
   * Whether the row of the server on this device holds an operation the
   * server took already (opengewerk#956): a row of at least the version the
   * receipt named (opengewerk#959). Laid over it once more, a record made here
   * would show only what the device sent and none of what the server put in,
   * and a change the value it had before somebody else's.
   */
  private carries(pulled: number | null, operation: Operation): boolean {
    const at = this.settledAt.get(operation.id) ?? null

    return at !== null && pulled !== null && pulled >= at
  }

  /** What is laid over the row of the server: all of `laid` but what it carries. */
  private laidOver(server: RecordState | null, key: string): readonly Operation[] {
    const pulled = typeof server?.['version'] === 'number' ? server['version'] : null

    return (this.laid.get(key) ?? []).filter((operation) => !this.carries(pulled, operation))
  }

  /**
   * Whether this device first changed one record after its last change of
   * another, both still waiting or settling (opengewerk#937); with a kind, its
   * first change of that kind, so that the removal of a file counts and not
   * the making of it. The server stamps them in this order: what it took is in
   * the order it went (`pushPart`), what waits goes after it in the order of
   * the outbox (opengewerk#939). The clock of the device does not reorder
   * what has gone.
   */
  isRecordedAfter(
    entity: string,
    id: string,
    otherEntity: string,
    otherId: string,
    kind?: OperationKind,
  ): boolean {
    const ordered = this.inLaidOrder()
    let last = -1
    let first = -1

    ordered.forEach((operation, index) => {
      if (operation.entity === otherEntity && operation.recordId === otherId) {
        last = index
      }

      if (
        first < 0 &&
        operation.entity === entity &&
        operation.recordId === id &&
        (kind === undefined || operation.kind === kind)
      ) {
        first = index
      }
    })

    return last >= 0 && first > last
  }

  // Writing

  create(entity: string, values: Draft): Promise<EditResult> {
    return this.edit(entity, uuidv7(), 'create', values)
  }

  /**
   * Changes a record, by whichever of the two ways its policy allows.
   *
   * `change: 'never'` in the policy does not mean a record is read only. It
   * means a change to it needs a connection, so it goes straight at the route
   * that owns it instead of into the outbox. Reading it as "never" would leave
   * nobody able to correct an address at all, which was the first thing that
   * broke when the first screens were built.
   */
  update(
    entity: string,
    id: string,
    values: Draft,
    opened?: Draft,
    seen?: Draft,
    form?: object,
  ): Promise<EditResult> {
    // A form fixes what it shows when it is opened, and hands back every
    // field when it is saved. Compared with what the device holds by then, a
    // field another device changed while the form was open differed, and
    // went back to what the form opened with, though nobody here touched it
    // (opengewerk#1057). With `opened`, what the form handed when it was
    // opened, in the shape it hands values, only the fields changed in the
    // form are written; what another device changed in the others stays.
    // A changed field goes out from what the device holds, as every change
    // does: the form shows a value shaped for the person, a choice where
    // nothing was chosen yet, a number as text, and that is no value another
    // device wrote.
    //
    // `seen` is for a value that was changed over an older one than the device
    // holds, where nobody can be asked about the one between: it goes out as
    // changed from there, and the server answers with a conflict that keeps
    // both.
    //
    // `form` stands for the form while it is open, for what goes straight to a
    // route (opengewerk#1522). A save whose answer got lost may have come
    // through all the same: a field it asked for goes out with the next one of
    // the form, also where it was set back to what the form opened with. Left
    // out as unchanged, the server would keep what nobody wants any more. Kept
    // for the form and not for the record: another one, opened later, would
    // take back what somebody else changed there meanwhile.
    const changed = opened === undefined ? values : changedSince(opened, values)

    this.noteRecord(form, `${entity}/${id}`)

    return this.needsConnection(entity)
      ? this.writeDirectly(
          entity,
          id,
          {
            ...changed,
            ...Object.fromEntries(
              [...this.unanswered(form)].flatMap((field) =>
                field in values ? [[field, values[field]]] : [],
              ),
            ),
          },
          form,
        )
      : this.edit(entity, id, 'update', changed, seen)
  }

  /**
   * The fields a form sent to a route (opengewerk#1522): null where the last time was left
   * without an answer, or else the round of the exchange that had begun by the answer.
   */
  private readonly sentFrom = new WeakMap<object, ReadonlyMap<string, number | null>>()

  /** The rounds of the exchange so far, and the last one that brought everything. */
  private round = 0
  private broughtBy = 0

  /** The record a form wrote to last, as an object of its own each time the form turns to one. */
  private readonly recordOf = new WeakMap<object, { readonly record: string }>()

  /** A form that stays for another record asked for nothing there yet. */
  private noteRecord(form: object | undefined, record: string): void {
    if (form !== undefined) {
      if (this.recordOf.get(form)?.record !== record) {
        this.sentFrom.delete(form)
        this.recordOf.set(form, { record })
      }
    }
  }

  private sent(form: object | undefined): ReadonlyMap<string, number | null> {
    return (form === undefined ? undefined : this.sentFrom.get(form)) ?? new Map()
  }

  private noteSent(form: object | undefined, sent: Draft, answered: boolean): void {
    if (form !== undefined) {
      const known = answered ? this.round : null
      const fields = Object.keys(sent).map((field) => [field, known] as const)

      this.sentFrom.set(form, new Map([...this.sent(form), ...fields]))
    }
  }

  /**
   * Takes fields of a form as not known either, which were not in the save
   * without an answer themselves: a route may set one along with another. They
   * go out with the next save, as the form then shows them.
   */
  doubt(form: object, fields: readonly string[]): void {
    this.noteSent(form, Object.fromEntries(fields.map((field) => [field, null])), false)
  }

  /**
   * Takes fields of a form as written, which an answered save did not carry itself:
   * the route set them along with it. Until a pull brings that, the device holds the
   * value of before, and the same one asked for again would stay out.
   */
  setAlong(form: object, fields: readonly string[]): void {
    this.noteSent(form, Object.fromEntries(fields.map((field) => [field, null])), true)
  }

  /** The fields of a form a save asked for without an answer: nobody knows what stands there. */
  unanswered(form: object | undefined): ReadonlySet<string> {
    return new Set(
      [...this.sent(form)].flatMap(([field, known]) => (known === null ? [field] : [])),
    )
  }

  /**
   * Several changes of one record in a row, each over what it was put together
   * over: kept to be sent all at once or not at all, so that a page closed in
   * between leaves none of them without the next. Refused is the first that
   * is, and what came before it stays.
   */
  async updateInParts(
    entity: string,
    id: string,
    parts: readonly { readonly changes: Draft; readonly seen: Draft }[],
  ): Promise<EditResult> {
    if (parts.length > 1 && !this.needsConnection(entity)) {
      return this.inTurn(() => this.editInParts(entity, id, parts))
    }

    for (const { changes, seen } of parts) {
      const result = await this.update(entity, id, changes, undefined, seen)

      if (result.outcome === 'refused') {
        return result
      }
    }

    return { outcome: 'queued', id }
  }

  /**
   * Deletes a record. With `seen`, the record as somebody saw it who decided
   * that it goes, it is refused where the device has come to hold a later one.
   */
  remove(entity: string, id: string, seen?: RecordState): Promise<EditResult> {
    return this.needsConnection(entity)
      ? this.writeDirectly(entity, id, null)
      : this.edit(entity, id, 'delete', {}, seen)
  }

  /** True when a change to this kind of record cannot wait in an outbox. */
  needsConnection(entity: string): boolean {
    return this.rules.policyFor(entity)?.change === 'never'
  }

  /**
   * A change that has to happen now, at the route that owns the record.
   *
   * Everything about it is the same afterwards: the change is in the audit
   * log, the trigger has bumped the version, and the pull that follows brings
   * the new row down so the screen shows what the server holds rather than
   * what this device hoped for.
   *
   * Only the fields that differ from what this device holds are sent
   * (opengewerk-haustechnik#31). A form hands back every field, and the route
   * writes what it is sent without a version to compare: a phone number
   * somebody else changed while the form was open went back to the old one
   * when an address was saved. A change that changes nothing sends nothing.
   * But for a field this form sent before: until a pull brings that save, the
   * device holds the value of before it, and one set back to that would stay out
   * (opengewerk#1522).
   */
  private async writeDirectly(
    entity: string,
    id: string,
    values: Draft | null,
    form?: object,
  ): Promise<EditResult> {
    let unsure: { readonly unsure?: true } = {}
    // Looked up before anything is waited for: the form may turn to another record any time
    // after, also come back to this one, and what becomes of this save is none of its then.
    const turned = form === undefined ? undefined : this.recordOf.get(form)
    const sentBefore = this.sent(form)
    // Sent before, and no pull that began after the answer has brought it yet.
    const isOpen = (field: string) => {
      const known = sentBefore.get(field)

      return known !== undefined && (known === null || this.broughtBy <= known)
    }

    try {
      // Asked of the store first: the route takes the cookie of whoever is
      // signed in on the browser, and a tab still open for the account before
      // wrote under the name of the one after (`StoreTakenOver`). And named
      // for the person of the store, which the server holds against the
      // session (opengewerk#882), for the moment before another tab takes
      // the store over.
      await this.store.readMeta(cursorKey)

      if (values === null) {
        await this.writer.remove(entity, id, this.store.owner)
      } else {
        const held = this.get(entity, id)
        const sendable = Object.fromEntries(
          Object.entries(values).filter(
            ([field, value]) =>
              !this.rules.isSetByServer(entity, field) &&
              (held === null || isOpen(field) || !sameAsHeld(held[field], value)),
          ),
        )

        if (Object.keys(sendable).length === 0) {
          return { outcome: 'queued', id }
        }

        const noteSent = (answered: boolean) => {
          if (form !== undefined && this.recordOf.get(form) === turned) {
            this.noteSent(form, sendable, answered)
          }
        }

        try {
          await this.writer.patch(entity, id, sendable, this.store.owner)
        } catch (error) {
          // A refusal leaves all as it was, also what an earlier save left open.
          if (!isRefusedForGood(error)) {
            noteSent(false)
            unsure = { unsure: true }
          }

          throw error
        }

        noteSent(true)
      }

      await this.synchronise()

      return { outcome: 'queued', id }
    } catch (error) {
      // A write straight to a route, refused because another account is
      // signed in on the browser now (opengewerk#882), ends this client as
      // the exchange does (`isOtherAccount` there).
      if (isUnauthenticated(error) || error instanceof StoreTakenOver || isOtherAccount(error)) {
        this.onSignedOut()
      }

      // Without a connection this is the one refusal the interface can act on:
      // it is the same answer the merge would have given, and it says the
      // change has to wait for a network rather than that it was lost. A
      // refusal is an answer and brings its own sentence, which the screen
      // shows instead (#254). So does an answer that came after another
      // account took the page over: there was a connection, the answer only
      // belonged to the sign-in before (opengewerk#1267).
      if (error instanceof RequestRefused || error instanceof AnsweredForAnotherAccount) {
        this.publish(troubled('change_refused', error.message))

        return {
          outcome: 'refused',
          reason: 'online_only',
          fields: [],
          message: error.message,
          ...unsure,
        }
      }

      this.publish(troubled('unreachable', 'Keine Verbindung.'))

      return { outcome: 'refused', reason: 'online_only', fields: [], ...unsure }
    }
  }

  /**
   * One change after the other on this device (CodeRabbit on #1074): two at
   * once both read the same record before either was in the outbox, and each
   * passed the check of the structure that their sum fails, a selective RCD
   * without a type. A change that fails takes nothing down after it.
   */
  private editing: Promise<unknown> = Promise.resolve()

  /**
   * Puts one write into the outbox, after asking the same question the server
   * will ask.
   *
   * The local check is the reason the decision lives in a package without a
   * network. A device that only found out after sending could show nothing
   * but "it did not work, some time ago"; this way a record that has been
   * fixed refuses the edit while the form is still open and the person still
   * knows what they meant.
   *
   * It is not a guarantee, and it is not meant to be. The device judges by
   * what it last heard, so a record somebody else changed a minute ago passes
   * here and collides at the server. That collision becomes a conflict, which
   * is the one thing this layer never resolves by itself.
   */
  private edit(
    entity: string,
    id: string,
    kind: OperationKind,
    values: Draft,
    seen?: Draft,
  ): Promise<EditResult> {
    return this.inTurn(() => this.editNow(entity, id, kind, values, seen))
  }

  /** Runs `work` after every change made before it, and before every one after. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.editing.then(work)

    this.editing = turn.catch(() => undefined)

    return turn
  }

  private async editNow(
    entity: string,
    id: string,
    kind: OperationKind,
    values: Draft,
    seen?: Draft,
  ): Promise<EditResult> {
    const made = this.operationFor(entity, id, kind, values, seen)

    if ('outcome' in made) {
      return made
    }

    this.waits([await this.store.queue(made)])

    return { outcome: 'queued', id }
  }

  private async editInParts(
    entity: string,
    id: string,
    parts: readonly { readonly changes: Draft; readonly seen: Draft }[],
  ): Promise<EditResult> {
    const made: Operation[] = []
    let refused: EditResult | null = null

    for (const { changes, seen } of parts) {
      const next = this.operationFor(entity, id, 'update', changes, seen, made)

      if (!('outcome' in next)) {
        made.push(next)
      } else if (next.outcome === 'refused') {
        refused = next
        break
      }
    }

    if (made.length > 0) {
      this.waits(await this.store.queueAll(made))
    }

    return refused ?? { outcome: 'queued', id }
  }

  /** What the store keeps by now is on its way. */
  private waits(queued: readonly Operation[]): void {
    this.outbox = [...this.outbox, ...queued]
    this.regroup()
    this.publish({ pending: this.outbox.length })

    // Deliberately not awaited. A form must close when the entry is safe on
    // the device, not when a server somewhere has heard about it.
    void this.synchronise()
  }

  /**
   * What goes into the outbox for one write, or the answer where nothing does.
   * `ahead` is what was made of the same record just before and is not in the
   * outbox yet: it stands on that.
   */
  private operationFor(
    entity: string,
    id: string,
    kind: OperationKind,
    values: Draft,
    seen: Draft = {},
    ahead: readonly Operation[] = [],
  ): Operation | EditResult {
    const held = kind === 'create' ? null : this.get(entity, id)
    const current = ahead.length > 0 ? project(held, ahead, id, this.rules.policyFor) : held
    const changed = this.patchesFor(entity, current, values)
    const along = kind === 'delete' ? changed : alongWith(entity, changed, current)
    const patches =
      kind === 'update' ? confirming(this.rules.policyFor(entity), along, current) : along

    if (kind === 'update' && patches.length === 0) {
      // Nothing changed. Queueing it would put an operation in front of the
      // server that asks it to do nothing, and a receipt in front of a person.
      return { outcome: 'queued', id }
    }

    // A change stands on those of the same record that still wait, and not on
    // the row, which may have come in anew since. Where the server keeps one of
    // them as a conflict, it would find the version of the row in place,
    // compare nothing, and take this one whole over what the conflict is about.
    const waiting =
      kind === 'update'
        ? [...this.outbox, ...ahead].filter(
            (each) => each.entity === entity && each.recordId === id,
          )
        : []
    // A deletion has nothing but the version to be compared by: it is that of
    // the record somebody decided about, and not of one that came in since.
    const judged = kind === 'delete' && 'version' in seen ? seen : current
    const version = typeof judged?.['version'] === 'number' ? judged['version'] : null

    // A change made here since has not raised the version while it waits, or
    // until a pull brings it back: what it put into the record tells of it.
    if (
      judged === seen &&
      (this.laid.get(recordKey(entity, id)) ?? []).some((each) =>
        each.patches.some(({ field }) => !sameValue(current?.[field] ?? null, seen[field] ?? null)),
      )
    ) {
      return { outcome: 'refused', reason: 'changed_elsewhere', fields: [] }
    }

    const operation: Operation = {
      id: uuidv7() as OperationId,
      entity,
      recordId: id,
      kind,
      baseVersion: waiting.some((each) => each.baseVersion === null)
        ? null
        : (waiting[0]?.baseVersion ?? version),
      patches,
      recordedAt: new Date(),
      deviceId: this.deviceId,
    }

    const decision = this.rules.decideMerge(operation, current, this.parentFor(operation, current))

    if (decision.outcome === 'conflict') {
      return { outcome: 'refused', reason: decision.reason, fields: decision.fields }
    }

    if (decision.outcome === 'skip') {
      return { outcome: 'queued', id }
    }

    // A part of the structure, judged as it would stand afterwards by the rule
    // the server asks (opengewerk#1072). A version no form checked, as one
    // kept in a conflict, or what a form changed on a circuit another device
    // changed meanwhile, can come to a whole the server takes for a mistake
    // of the device: it would refuse the whole transmission, and the outbox
    // would hang until somebody threw the change away. The merge alone does
    // not see it.
    if (kind !== 'delete') {
      const written = Object.fromEntries(patches.map((patch) => [patch.field, patch.to]))
      const problem = structureProblem(entity, written, current)

      if (problem !== null) {
        return { outcome: 'refused', reason: 'changed_elsewhere', fields: [], message: problem }
      }
    }

    // What this device changed and the server took counts the version up
    // before the row is here with it. Judged above by the row, a deletion is
    // sent on the version it will meet (opengewerk#1397).
    return kind === 'delete'
      ? {
          ...operation,
          baseVersion: past(
            version,
            this.settling
              .filter(
                (each) =>
                  sameRecord(each, operation) &&
                  !maybeIn(each, this.settledAgain.has(each.id), version),
              )
              .map((each) => this.settledAt.get(each.id) ?? null)
              .filter((at) => at === null || version === null || at > version),
          ),
        }
      : asSeen(operation, seen)
  }

  /**
   * The fields that really change, with what the device saw in them.
   *
   * `from` is what makes a merge on field level possible at all: it lets the
   * server answer whether anybody else touched this one field, without either
   * side keeping a clock per field.
   */
  private patchesFor(
    entity: string,
    current: RecordState | null,
    values: Draft,
  ): readonly FieldPatch[] {
    const patches: FieldPatch[] = []

    for (const [field, raw] of Object.entries(values)) {
      if (this.rules.isSetByServer(entity, field)) {
        // Sending one of these is refused outright by the server, for the
        // whole transmission. Dropping it here keeps a form that happens to
        // carry the whole record from taking the outbox down with it.
        continue
      }

      const to = toSyncValue(raw)
      const from: SyncValue = current ? (current[field] ?? null) : null

      if (!sameValue(from, to)) {
        patches.push({ field, from, to })
      }
    }

    return patches
  }

  /**
   * The record a gate hangs on, when the policy has one.
   *
   * A line of something that gets fixed is the case: whether it may still be
   * written follows from the state of what it belongs to, not from anything
   * on the line. The server looks the parent up in the database; here it is
   * looked up in what the device holds, which is the point of the rule living
   * where both ends can ask it.
   *
   * The reference comes from the operation first and from the record second,
   * in the same order the server reads them. A new line exists only in the
   * operation that creates it, so reading the record alone found no parent
   * for it, and every line added on a device was refused on the spot as
   * belonging to nothing. Nobody noticed until #72, which was the first screen
   * that added lines at all.
   */
  private parentFor(operation: Operation, current: RecordState | null): RecordState | null {
    const gate = this.rules.policyFor(operation.entity)?.gateFrom

    if (!gate) {
      return null
    }

    const patched = operation.patches.find((patch) => patch.field === gate.reference)
    const reference = patched ? patched.to : (current?.[gate.reference] ?? null)

    return typeof reference === 'string' ? this.get(gate.entity, reference) : null
  }

  // Exchanging

  /**
   * How far the tenant has got, as the server says, or null where nobody can
   * be asked. Another answer than the last says that something changed and an
   * exchange is worth its while (`followChanges`).
   */
  async mark(): Promise<string | null> {
    return (await this.transport.mark?.(this.store.owner)) ?? null
  }

  /**
   * The same, said by the server at once and until `signal` drops the line. Ends
   * with false where there is nobody to listen to, and otherwise with the line.
   */
  async listen(heard: (mark: string) => void, signal: AbortSignal): Promise<boolean> {
    if (!this.transport.listen) {
      return false
    }

    await this.transport.listen(heard, signal, this.store.owner)

    return true
  }

  /**
   * Push, then pull, then fetch the conflicts.
   *
   * The order is not a preference. Pushing first means the server has seen
   * this device's changes before it answers what has changed, so the delta
   * that comes back already contains them and the local copy converges in one
   * round instead of two. Conflicts last, because pushing is what makes them.
   *
   * `files` is for a page that exchanges by itself (opengewerk#1460): without
   * it somebody asked, and every waiting file goes.
   */
  async synchronise({ files = 'all' }: { readonly files?: FilesToSend } = {}): Promise<void> {
    // Asked for, whether or not one is running. A request that arrived while
    // an exchange was in flight used to be dropped, and the operation it was
    // made for then sat in the outbox until something else happened to
    // trigger a round. On a device that is mostly idle that is a long time,
    // and nothing on the screen says so.
    this.wanted = true
    this.files = filesToSend.indexOf(files) > filesToSend.indexOf(this.files) ? files : this.files

    if (this.running) {
      return this.running
    }

    this.running = (async () => {
      try {
        while (this.wanted) {
          this.wanted = false

          await this.exchange()
        }
      } finally {
        this.running = null
      }
    })()

    return this.running
  }

  private async exchange(): Promise<void> {
    // An outdated page stays one while the round runs: the strip offering to
    // load it again would otherwise stand only between two rounds.
    this.publish({ exchanging: true, ...(this.outdated ? outdatedTrouble : untroubled) })

    const files = this.files
    const round = ++this.round

    this.files = 'new'

    try {
      // A push refused over one operation does not stop the pull. What comes
      // down only overwrites rows by their id, and the outbox is laid over it
      // as over anything else. Stopping here left a device without the work of
      // the next day for as long as the one entry stayed (#120).
      // The files first: a version names its file by hash, and the server
      // finds the file only if it arrived before the version did (#77).
      //
      // While both are on their way, a new version of the application waits
      // (opengewerk-haustechnik#465). Nothing would be lost by a reload, the
      // server answers an operation it has seen with its receipt, but a photo
      // halfway up a weak connection would begin again.
      const sending = holdUpdates()
      let refused: RefusedOperation | null

      try {
        if (this.filesWaiting === 0) {
          this.filesRefused = null
        } else if (
          files !== 'new' ||
          this.filesRefused === null ||
          (!this.filesRefused.passes && (await this.otherFilesWait()))
        ) {
          // Those that came in damaged stay behind in it, and one never tried goes.
          this.filesRefused = await this.uploadFiles(files === 'all')
        } else if ((await this.store.countWaitingFiles()) === 0) {
          // Another tab has sent them, and what this one was told is over.
          this.filesWaiting = 0
          this.filesRefused = null
        }

        refused = await this.pushOutbox()
      } finally {
        sending()
      }

      const pulled = await this.pullChanges()

      this.outdated = pulled.outdated

      // One that stopped at the limit of its pages may not have brought a save yet.
      if (pulled.complete) {
        this.broughtBy = round
      }

      // Everything that settled is in the rows now, as the server holds it,
      // once the pull got to the end. One that stopped at the limit of its
      // pages may not have brought them yet (opengewerk#960).
      if (pulled.complete && this.settling.length > 0) {
        this.settling = []
        this.settledAt.clear()
        this.settledAgain.clear()
        this.regroup()
      }
      await this.refreshConflicts()

      // Read again: another tab of this browser may have taken them on or let
      // them go in the meantime.
      const unowned = await this.store.readUnowned()

      // A page of an older build than a tab that pulls for the store says so,
      // and not that it is up to date: what it pulls is in its memory alone,
      // and gone with it, until it is loaded again as the newer build.
      // A file the server could not take now is said once the round is
      // through, with the server's sentence, and waits for the next one.
      this.publish({
        ...(this.outdated
          ? outdatedTrouble
          : {
              lastSyncedAt: new Date(),
              ...(this.filesRefused
                ? {
                    ...troubled('exchange_refused', this.filesRefused.error.message),
                    passes: this.filesRefused.passes,
                  }
                : untroubled),
            }),
        exchanging: false,
        refused,
        unowned,
      })
    } catch (caught) {
      // Another account took the store over in another tab: this one is
      // signed out as after an expired session, and the gate opens the
      // store for whoever is signed in now. So is a tab the server tells that
      // another account is signed in than the one it sends or pulls for
      // (`isOtherAccount`): it may not have reached a read of the store that
      // would have said so, with changes waiting, or with the store not taken
      // over at all yet.
      const error = caught
      const otherAccount = error instanceof StoreTakenOver || isOtherAccount(error)

      if (isUnauthenticated(error) || otherAccount) {
        this.publish({
          exchanging: false,
          ...troubled(
            'exchange_refused',
            otherAccount
              ? 'Auf diesem Gerät ist inzwischen ein anderes Konto angemeldet.'
              : 'Die Anmeldung ist abgelaufen.',
          ),
        })
        this.wanted = false
        this.onSignedOut()

        return
      }

      // A proxy that answers for a server that is starting again says nothing of
      // its own: that is a missing connection. The server's own sentence to a
      // 503 stays (opengewerk#1460).
      const silent = error instanceof RequestRefused && unreachable(error) && error.body === null

      // A 403 lands here, with the session still good: the strip shows the
      // server's sentence, a missing right or an address the instance does not
      // trust, and the device stays open (#254). That is an answer and not a
      // missing connection, and the state says which of the two it was (#545).
      // An answer that came after another account took the page over is an
      // answer as well, with a sentence of its own (opengewerk#1267).
      this.publish({
        exchanging: false,
        ...((error instanceof RequestRefused && !silent) ||
        error instanceof AnsweredForAnotherAccount
          ? {
              ...troubled('exchange_refused', error.message),
              passes: error instanceof RequestRefused && !isRefusedForGood(error),
            }
          : troubled('unreachable', 'Keine Verbindung. Die Änderungen bleiben auf dem Gerät.')),
      })

      // Nothing is asked for again on account of the failure itself. Whoever
      // comes back, the network or a person pressing the button, starts the
      // next round; a retry from here would turn a refusal into a loop
      // against a server that has already given its answer.
      //
      // What was asked for while this exchange was under way still stands
      // (#572). The loop in `synchronise` takes every earlier request away
      // before the exchange begins, so `wanted` holds only the later ones, and
      // they get exactly one more round. The case is a request hanging on a
      // weak connection while the network comes back: the round the network
      // asked for was dropped with the failure, and the strip said "Keine
      // Verbindung" on a device with a network until something else started
      // a round.
    }
  }

  /**
   * Sends the outbox, in as many transmissions as its size takes (#202).
   * Answers with the operation it was refused over, when the server named one
   * this device still holds, and with null otherwise; what the parts before
   * it brought in stays in, since every part is answered on its own.
   */
  private async pushOutbox(): Promise<RefusedOperation | null> {
    // A change may name a file sent long ago, which goes up again before it
    // (opengewerk#1388): `ready` holds the change back for the next round.
    // Looked at here and not ahead of the uploads, since changes are recorded
    // while those run. What is recorded from here on goes with the next round,
    // which it asks for itself, and what somebody lets go of does not go.
    const looked = new Set(this.outbox.map((operation) => operation.id))
    const named = filesNamedIn(this.outbox)
    const lookedAt = Date.now()

    if (named.length > 0) {
      await this.sendOldFilesAgain(named)
    }

    // Only where a file waits: asking the store on every exchange would put a
    // round trip in front of every push.
    const ready = this.filesWaiting > 0 ? await this.ready(looked) : this.queuedOf(looked)

    for (const part of inTransmissions(ready)) {
      // A tab may be put to sleep for days between two parts, or before the
      // first. How old the files are was looked at before that, so what is
      // left goes with the next round, which looks again. Either way round: a
      // clock turned back says nothing about how long it was.
      if (named.length > 0 && Math.abs(Date.now() - lookedAt) > filesLookedAtFor) {
        this.wanted = true

        return null
      }

      // Taken on meanwhile (`adoptUnowned`), an older change stands ahead of
      // what is left and goes ahead of it, with the next round (`queuedOf`).
      const going = new Set(part.map((each) => each.id))
      const last = this.outbox.findLastIndex((each) => going.has(each.id))

      if (this.outbox.slice(0, Math.max(last, 0)).some((each) => !looked.has(each.id))) {
        this.wanted = true

        return null
      }

      // As it stands by now: the answer to a part before may have moved a
      // deletion on (opengewerk#1397).
      const now = new Map(this.outbox.map((operation) => [operation.id, operation]))
      const refused = await this.pushPart(part.map((each) => now.get(each.id) ?? each))

      if (refused) {
        return refused
      }
    }

    return null
  }

  /** One transmission, and what its receipts take off the outbox. */
  private async pushPart(sent: readonly Operation[]): Promise<RefusedOperation | null> {
    let receipts: readonly OperationReceipt[]

    try {
      receipts = await this.transport.push(this.deviceId, sent, this.store.owner)
    } catch (error) {
      const refused = this.refusedOver(error)

      if (refused) {
        return refused
      }

      throw error
    }

    // Never between the two halves of a change made meanwhile: a deletion
    // made over the row as it was, and in the outbox only once the change
    // before it has left that, would find nobody to say on which version it
    // stands (opengewerk#1397).
    await this.inTurn(() => this.settle(sent, receipts))

    return null
  }

  /** Takes what the server answered off the outbox, and lays over the rows what it applied. */
  private async settle(
    sent: readonly Operation[],
    receipts: readonly OperationReceipt[],
  ): Promise<void> {
    const done = new Set<OperationId>()
    // What was applied, with the version its record has with it (opengewerk#959).
    const applied = new Map<OperationId, number | null>()

    for (const receipt of receipts) {
      // Every outcome empties the slot, a conflict included. The server has
      // written the conflict down and it now lives in that list, where a
      // person decides it. An operation kept in the outbox for it would be
      // sent again on every exchange and produce the same conflict for ever.
      done.add(receipt.operationId)

      if (receipt.outcome === 'applied') {
        applied.set(
          receipt.operationId,
          typeof receipt.version === 'number' ? receipt.version : null,
        )

        if (receipt.reason === 'already_seen') {
          this.settledAgain.add(receipt.operationId)
        }
      }
    }

    const moved = deletionsBehind(
      this.outbox,
      sent,
      new Map(receipts.map((receipt) => [receipt.operationId, receipt])),
    )
    const heldBack = new Set(await this.store.dequeue([...done], moved))
    // One another tab holds back goes out from here as held back as well.
    const standing = new Map(
      moved.map((each) => [
        each.id,
        heldBack.has(each.id) ? { ...each, baseVersion: noVersion } : each,
      ]),
    )

    // What landed stays laid over the rows until the pull brings them. What
    // did not land is not shown at all: a conflict is on its own list, and a
    // skipped operation changed nothing.
    // In the order they went, which is the order the server applied them in
    // (opengewerk#950): a transmission goes and is applied in the order of the
    // outbox, by the place each operation has there (opengewerk#955), and one
    // the server took in a transmission whose answer was lost has a place
    // before everything queued after it, so it goes again ahead of that, in
    // this part or in one before.
    const landed = sent.filter((operation) => applied.has(operation.id))

    for (const operation of landed) {
      this.settledAt.set(operation.id, applied.get(operation.id) ?? null)
    }

    this.settling = [...this.settling, ...landed]
    this.outbox = this.outbox
      .filter((operation) => !done.has(operation.id))
      .map((operation) => standing.get(operation.id) ?? operation)
    this.regroup()
    this.publish({ pending: this.outbox.length })
  }

  /**
   * Of these operations, the ones still in the outbox, up to the first that is
   * not of them. What is recorded meanwhile comes behind them all; an older one
   * the person took on meanwhile (`adoptUnowned`) comes ahead, and what stands
   * behind it waits with it for the next round instead of overtaking it.
   */
  private queuedOf(looked: ReadonlySet<OperationId>): readonly Operation[] {
    const ordered = inOutboxOrder(this.outbox)
    const first = ordered.findIndex((operation) => !looked.has(operation.id))

    return first === -1 ? ordered : ordered.slice(0, first)
  }

  /**
   * What may go up now: the outbox in its order up to the first operation
   * that names a file still waiting for its upload
   * (opengewerk-haustechnik#451). A photo kept while the upload of the one
   * before it ran is on the list of uploads after that list was read; its
   * version would reach the server ahead of its file and come back as
   * `record_missing` on the hash. Everything after it waits as well, of any
   * record (opengewerk#939): an operation that relies on the version, such as
   * a signature of a protocol that shows the photo, would otherwise reach the
   * server ahead of it. What came before it names no waiting file and goes.
   * What waits goes with the next round, which this one asks for, after the
   * file; unless the server said "not now" to a file (`filesRefused`), when
   * asking at once would only be told the same again.
   */
  private async ready(looked: ReadonlySet<OperationId>): Promise<readonly Operation[]> {
    const waiting = await this.store.waitingHashes()
    const queued = this.queuedOf(looked)

    if (waiting.size === 0) {
      return queued
    }

    const first = queued.findIndex((operation) =>
      operation.patches.some((patch) => typeof patch.to === 'string' && waiting.has(patch.to)),
    )

    if (first === -1) {
      return queued
    }

    this.filesWaiting = Math.max(this.filesWaiting, waiting.size)

    if (this.filesRefused === null) {
      this.wanted = true
    }

    return queued.slice(0, first)
  }

  /**
   * The operation a refusal names, when it is one this device still holds.
   *
   * Anything else is nothing a person here could let go of. A refusal without
   * a name comes from a client speaking the wrong protocol, which the next
   * build fixes, since the wire form is made at sending and not stored; a lost
   * connection is no refusal at all.
   */
  private refusedOver(error: unknown): RefusedOperation | null {
    if (!(error instanceof RequestRefused)) {
      return null
    }

    const named = (error.body as { operationId?: unknown } | null)?.operationId
    const operation = this.outbox.find((entry) => entry.id === named)

    return operation ? { operation, message: error.message } : null
  }

  /**
   * Pulls what changed since the cursor, page by page, until the server has
   * nothing more, and writes each page down with the cursor it ends at while
   * the store still stands where it began (opengewerk#899). `outdated` where a
   * tab of a newer build pulls for the store and this one pulled into its
   * memory alone; `complete` where the pull got to the end, and not to the
   * limit of its pages (opengewerk#960).
   */
  private async pullChanges(): Promise<{ outdated: boolean; complete: boolean }> {
    let guard = 0
    let outdated = false

    for (;;) {
      const from = this.cursor
      const answer = await this.transport.pull(from, this.store.owner)

      if (await this.narrowedElsewhere(answer.narrowed)) {
        continue
      }

      // An entity this build does not know about is left out. Not an error:
      // an older client talking to a newer server is the ordinary case during
      // an update, and it has no screen for those rows anyway.
      const known = answer.changes.filter((change) => this.records.has(change.entity))

      // Rows and cursor together, and only while the store stands where this
      // pull began (opengewerk#899). The store is shared by the tabs of the
      // browser, and they do not take turns: a tab that pulled from its own
      // cursor after another had gone back to the start for a new narrowing
      // wrote a later cursor over rows that never arrived. The page is let go
      // of, and the client asks again from where the store stands. The last
      // page says what the rows add up to now (#444) in the same step.
      const settled = !answer.hasMore && answer.narrowed ? answer.narrowed : null
      const written = await this.store.writePulled({
        changes: known,
        from,
        to: answer.cursor,
        narrowed: answer.narrowed ? JSON.stringify(answer.narrowed) : null,
        settled: settled ? JSON.stringify(settled) : null,
        entities: this.kinds,
      })

      if (written === 'newerBuild') {
        // A tab of a build that knows more kinds of record pulls for this
        // store now; this one would move the cursor past rows of the kinds it
        // does not know. It keeps what it pulls in its memory alone, from a
        // cursor of its own, as every tab did before the store took turns,
        // so that it shows what others and it itself wrote, and says it wants
        // loading again.
        outdated = true
      }

      if (written === 'fewerKinds' || written === 'unchecked') {
        // A tab of an older build pulled since and moved the cursor past rows
        // of the kinds it does not know, one of this generation that keeps
        // the store for fewer kinds or one from before that checks nothing
        // and set the cursor itself. Its cursor is no cursor to go on from:
        // this build takes the store back for its own and asks again from the
        // start (`beginPull` at a start).
        await this.store.claimPull(this.kinds)
        this.cursor = 0
        this.narrowedNow = null
      } else if (written === 'moved') {
        await this.catchUp()
      }

      if (written === 'fewerKinds' || written === 'unchecked' || written === 'moved') {
        if ((guard += 1) > 100) {
          return { outdated, complete: false }
        }

        continue
      }

      for (const change of known) {
        const byId = this.records.get(change.entity)

        for (const row of change.rows) {
          byId?.set(String(row['id']), row)
        }
      }

      this.cursor = answer.cursor

      if (settled) {
        this.narrowedNow = settled
      }

      this.publish({})

      // `hasMore` means the server stopped at its limit. Asking again is the
      // whole point; the counter is there so a server that always says yes
      // cannot spin this for ever.
      if (!answer.hasMore) {
        return { outdated, complete: true }
      }

      if ((guard += 1) > 100) {
        return { outdated, complete: false }
      }
    }
  }

  /**
   * Whether the rows this device holds of an entity were narrowed for
   * somebody else than the server narrows them for now (#76). The store
   * belongs to the tenant and not to a person, and what only some may read
   * arrives only for them. A tablet handed from somebody who sees everything
   * to somebody who sees their own would go on holding everybody's rows; one
   * handed the other way would miss what lies behind its cursor, and so would
   * a person who has just been given a role that sees more.
   *
   * When it changes, what the device holds of that entity goes, the cursor
   * starts again and the answer is asked for anew: a full pull costs one
   * exchange, and the outbox is laid over what arrives as always. A device
   * that holds no rows keeps the first answer that says anything. One that
   * holds rows from before the server said anything takes every entity it
   * names as changed: those rows may be more than the person may hold now.
   */
  private async narrowedElsewhere(
    narrowed: Readonly<Record<string, string>> | undefined,
  ): Promise<boolean> {
    if (!narrowed) {
      return false
    }

    const said = JSON.stringify(narrowed)
    const kept = await this.store.readMeta(narrowedKey)

    if (kept !== this.pulledFor) {
      // Another tab of this browser went back to the start for another
      // narrowing since this page pulled (opengewerk#899), once or more than
      // once. The rows in memory were pulled for the one before, the rows of
      // other people among them after a role that sees less, and the store
      // has let go of them: they come from the store again, and what the
      // server says now is held against what the store holds.
      await this.catchUp()

      return true
    }

    if (kept === said) {
      return false
    }

    // A device that has kept no narrowing, stands at cursor 0 and holds no
    // rows keeps the first answer. It drops the entities the answer names
    // from the store all the same: a build that knows fewer entities starts
    // from 0 (`beginPull`) with the rows of the others kept, rows it never
    // loads and a later build would show. Any other device takes every named
    // entity as changed, a cursor without rows behind it included: rows from
    // before the server narrowed may be more than the person may hold now.
    const fresh =
      typeof kept !== 'string' &&
      this.cursor === 0 &&
      ![...this.records.values()].some((rows) => rows.size > 0)

    // Both in one transaction of the store (`restartPull`): the rows gone, the
    // cursor at 0, nothing settled and the new answer kept, or none of it. A
    // page closed halfway found the new answer kept with the rows of somebody
    // else (opengewerk-haustechnik#31), or rows gone behind a cursor that would
    // never bring them back; another tab of the browser that wrote a page in
    // between found the same (opengewerk#899). The cursor of the store goes
    // back to 0 on a fresh device as well: another tab may have moved it.
    // And only while the store keeps the narrowing the kinds were chosen by:
    // another tab that started again in between may have written rows of a
    // kind this one would leave, and then this one takes the store again.
    const keptNarrowing = typeof kept === 'string' ? kept : null

    if (fresh) {
      if (!(await this.store.restartPull(Object.keys(narrowed), said, keptNarrowing))) {
        await this.catchUp()

        return true
      }

      this.pulledFor = said

      return false
    }

    const before = typeof kept === 'string' ? (JSON.parse(kept) as Record<string, string>) : {}
    const changed = [...new Set([...Object.keys(before), ...Object.keys(narrowed)])].filter(
      (entity) => before[entity] !== narrowed[entity],
    )

    if (!(await this.store.restartPull(changed, said, keptNarrowing))) {
      await this.catchUp()

      return true
    }

    // What the device holds is a part now, until the pull from the start has
    // run through, and also after a start in between.
    this.narrowedNow = null
    this.cursor = 0
    this.pulledFor = said

    for (const entity of changed) {
      this.records.get(entity)?.clear()
    }

    this.publish({})

    return true
  }

  /**
   * Takes the cursor, the narrowing and the rows from the store as they
   * stand, after another tab of this browser moved them while this one pulled
   * (opengewerk#899). All of it in one transaction (`readPulled`): read one by
   * one, a tab that went back to the start in between and pulled up to the
   * same cursor again left this one with rows of one state under the cursor of
   * another, and said it held them all.
   */
  private async catchUp(): Promise<void> {
    const pulled = await this.store.readPulled([...this.records.keys()])

    this.cursor = pulled.cursor ?? 0
    this.pulledFor = pulled.narrowed

    for (const [entity, byId] of this.records) {
      byId.clear()

      for (const row of pulled.rows.get(entity) ?? []) {
        byId.set(String(row['id']), row)
      }
    }

    this.narrowedNow =
      pulled.settled !== null && pulled.settled !== ''
        ? (JSON.parse(pulled.settled) as Record<string, string>)
        : null
    this.publish({})
  }

  private async refreshConflicts(): Promise<void> {
    const conflicts = await this.transport.conflicts()

    await this.store.writeConflicts(conflicts)
    this.publish({ conflicts })
  }

  // What the device keeps for itself

  /**
   * What this device keeps under a name, as it was stored, or null when
   * nothing is. Read from memory, so a screen can subscribe to it.
   */
  kept(name: string): string | null {
    return this.held.get(this.named(name)) ?? null
  }

  /**
   * Keeps a value on this device, replaces it, or lets it go with null. Kept
   * in the local store of the tenant, so it survives the phone locking itself
   * or the page being closed in a cellar; it never travels. Whose it is on a
   * device several people use, the value has to say.
   */
  async keep(name: string, value: string | null): Promise<void> {
    await this.store.writeMeta(this.named(name), value ?? '')
    this.held.set(name, value)
    this.publish({})
  }

  /**
   * A name the application gave at the start. Any other would be written and
   * never read back, since the start reads what it was told to: a value that
   * is there until the page is loaded again is worse than a refusal.
   */
  private named(name: string): string {
    if (!this.held.has(name)) {
      throw new Error(`The sync client was not started to keep this: ${name}`)
    }

    return name
  }

  // Files

  /**
   * Keeps the bytes of a file made on this device, until the server has them
   * and for the screens that show them after, and says what a version names
   * them by (#77). The upload comes with the next exchange, ahead of the
   * version, so a photo taken without a network goes up when the network is
   * back, like everything else made in the cellar.
   */
  async keepFile(
    bytes: ArrayBuffer,
    mediaType: string,
  ): Promise<{ readonly sha256: string; readonly sizeBytes: number }> {
    const sha256 = await sha256Of(bytes)

    await this.store.keepFile({ sha256, bytes, mediaType }, true)
    this.filesWaiting += 1

    return { sha256, sizeBytes: bytes.byteLength }
  }

  /** A file this device holds, made here or fetched before; null for any other. */
  readFile(sha256: string): Promise<StoredFile | null> {
    return this.store.readFile(sha256)
  }

  /**
   * Keeps a file fetched from the server, a preview first of all, so that it
   * shows without a network the next time. Nothing to upload: the server is
   * where it came from.
   */
  rememberFile(sha256: string, bytes: ArrayBuffer, mediaType: string): Promise<void> {
    return this.store.keepFile({ sha256, bytes, mediaType }, false)
  }

  /**
   * Lets go of a file fetched from the server that is no longer wanted on
   * this device (opengewerk-haustechnik#348). A file made here that still
   * waits for its upload stays. True when it is gone.
   */
  forgetFile(sha256: string): Promise<boolean> {
    return this.store.dropFile(sha256)
  }

  /**
   * Keeps a file fetched from the server under the hash a version names,
   * and only when its bytes are the ones named: a damaged or a wrong answer
   * is not kept as if it were the file (opengewerk-haustechnik#348).
   */
  async rememberChecked(sha256: string, bytes: ArrayBuffer, mediaType: string): Promise<boolean> {
    if ((await sha256Of(bytes)) !== sha256) {
      return false
    }

    await this.store.keepFile({ sha256, bytes, mediaType }, false)

    return true
  }

  /**
   * Puts a file back on the list of uploads that this device sent long ago
   * and names only now (opengewerk#1388), after weeks without a network: the
   * server lets go of a file nothing has named for thirty days, and the change
   * would come back as one whose file is missing, with the file still here.
   * Sent again it counts as stored just now.
   */
  private async sendOldFilesAgain(named: readonly string[]): Promise<void> {
    const waiting = await this.store.sendAgain(
      named,
      Date.now() - fileSentAgainAfterDays * 24 * 60 * 60 * 1000,
    )

    // Those another tab put back on the list count as well, and what was kept
    // meanwhile stays counted: at least so many wait.
    this.filesWaiting = Math.max(this.filesWaiting, waiting)
  }

  /**
   * Whether others wait than those that came in damaged, or one of these no longer
   * does. Asked before `uploadFiles`, which reads the bytes of all that wait: an open
   * page does this round each time somebody else changes something (opengewerk#1460).
   */
  private async otherFilesWait(): Promise<boolean> {
    const waiting = await this.store.waitingHashes()

    return (
      waiting.size !== this.damagedFiles.size ||
      [...waiting].some((sha256) => !this.damagedFiles.has(sha256))
    )
  }

  /**
   * Sends the files made here that the server does not have yet, oldest
   * first.
   *
   * A lost connection stops the exchange, and the files wait with the outbox.
   * A refusal of one file does not: too large or damaged on the device, it
   * would get the same answer every time. It comes off the list, and the
   * version that names it comes back as a conflict about that version, which
   * is where a person sees it and can let it go.
   *
   * An answer that says "not now" is no refusal of the file. A 429 says the
   * account has stored as much as an hour allows, a 507 that the volume of
   * the server is full, and any 5xx that the server could not answer, a virus
   * scanner that is starting among them (opengewerk#340): the file stays on
   * the device and the next exchange sends it, and so do the files after it,
   * which would get the same answer; the push and the pull go on, and hold
   * back what names a file still waiting;
   * the answer comes back to be said once the round is through. A 503 that
   * says the scanner had this file and could not check it (`isFileNotChecked`)
   * is about the file alone: the round goes on with the next, and the file
   * is sent after the others from then on (#1285). A 422 that says its bytes
   * came in damaged (`isFileDamaged`) counts alike while they are whole on
   * the device, up to `mostDamagedUploads` times (opengewerk#1435).
   * Once in a round: a second
   * file refused alike says the scanner fails on every file, and the round
   * ends there. What names the file still waits behind it, and so does every
   * operation after that (`ready`, opengewerk#939); the bytes of the others
   * are on the server when it goes. Before
   * opengewerk#340 it stopped the whole exchange, and a device went without
   * the work of the next day for as long as one file waited (#120).
   * Those that came in damaged go only `withDamaged`, and are said to wait.
   */
  private async uploadFiles(withDamaged: boolean): Promise<typeof this.filesRefused> {
    const listed = await this.store.waitingFiles()
    // In their order, and those the scanner could not check behind the rest,
    // the one refused longest ago first.
    const byHash = new Map(listed.map((file) => [file.sha256, file]))
    const waiting = [
      ...listed.filter((file) => !this.notCheckedFiles.has(file.sha256)),
      ...[...this.notCheckedFiles].flatMap((sha256) => byHash.get(sha256) ?? []),
    ].filter((file) => withDamaged || !this.damagedFiles.has(file.sha256))
    let notNow: RequestRefused | null = null

    // Sent by another tab, or let go of.
    for (const sha256 of [...this.damagedFiles.keys()]) {
      if (!byHash.has(sha256)) {
        this.damagedFiles.delete(sha256)
      }
    }

    if (listed.length === 0) {
      this.filesWaiting = 0

      return null
    }

    if (!this.transport.upload) {
      throw new Error('Dieser Abgleich kann keine Dateien hochladen.')
    }

    // Whether one file has been let pass this round: a second the scanner
    // cannot check says the scanner fails on every file, and the round ends.
    let passedOne = false

    for (const file of waiting) {
      const sentAt = Date.now()
      let refusedForGood = false
      let givenUp = false

      try {
        await this.transport.upload(file.sha256, file.bytes, file.mediaType, this.store.owner)
      } catch (error) {
        // A 403 says nothing about the file. It refuses the request as a
        // whole, and the file would be let go over a missing right or an
        // untrusted address that the next attempt may no longer have. A 409
        // says another account is signed in than the one the file waits for:
        // it waits on, for its person.
        // "Not now" for the whole server: the others would get the same
        // answer, so the round of uploads ends here, and the push and the
        // pull go on. One about this file alone lets the next one go.
        const damaged = isFileDamaged(error) ? await this.cameInDamaged(file) : null
        const onceMore = damaged === 'once more'

        if (error instanceof RequestRefused && (onceMore || !isRefusedForGood(error))) {
          if (onceMore) {
            this.damagedFiles.set(file.sha256, error)
          } else {
            notNow = error
          }

          // About this file alone: it waits, and the next one is sent; once
          // in a round, as a scanner that fails on every file says so for
          // each, and it would otherwise take all of them and their hour.
          if (onceMore || isFileNotChecked(error)) {
            // Behind the others next time, the second as well, so that a
            // file not tried yet comes ahead of both; and at the end of
            // those refused before, taken out and put back in.
            this.notCheckedFiles.delete(file.sha256)
            this.notCheckedFiles.add(file.sha256)

            if (!passedOne) {
              passedOne = true

              continue
            }
          }

          break
        }

        if (
          !isRefusedForGood(error) ||
          isUnauthenticated(error) ||
          isForbidden(error) ||
          (error instanceof RequestRefused && error.status === 409)
        ) {
          throw error
        }

        refusedForGood = true
        givenUp = damaged === 'given up'
      }

      // A refusal is no sending: noted as one, the server would seem to have
      // the file, and since when (opengewerk#1388). One given up is off the
      // list already, with its last count.
      if (!givenUp) {
        await (refusedForGood
          ? this.store.fileRefused(file.sha256, file.since)
          : this.store.fileSent(file.sha256, sentAt))
      }

      this.notCheckedFiles.delete(file.sha256)
      this.damagedFiles.delete(file.sha256)
    }

    // Counted again rather than set to nothing: a photo taken while this ran
    // is on the list and was not in the batch.
    this.filesWaiting = await this.store.countWaitingFiles()

    const damaged = [...this.damagedFiles.values()].at(-1)

    return notNow
      ? { error: notNow, passes: true }
      : damaged
        ? // Behind two that came in damaged one may wait that was never sent: an
          // open page sends that one by itself, and leaves the others (opengewerk#1460).
          { error: damaged, passes: this.filesWaiting > this.damagedFiles.size }
        : null
  }

  /**
   * What becomes of a file that came in damaged (opengewerk#1435). Whole here,
   * it goes once more while it has a try left: something on the way that
   * damages it every time would otherwise hold back for ever what comes after
   * it. Given up, the store has taken it off the list already. Broken here as
   * well, it is refused like any other.
   */
  private async cameInDamaged({
    sha256,
    bytes,
    since,
  }: FileToSend): Promise<'once more' | 'given up' | 'broken here'> {
    if ((await sha256Of(bytes)) !== sha256) {
      return 'broken here'
    }

    const times = await this.store.fileCameInDamaged(sha256, since, mostDamagedUploads)

    return times < mostDamagedUploads ? 'once more' : 'given up'
  }

  /**
   * Says that a conflict has been looked at. What the decision was is an
   * ordinary change and goes through the outbox like any other; this only
   * takes the entry off the list.
   */
  async resolveConflict(id: string): Promise<void> {
    await this.transport.resolve(id)
    await this.store.dropConflict(id)
    this.publish({ conflicts: this.snapshot.conflicts.filter((entry) => entry.id !== id) })
  }

  /**
   * Lets go of an operation the server refused outright, on this device.
   *
   * A create takes the later changes to the same record with it: none of them
   * can land without it, and each would come back as a conflict about a
   * record that is not there. Records that point at it are left alone. The
   * server answers for them as for any missing parent, with a conflict
   * somebody sees, and that is better than losing them without a word.
   */
  async discard(operationId: OperationId): Promise<void> {
    const refused = this.outbox.find((operation) => operation.id === operationId)

    if (!refused) {
      return
    }

    const going = new Set(
      this.outbox
        .filter(
          (operation) =>
            operation.id === refused.id ||
            (refused.kind === 'create' &&
              operation.entity === refused.entity &&
              operation.recordId === refused.recordId),
        )
        .map((operation) => operation.id),
    )

    await this.store.dequeue([...going])
    this.outbox = this.outbox.filter((operation) => !going.has(operation.id))
    this.regroup()
    this.publish({ pending: this.outbox.length, refused: null })

    await this.synchronise()
  }

  /**
   * Takes on what waits here for nobody, for the person signed in, who said
   * they made it, and sends it with theirs, under their name and rights.
   *
   * Only what the screen showed: the list as it was last published, and of
   * that only what is still nobody's. A change queued for nobody since, by a
   * tab of a version before, is not adopted by a click on a list that did not
   * show it.
   */
  async adoptUnowned(): Promise<void> {
    const { operations, files } = this.snapshot.unowned
    const taken = { operations: new Set<OperationId>(), files: 0 }

    if (
      !(await this.onUnowned(async () => {
        const adopted = await this.store.adoptUnowned(
          operations.map((operation) => operation.id),
          files.map(hashOf),
        )

        adopted.operations.forEach((id) => taken.operations.add(id))
        taken.files = adopted.files.length
      }))
    ) {
      return
    }

    // From what the store says it took on and the list that showed it, with
    // nothing read in between. A read that failed after the store had taken
    // them on left them out of the outbox here, and once the list was read
    // anew they were nobody's on the screen and nobody's to send until the
    // next start; the photos among them, with the count of files from
    // before, would have gone after the versions that name them (`ready`).
    const held = new Set(this.outbox.map((operation) => operation.id))

    this.outbox = inOutboxOrder([
      ...this.outbox,
      ...operations.filter(
        (operation) => taken.operations.has(operation.id) && !held.has(operation.id),
      ),
    ])
    this.filesWaiting += taken.files
    this.regroup()
    this.publish({ pending: this.outbox.length })

    // Also where the list could not be read again: what was taken on waits in
    // the outbox, and what stands behind it waits with it (`queuedOf`).
    let stillOurs = true

    try {
      stillOurs = await this.reloadUnowned()
    } finally {
      if (stillOurs) {
        await this.synchronise()
      }
    }
  }

  /**
   * The list read again after it changed. Another account may take the store
   * over between that change and this read, and then this tab signs out as
   * well, instead of keeping the list it showed.
   */
  private reloadUnowned(): Promise<boolean> {
    return this.onUnowned(async () => {
      this.publish({ unowned: await this.store.readUnowned() })
    })
  }

  /**
   * Lets go of what waits here for nobody, on this device, as signing out
   * would. Only what the screen showed, as with `adoptUnowned`.
   */
  async discardUnowned(): Promise<void> {
    const { operations, files } = this.snapshot.unowned

    if (
      !(await this.onUnowned(() =>
        this.store.dropUnowned(
          operations.map((operation) => operation.id),
          files.map(hashOf),
        ),
      ))
    ) {
      return
    }

    await this.reloadUnowned()
  }

  /**
   * Runs a change of what waits for nobody. False when another account has
   * taken the store over in another tab: this one is signed out, as the
   * exchange is, and the list is nobody's business here any more.
   */
  private async onUnowned(work: () => Promise<void>): Promise<boolean> {
    try {
      await work()

      return true
    } catch (error) {
      if (!(error instanceof StoreTakenOver)) {
        throw error
      }

      this.publish({
        unowned: nothingUnowned,
        ...troubled(
          'exchange_refused',
          'Auf diesem Gerät ist inzwischen ein anderes Konto angemeldet.',
        ),
      })
      this.wanted = false
      this.onSignedOut()

      return false
    }
  }

  /** Everything this device holds of this tenant, gone. Signing out. */
  async forget(): Promise<void> {
    await this.store.clear()
  }

  // Bookkeeping

  /** The two views of the queue, after it changed. */
  private regroup(): void {
    this.pending = byRecord(this.outbox)
    this.laid = byRecord(this.inLaidOrder())
  }

  /**
   * Every operation the device lays over the rows of the server, in the order
   * the server applies them (opengewerk#950): what it took in the order
   * `pushPart` lays it out, what waits after it in the order of the outbox,
   * the order it goes in (opengewerk#939). One order for the projection,
   * `binned` and `isRecordedAfter`; the clock of the device does not reorder
   * what has gone.
   */
  private inLaidOrder(): readonly Operation[] {
    return [...this.settling, ...inOutboxOrder(this.outbox)]
  }

  private decideState(): SyncState {
    // Ahead of the conflicts. While the outbox is stuck, a decision on one of
    // them does not get out either, because a decision leaves through it.
    if (this.snapshot.refused) {
      return 'refused'
    }

    if (this.snapshot.conflicts.length > 0) {
      return 'conflict'
    }

    // The outbox is the honest measure, not `navigator.onLine`. A browser
    // reports itself online on a hotel network that answers nothing, and a
    // queue that is empty means everything arrived whatever the flag says.
    return this.outbox.length === 0 && this.snapshot.trouble === null ? 'synced' : 'offline'
  }

  private publish(change: Partial<Omit<SyncSnapshot, 'state'>>): void {
    this.snapshot = { ...this.snapshot, ...change }
    this.snapshot = { ...this.snapshot, state: this.decideState() }
    this.lists.clear()
    this.projected.clear()
    this.binnedLists.clear()
    this.generation += 1

    for (const listener of this.listeners) {
      listener()
    }
  }
}

function hashOf(file: { readonly sha256: string }): string {
  return file.sha256
}

/**
 * How often a file that is whole on the device is sent and comes in damaged
 * before it is given up, the first time included.
 */
const mostDamagedUploads = 3

/** SHA-256 in lower case hex, the name the server stores a file under. */
async function sha256Of(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)

  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
