import {
  changeHeader,
  fileDamaged,
  fileNotChecked,
  givenUpHeader,
  mostGivenUp,
  type Operation,
  type OperationReceipt,
  otherAccountSignedIn,
  type RecordState,
  type SyncConflict,
  unattendedHeader,
  workingAsHeader,
  workingInHeader,
  workingInParameter,
} from '@opengewerk/platform-domain'
import { uuidv7 } from 'uuidv7'

import { isAttended } from './attended.js'

/**
 * The calls an exchange makes, and the one that asks whether it takes one.
 *
 * Kept behind an interface because the client is the piece that has to be
 * testable without a server: what it does with a refusal, a repeat, a lost
 * connection. A test that needs a running instance to check the behaviour
 * offline would be testing the wrong thing.
 */
export interface SyncTransport {
  /**
   * Sends what is queued. `account` is the person the queued changes are
   * for, which the server holds against the session that sends.
   */
  push(
    deviceId: string,
    operations: readonly Operation[],
    account?: string,
  ): Promise<readonly OperationReceipt[]>
  /** What changed since the cursor, asked for `account`, as at `push`. */
  pull(since: number, account?: string): Promise<PullResult>
  /**
   * How far the tenant has got, asked for `account`, as at `push`: another
   * answer than the last says that something changed (opengewerk#1460).
   * Optional, because most of what a test stands in for never asks.
   */
  mark?(account?: string): Promise<string>
  /**
   * The same, said by the server at once: calls `heard` with every mark until
   * the line ends or `signal` drops it. Optional, as `mark` is.
   */
  listen?(heard: (mark: string) => void, signal: AbortSignal, account?: string): Promise<void>
  conflicts(): Promise<readonly SyncConflict[]>
  resolve(id: string): Promise<void>
  /**
   * The bytes of a file made on this device, sent ahead of the version that
   * names them (#77). Optional, because most of what a test stands in for
   * never touches a file; a client that has one waiting and no way to send it
   * says so rather than sending the version without it.
   */
  /** Sends a file. `account` is the person it waits for, as at `push`. */
  upload?(sha256: string, bytes: ArrayBuffer, mediaType: string, account?: string): Promise<void>
}

export interface ChangedRows {
  readonly entity: string
  readonly rows: readonly RecordState[]
}

export interface PullResult {
  readonly changes: readonly ChangedRows[]
  readonly cursor: number
  /** The server stopped at a limit. Ask again from the new cursor. */
  readonly hasMore: boolean
  /**
   * What the rows of an entity were narrowed to, for the entities whose rows
   * depend on who asks (#76). Absent from a server that narrows nothing.
   */
  readonly narrowed?: Readonly<Record<string, string>>
}

/**
 * The server said no, and said why.
 *
 * Told apart from a lost connection on purpose. A refusal is an answer and the
 * outbox must not simply try again in thirty seconds; a lost connection is not
 * an answer and trying again is exactly right. Treating both the same is how
 * an outbox ends up hammering a server that has already said the record is
 * fixed.
 */
export class RequestRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
    /**
     * The whole answer, for the few refusals that carry more than a sentence:
     * one that lists everything that is missing, and a screen that wants to
     * show that as a list should not have to take the sentence apart again.
     */
    readonly body: unknown = null,
  ) {
    super(message)
    this.name = 'RequestRefused'
  }
}

/**
 * Whether a failed question to the server means "nobody answered" rather than
 * an answer. A lost connection throws before any status exists; a proxy in
 * front of a server that is down answers 502, 503 or 504. Anything else is
 * the server speaking, and a device must not open on a guess when it could
 * have been told.
 */
export function unreachable(error: unknown): boolean {
  if (error instanceof RequestRefused) {
    return error.status === 502 || error.status === 503 || error.status === 504
  }

  return error instanceof TypeError
}

/**
 * Nobody is signed in, or the session has run out.
 *
 * Only a 401 says that. A 403 comes with a session that is still good and a
 * reason: a right that is missing, a tenant the account no longer belongs
 * to, a request from an address the instance does not trust. Taken for the
 * end of a session, it sent the device back to a sign in that came back as it
 * was, and the gate then waited for ever (#254).
 */
export function isUnauthenticated(error: unknown): boolean {
  return error instanceof RequestRefused && error.status === 401
}

/** Signed in, and refused all the same. The refusal says why. */
export function isForbidden(error: unknown): boolean {
  return error instanceof RequestRefused && error.status === 403
}

/**
 * Refused, and asking again will not change it: the server looked at the
 * request and said no to it, a record that is not there, a right that is
 * missing, a value it does not take. A 408 and a 429 say "not now", and a
 * 5xx says the server could not answer at all; those are worth a second
 * attempt.
 */
export function isRefusedForGood(error: unknown): boolean {
  return (
    error instanceof RequestRefused &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  )
}

/**
 * Whether the server says that there is no such record: none under this id, or an
 * address that names none at all. Not where somebody may not see it any more,
 * which says nothing about whether it is there.
 */
export function isNotThere(error: unknown): boolean {
  return error instanceof RequestRefused && (error.status === 404 || error.status === 400)
}

/**
 * What Nest answers for a route that gave no sentence of its own, by status,
 * and the sentence that stands in for it on the screen. The server has these
 * three without a sentence; the English word would otherwise be what a person
 * reads (opengewerk#1145).
 */
const withoutSentence: Readonly<Record<number, { readonly nest: string; readonly said: string }>> =
  {
    403: { nest: 'Forbidden', said: 'Dafür fehlt das Recht.' },
    404: { nest: 'Not Found', said: 'Das gibt es hier nicht mehr.' },
    500: { nest: 'Internal Server Error', said: 'Auf dem Server ist ein Fehler aufgetreten.' },
  }

/**
 * The sentence of a refusal: the one the server wrote, unless it is the bare
 * word of Nest for its status, or the answer of Nest for a path that has no
 * route at all ("Cannot GET /…"). `refusalOf` builds the whole refusal with
 * it, for a request that does not go through `request`.
 */
export function refusalSentence(status: number, message: string): string {
  const standing = withoutSentence[status]

  if (standing !== undefined && message === standing.nest) {
    return standing.said
  }

  if (status === 404 && /^Cannot [A-Z]+ \//.test(message)) {
    return withoutSentence[404]?.said ?? message
  }

  return message
}

/**
 * The refusal an answer that is not ok stands for, with the sentence of the
 * server. One that names another account (`isOtherAccount`) is told to
 * whoever listens (`onOtherAccount`), whichever request it answered.
 */
async function refusal(response: Response): Promise<RequestRefused> {
  let body: unknown

  try {
    body = await response.json()
  } catch {
    return refusalOf(response.status, null)
  }

  return refusalOf(response.status, body)
}

/**
 * The refusal a status and the body the server sent with it stand for, as
 * `refusal` reads it, for a request that does not go through `request`: an
 * upload over `XMLHttpRequest`, which says how far its body went. One that
 * names another account is told to whoever listens (`onOtherAccount`) all the
 * same. `null` where the body was no JSON.
 */
export function refusalOf(status: number, body: unknown): RequestRefused {
  // Nest puts the sentence in `message`; anything else gets the status.
  const fallback = `Der Server hat die Anfrage abgelehnt (${String(status)}).`

  if (body === null || typeof body !== 'object') {
    return new RequestRefused(status, fallback)
  }

  const message = (body as { message?: unknown }).message
  const refused = new RequestRefused(
    status,
    typeof message === 'string'
      ? refusalSentence(status, message)
      : Array.isArray(message)
        ? message.join(' ')
        : fallback,
    body,
  )

  if (isOtherAccount(refused)) {
    for (const listener of [...otherAccountListeners]) {
      listener()
    }
  }

  return refused
}

/** Who hears that the server named another account than the one this page works for. */
const otherAccountListeners = new Set<() => void>()

/**
 * Hears every refusal of the server that another account is signed in on the
 * browser than the one this page named (`isOtherAccount`), from any request,
 * a screen's as much as the sync client's (opengewerk#882). The page then asks
 * again who is signed in. Returns the way to stop hearing.
 */
export function onOtherAccount(listener: () => void): () => void {
  otherAccountListeners.add(listener)

  return () => {
    otherAccountListeners.delete(listener)
  }
}

/** The tenant this page works in, once the sync client for it has started. */
let workingIn: string | null = null

/**
 * How often another account or another tenant took this page over. An answer
 * to a request asked before the last time arrives for the one before.
 */
let accountChanges = 0

/**
 * Marks that another account or another tenant is signed in on this page from
 * now on, where its cache of answers is emptied (`forgetOnAccountChange`). A
 * request asked before is answered for the one before: `request` and
 * `requestFile` turn that answer away. Handed on, a screen would put it into
 * the emptied cache under a key that names no account, and a screen of the
 * one now would read it there.
 */
export function accountChanged(): void {
  accountChanges += 1
}

/**
 * Where this page stands in its changes of account (`accountChanged`), for
 * work that does not go through `request` and runs on after it was asked for.
 * A queue of uploads takes it when a file is queued and hands it to each
 * upload, which sends nothing and turns its answer away once it moved
 * (`stillTurn`): the files queued for the one before do not go up under the
 * one now.
 */
export function accountTurn(): number {
  return accountChanges
}

/** Whether the page still works for whoever it worked for at `turn` (`accountTurn`). */
export function stillTurn(turn: number): boolean {
  return turn === accountChanges
}

/** An answer that came after another account took the page over; no screen gets it. */
export class AnsweredForAnotherAccount extends Error {
  constructor() {
    super('Inzwischen ist hier jemand anderes angemeldet. Die Antwort gehörte zur Anmeldung davor.')
    this.name = 'AnsweredForAnotherAccount'
  }
}

/** The answer, unless another account took the page over since the request was asked. */
function stillAnswered<Answer>(askedAt: number, answer: Answer): Answer {
  if (askedAt !== accountChanges) {
    throw new AnsweredForAnotherAccount()
  }

  return answer
}

/**
 * The refusal, unless another account took the page over since the request
 * was asked: a refusal carries the sentence of the server, which may name a
 * record of the one before. Whoever listens for another account signed in has
 * heard it by then (`refusal`).
 */
function stillRefused(askedAt: number, refused: Error): Error {
  return askedAt === accountChanges ? refused : new AnsweredForAnotherAccount()
}

/** The account this page works for, once it knows who is signed in (opengewerk#882). */
let workingAs: string | null = null

/**
 * Names the tenant this page works in, for every request from here on, or
 * none (#242). Set where the sync client for a tenant starts and cleared
 * where it stops. A switch in another tab moves the session and not this
 * page; the server then refuses what this page sends as not signed in to its
 * tenant, and the page starts again in the tenant of the session instead of
 * sending its outbox into the other one.
 */
export function workIn(tenantId: string | null): void {
  workingIn = tenantId
}

/**
 * Names the account this page works for, for every request from here on, or
 * none (opengewerk#882). Set by the gate (`Boot`) from the answer to who is
 * signed in, once the screens of the one before are off the page and before
 * a screen of the one now asks for anything. The cookie of a session is the
 * browser's and not the page's: once somebody else signs in in another tab,
 * the server refuses what this page still sends or asks for the one before
 * (`isOtherAccount`), and the page asks again who is signed in instead of
 * acting under the other name. Held in this page alone, not in storage the
 * tabs of a browser share.
 */
export function workAs(userId: string | null): void {
  workingAs = userId
}

/** The account this page works for now, or null where it names none (`workAs`). */
export function pageAccount(): string | null {
  return workingAs
}

/**
 * The headers that name the tenant this page works in and the account it
 * works for, for the requests that do not go through `request`, and that say
 * so where nobody is at the page (`isAttended`).
 */
export function workingInHeaders(): Readonly<Record<string, string>> {
  return {
    ...(workingIn === null ? {} : { [workingInHeader]: workingIn }),
    ...(workingAs === null ? {} : { [workingAsHeader]: workingAs }),
    ...(isAttended() ? {} : { [unattendedHeader]: '1' }),
  }
}

/**
 * The address of a file the browser fetches by itself, a report opened from a
 * link or a picture, with the tenant this page works in (opengewerk#1350).
 * Such a request sends no header of the page, and the server took the tenant
 * the session is in: after a switch in another tab that was the report of the
 * other one. Every address of the server that is not asked for with `request`
 * or `requestFile` goes through here.
 */
export function linkTo(address: string): string {
  if (workingIn === null) {
    return address
  }

  const named = `${workingInParameter}=${encodeURIComponent(workingIn)}`

  return `${address}${address.includes('?') ? '&' : '?'}${named}`
}

/**
 * The account a tab asks or sends for, as the server holds it against the
 * session. Named after the headers of the page (`workingInHeaders`), it takes
 * the place of the account of the page: the sync client names the person its
 * store was opened for.
 */
export function accountHeader(account?: string): Record<string, string> {
  return account === undefined ? {} : { [workingAsHeader]: account }
}

/**
 * A 503 about one file and not the server: the virus scanner had it and could
 * not check it (#1285). The files after it go on; this one waits.
 */
export function isFileNotChecked(error: unknown): boolean {
  return (
    error instanceof RequestRefused &&
    error.status === 503 &&
    (error.body as { code?: unknown } | null)?.code === fileNotChecked
  )
}

/**
 * A 422 that says the bytes that came in are not the ones the file is named by
 * (opengewerk#1435). Whether they were damaged on their way or lie damaged on
 * the device, only the device can tell.
 */
export function isFileDamaged(error: unknown): boolean {
  return (
    error instanceof RequestRefused &&
    error.status === 422 &&
    (error.body as { code?: unknown } | null)?.code === fileDamaged
  )
}

/**
 * Whether the server refused because another account is signed in on the
 * browser than the one the tab named (`otherAccountSignedIn`).
 */
export function isOtherAccount(error: unknown): boolean {
  return (
    error instanceof RequestRefused &&
    error.status === 409 &&
    (error.body as { code?: unknown } | null)?.code === otherAccountSignedIn
  )
}

/**
 * The changes this page has sent and given up, because nobody answered
 * (opengewerk#1532). One of them may still be on its way and would overtake
 * the next change, and write what nobody wants any more. Every request names
 * them until the server has said that they can do nothing any more.
 *
 * They are those of whoever is signed in. Where somebody else signs in on the
 * same page they are forgotten: signing out has ended the session they came
 * with, and a late one is turned away with it.
 */
const givenUp = new Set<string>()

function giveUp(change: string | undefined): void {
  if (change === undefined) {
    return
  }

  givenUp.add(change)

  // The oldest goes: with no connection for a day, every attempt is one more.
  for (const oldest of givenUp) {
    if (givenUp.size <= mostGivenUp) {
      break
    }

    givenUp.delete(oldest)
  }
}

/** Whether a request changes something, and so gets a name of its own. */
function isChange(init: RequestInit): boolean {
  return init.method !== undefined && !['GET', 'HEAD'].includes(init.method.toUpperCase())
}

/**
 * Sends a request with what the server needs to keep a change whose answer
 * got lost from overtaking this one.
 */
async function send(path: string, init: RequestInit, change?: string): Promise<Response> {
  let response: Response

  try {
    response = await fetch(path, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        ...(change === undefined ? {} : { [changeHeader]: change }),
        ...(givenUp.size === 0 ? {} : { [givenUpHeader]: [...givenUp].join(',') }),
      },
    })
  } catch (error) {
    giveUp(change)
    throw error
  }

  // First what is settled, so that nothing still open goes to make room for it.
  const settled = (response.headers.get(givenUpHeader) ?? '').split(',')

  for (const id of settled) {
    givenUp.delete(id)
  }

  // A proxy that got no answer, or a server on its way down: nobody knows what
  // became of it, as with a lost connection. Not where the server says that it
  // never began, as another one to the same address was still running.
  if (response.status > 500 && !(change !== undefined && settled.includes(change))) {
    giveUp(change)
  }

  return response
}

/**
 * How long a change waits for its answer (opengewerk#1537). A line that stands
 * and brings nothing would otherwise hold a dialog until the browser or a
 * proxy gives up, which takes minutes. Given up, it is one nobody answered, as
 * with a lost connection, and the next request names it. Not where the answer
 * had begun: the server is through with the change by then, and it can
 * overtake nothing.
 */
export const answerWithinMs = 60_000

/** What a request is sent with. */
export interface Asked extends RequestInit {
  /**
   * For a change the server may rightly work on for longer than
   * `answerWithinMs`, or that is long on its way: an import, a mail that goes
   * out before the answer, the outbox. A file on its way there needs no word;
   * it waits without an end as well.
   */
  readonly patient?: boolean
}

/** Does the work of a change, and gives it up when there is no answer in time. */
async function inTime<Answer>(work: (signal: AbortSignal) => Promise<Answer>): Promise<Answer> {
  const waiting = new AbortController()
  const timer = setTimeout(() => {
    waiting.abort()
  }, answerWithinMs)

  try {
    return await work(waiting.signal)
  } catch (error) {
    // Cut off by us: for whoever asked it is a connection that was lost.
    if (waiting.signal.aborted && (error as { name?: unknown } | null)?.name === 'AbortError') {
      throw new TypeError('No answer in time', { cause: error })
    }

    throw error
  } finally {
    clearTimeout(timer)
  }
}

export function request<Answer>(path: string, asked: Asked = {}): Promise<Answer> {
  const { patient = false, ...init } = asked
  // Anything but text is a file, and how long that takes is up to the line.
  const text = init.body === undefined || init.body === null || typeof init.body === 'string'

  return isChange(init) && text && !patient && !init.signal
    ? inTime((signal) => answerTo<Answer>(path, { ...init, signal }))
    : answerTo<Answer>(path, init)
}

async function answerTo<Answer>(path: string, init: RequestInit): Promise<Answer> {
  const askedAt = accountChanges
  const sent: RequestInit = {
    // The session is a cookie. Without this it is simply not sent, and every
    // call comes back as "not signed in" while the browser holds the cookie.
    credentials: 'include',
    ...init,
    // Past the HTTP cache of the browser, there and back, whatever a caller
    // asked for (opengewerk-haustechnik#360). An answer carries the people and
    // the records of a tenant; signing out takes the stores of the device
    // along but cannot reach that cache, and what it kept would outlast the
    // session on the disk. The server says the same with every answer; this
    // holds behind a proxy that drops it, too.
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...workingInHeaders(),
      ...init.headers,
    },
  }
  const response = await send(path, sent, isChange(init) ? uuidv7() : undefined)

  if (!response.ok) {
    throw stillRefused(askedAt, await refusal(response))
  }

  if (response.status === 204) {
    return stillAnswered(askedAt, undefined as Answer)
  }

  // A route with nothing to say, a removal, answers 200 with no body at all.
  const body = await response.text()

  return stillAnswered(askedAt, (body === '' ? undefined : JSON.parse(body)) as Answer)
}

/** A file the server made for the page to save, and the name the server gave it. */
export interface RequestedFile {
  readonly content: Blob
  /** From `Content-Disposition`, in full where the server wrote it as UTF-8; null where it named none. */
  readonly name: string | null
}

/**
 * A file from a route that makes one: a table of a list, say. Fetched like
 * every other request, with the session and the tenant the page works in,
 * and refused with the sentence of the server, where a link followed in the
 * browser would show the raw answer in a tab. `POST` for a file whose making
 * the server records as something done; it waits without an end, because the
 * files of an audit take the time they take.
 */
export async function requestFile(
  path: string,
  accept: string,
  method: 'GET' | 'POST' = 'GET',
): Promise<RequestedFile> {
  const askedAt = accountChanges
  const sent: RequestInit = {
    method,
    credentials: 'include',
    // Past the HTTP cache, as every request (`request`).
    cache: 'no-store',
    headers: { Accept: `${accept}, application/json`, ...workingInHeaders() },
  }
  const response = await send(path, sent, isChange(sent) ? uuidv7() : undefined)

  if (!response.ok) {
    throw stillRefused(askedAt, await refusal(response))
  }

  const content = await response.blob()

  return stillAnswered(askedAt, { content, name: fileNameOf(response.headers) })
}

/** The name in `Content-Disposition`: the one in UTF-8 where there is one, else the plain one. */
function fileNameOf(headers: Headers): string | null {
  const disposition = headers.get('Content-Disposition') ?? ''
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]

  if (encoded !== undefined) {
    try {
      return decodeURIComponent(encoded.trim())
    } catch {
      // A name that does not decode falls back to the plain one.
    }
  }

  return /filename="([^"]*)"/i.exec(disposition)?.[1] ?? null
}

/**
 * An operation on the wire.
 *
 * `recordedAt` becomes its ISO form here and nowhere else. The server parses
 * it back into a moment, and both sides then compare the same thing; a `Date`
 * handed to `JSON.stringify` would do the same silently, which is fine until
 * somebody changes the field and the silence stops being a coincidence.
 */
function onTheWire(operation: Operation) {
  return {
    id: operation.id,
    entity: operation.entity,
    recordId: operation.recordId,
    kind: operation.kind,
    baseVersion: operation.baseVersion,
    patches: operation.patches,
    recordedAt: operation.recordedAt.toISOString(),
    // The place in the outbox, which the server applies a transmission by
    // (opengewerk#955); none for an operation queued before there were places.
    ...(operation.place === undefined ? {} : { place: operation.place }),
  }
}

/**
 * The other way a change reaches the server: straight at the route that owns
 * the record, with a connection, now.
 *
 * ADR 0005 says master data is only corrected online, and that is what this
 * is. It is not a shortcut past the outbox: the outbox exists so that work in
 * a cellar is not lost, and correcting an address is not that kind of work.
 * Two devices that both fix the same address are a question for whoever sits
 * at a desk, and a desk has a connection.
 *
 * The route is the table name, which holds for every entity a screen writes
 * this way. An application whose route for an entity is another one hands
 * the client a writer of its own.
 */
export const directWrite = {
  /** The fields that changed, for the person of the store where it names one. */
  patch(
    entity: string,
    id: string,
    values: Readonly<Record<string, unknown>>,
    account?: string,
  ): Promise<unknown> {
    return request(`/${entity}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: accountHeader(account),
      body: JSON.stringify(values),
    })
  },

  /** The record gone at its route, for the person of the store where it names one. */
  remove(entity: string, id: string, account?: string): Promise<unknown> {
    return request(`/${entity}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: accountHeader(account),
    })
  },
}

/** How long a page waits for the answer how far the tenant has got, in milliseconds. */
const markWaitedFor = 20_000

/** What stands in front of a mark on the line (`SyncTransport.listen`). */
const markOnTheLine = 'data: '

export const httpTransport: SyncTransport = {
  /** The operations at `POST /sync`, with the person they wait for in the body and the header. */
  async push(deviceId, operations, account) {
    const answer = await request<{ receipts: readonly OperationReceipt[] }>('/sync', {
      // Up to a megabyte, over whatever line there is where somebody works.
      patient: true,
      method: 'POST',
      headers: accountHeader(account),
      body: JSON.stringify({
        deviceId,
        ...(account === undefined ? {} : { account }),
        operations: operations.map(onTheWire),
      }),
    })

    return answer.receipts
  },

  /** What changed since the cursor, asked for the person of the store. */
  pull(since, account) {
    return request<PullResult>(`/sync?since=${String(since)}`, { headers: accountHeader(account) })
  },

  /** How far the tenant has got. An answer that does not come is given up, and asked for again. */
  async mark(account) {
    const answer = await request<{ mark: string }>('/sync/mark', {
      headers: accountHeader(account),
      signal: AbortSignal.timeout(markWaitedFor),
    })

    return answer.mark
  },

  /**
   * The line at `GET /sync/changes`. Read by hand and not with `EventSource`,
   * which sends none of the headers a page names itself with.
   */
  async listen(heard, signal, account) {
    const response = await fetch('/sync/changes', {
      credentials: 'include',
      cache: 'no-store',
      signal,
      headers: { Accept: 'text/event-stream', ...workingInHeaders(), ...accountHeader(account) },
    })

    if (!response.ok) {
      throw await refusal(response)
    }

    const reader = response.body?.getReader()
    const decoder = new TextDecoder()
    let rest = ''

    for (;;) {
      const read = await reader?.read()

      if (read === undefined || read.done) {
        return
      }

      const lines = (rest + decoder.decode(read.value, { stream: true })).split('\n')

      rest = lines.pop() ?? ''

      for (const line of lines) {
        if (line.startsWith(markOnTheLine)) {
          heard(line.slice(markOnTheLine.length))
        }
      }
    }
  },

  /** The open conflicts of this device. */
  conflicts() {
    return request<readonly SyncConflict[]>('/sync/conflicts')
  },

  /** A conflict marked as decided. */
  async resolve(id) {
    await request(`/sync/conflicts/${encodeURIComponent(id)}/resolve`, { method: 'POST' })
  },

  /** The bytes of a file at `PUT /files/:sha256`, for the person the file waits for. */
  async upload(sha256, bytes, mediaType, account) {
    // As bytes, a type no form can send, and the file's own type beside it.
    // `request` would name the body JSON; this body is not.
    const response = await fetch(`/files/${encodeURIComponent(sha256)}`, {
      method: 'PUT',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/octet-stream',
        'X-Media-Type': mediaType,
        // After the headers of the page: the file waits for the person of
        // the store, whoever the page works for by now.
        ...workingInHeaders(),
        ...accountHeader(account),
      },
      body: bytes,
    })

    if (!response.ok) {
      throw await refusal(response)
    }
  },
}
