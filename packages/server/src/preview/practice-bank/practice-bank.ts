import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as waited } from 'node:timers/promises'

import type { CamtEntry } from '../../bank/test-camt.js'
import {
  aboutMessage,
  aboutOrder,
  type AnswerSegment,
  type AskedMessage,
  type AskedSegment,
  bankParameters,
  binary,
  escaped,
  parametersVersion,
  plain,
  practiceBankCode,
  readMessage,
  type Said,
  split,
  writeMessage,
} from './messages.js'
import { statementOf } from './statements.js'

/**
 * A bank to practise with (#1461): it speaks as much FinTS as a fetch of
 * transactions takes, over plain HTTP, and has one customer with one account
 * whose transactions are made up. The tests start it in their process, and to
 * look at the page it runs in a container. Where what it does comes from is
 * written in `messages.ts`.
 *
 * It answers what it is asked, and is no recording played back: the number of
 * the dialog, of the message and of the segment an answer is for are those of
 * the request, and a message whose numbers or length are wrong is refused.
 */

/**
 * Where in a fetch something happens: at the first login, which gets the
 * number of the system, at a question for the accounts, at the
 * second login, at the question for the transactions, or at the question for
 * the next part of them. `end` is where a customer signs off, which happens
 * behind each of the two logins. `anonymous` is the login of somebody who is
 * no customer and asks no more than whether the bank is there.
 */
export type Moment = 'anonymous' | 'first' | 'accounts' | 'second' | 'order' | 'next' | 'end'

/** The moments a PIN comes with, in the order of a fetch. */
const withPin: readonly Moment[] = ['first', 'accounts', 'second', 'order', 'next']

export interface Play {
  /** The transactions, one list for each document. */
  readonly documents: readonly (readonly CamtEntry[])[]
  /** What is announced and not booked, in the group of its own the answer has for it. */
  readonly noted: readonly CamtEntry[]
  /** Into how many messages the documents are divided. */
  readonly parts: number
  readonly references: 'same' | 'new' | 'own'
  readonly balances: 'right' | 'wrong' | 'none'
  /** How the declaration of the XML is written. */
  readonly quote: '"' | "'"
  /** The account the documents are about, where it is another than the one asked for. */
  readonly documentIban: string | null
  /** Sends the documents as they are, whatever day was asked for. */
  readonly ignoresFrom: boolean
  /** How many days back it lets somebody ask. */
  readonly maxDays: number
  /** Whether the account offers its transactions as CAMT, or as MT940 alone. */
  readonly camt: boolean
  /** Whether the bank knows CAMT at all, whatever it says of the account. */
  readonly camtAnywhere: boolean
  /** The account the login has, where it is another than the one asked for. */
  readonly accountIban: string | null
  /** Refuses with these codes, as it does with 9942 where the PIN is wrong. */
  readonly refuses: { readonly at: Moment; readonly codes: readonly number[] } | null
  /** From when on in a fetch it looks at the PIN. Until then it takes any. */
  readonly looksAtPinFrom: 'first' | 'accounts' | 'second' | 'order'
  /** Writes the PIN into the sentence of a refusal. */
  readonly repeatsPin: boolean
  /** Asks for an approval with a code, 30 unless told otherwise, with the segment that belongs to it or without. */
  readonly wantsApproval: {
    readonly at: Moment
    readonly named: boolean
    readonly code?: number
  } | null
  /** Takes the message and never answers. */
  readonly silentAt: Moment | 'every' | null
  /** Answers with a page of the web. */
  readonly maintenanceAt: Moment | 'every' | null
  /** Answers with nothing, as if that were fine. */
  readonly emptyAt: Moment | 'every' | null
  /** How long it takes before it answers the question for the transactions. */
  readonly waitsMs: number
  /** Answers with these segments instead, under any status, and on request breaks off halfway. */
  readonly instead: {
    readonly at: Moment
    readonly status: number
    readonly segments: readonly AnswerSegment[]
    readonly cut?: boolean
  } | null
  /** Sends every message as it is, without the Base64 the standard asks for. */
  readonly bare: boolean
  /** Sends something as a document that is none, behind the others. */
  readonly nonsense: string | null
}

export const plainPlay: Play = {
  documents: [],
  noted: [],
  parts: 1,
  references: 'same',
  balances: 'right',
  quote: '"',
  documentIban: null,
  ignoresFrom: false,
  maxDays: 390,
  camt: true,
  camtAnywhere: true,
  accountIban: null,
  refuses: null,
  looksAtPinFrom: 'first',
  repeatsPin: false,
  wantsApproval: null,
  silentAt: null,
  maintenanceAt: null,
  emptyAt: null,
  waitsMs: 0,
  instead: null,
  bare: false,
  nonsense: null,
}

/**
 * What can be chosen from outside to look at the page (#1461): one of these
 * names and nothing else. Each begins from a bank without a fault.
 */
export const practiceCases: Readonly<Record<string, Partial<Play>>> = {
  fine: {},
  slow: { waitsMs: 20_000 },
  silent: { silentAt: 'first' },
  silent_order: { silentAt: 'order' },
  maintenance: { maintenanceAt: 'every' },
  approval: { wantsApproval: { at: 'first', named: true } },
  refused_order: { refuses: { at: 'order', codes: [9210] } },
  unreadable: { nonsense: '<html><body>Kein Kontoauszug</body></html>' },
  no_account: { accountIban: 'DE89370400440532013000' },
  no_camt: { camt: false },
  refused_pin: { refuses: { at: 'first', codes: [9800, 9942] } },
  unreadable_login: {
    instead: {
      at: 'first',
      status: 200,
      segments: [{ id: 'HIBPA', version: 3, content: 'x' }],
    },
  },
}

export interface PracticeBank {
  readonly address: string
  /** How often a customer signed in, refused or not. */
  readonly logins: number
  /** How often somebody asked who is no customer. */
  readonly anonymous: number
  /** How many messages came from a customer, each of them with a PIN. */
  readonly messages: number
  /** How many messages had a wrong PIN by the time it looked at it, whatever it said to them. */
  readonly wrongPins: number
  /** What was asked for, one after the other. */
  readonly segments: readonly string[]
  /** From which day on the transactions were asked for last. */
  readonly lastFrom: string | null
  /** The documents sent in the last answer, byte for byte. */
  readonly sent: readonly Uint8Array[]
  play(change: Partial<Play>): void
  /** Holds the next answer at a moment back until it is let go. */
  hold(at: Moment): { readonly reached: Promise<void>; readonly release: () => void }
  stop(): Promise<void>
}

export const practiceIban = 'DE02120300000000202051'
export const practiceLogin = 'probe-0815'

/** What the format has for somebody who is no customer. */
const nobody = '9999999999'

const known = new Set(['HKIDN', 'HKVVB', 'HKSYN', 'HKTAN', 'HKSPA', 'HKCAZ', 'HKEND'])

interface Dialog {
  readonly id: string
  readonly first: boolean
  readonly anonymous: boolean
  lastNumber: number
  /** What of the transactions is still to come. */
  rest: { readonly mark: string; readonly parts: readonly (readonly Uint8Array[])[] } | null
}

/** Whether these are transactions, as far as each of them has to have a day and an amount. */
const areEntries = (given: unknown): given is readonly CamtEntry[] =>
  Array.isArray(given) &&
  given.every((each: unknown) => {
    const { on, cents } = (each ?? {}) as Partial<CamtEntry>

    return typeof on === 'string' && /^\d{4}-\d\d-\d\d$/.test(on) && Number.isSafeInteger(cents)
  })

const fine: Said = { code: 10, text: 'Nachricht entgegengenommen.' }
const done: Said = { code: 20, text: 'Auftrag ausgeführt.' }
const nothingThere: Said = { code: 3010, text: 'Es liegen keine Umsätze vor.' }

/** The version of what a customer has there. */
const accountsVersion = 1

const day = (written: string): string | null =>
  /^\d{8}$/.test(written)
    ? `${written.slice(0, 4)}-${written.slice(4, 6)}-${written.slice(6)}`
    : null

/** The largest body it takes: a request has no more than a few segments. */
const largestBody = 1_000_000

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0

  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length

    if (size > largestBody) {
      throw new Error('Too large for a request.')
    }

    chunks.push(chunk)
  }

  return Buffer.concat(chunks).toString('utf8')
}

export async function startPracticeBank(options: {
  readonly pin: string
  readonly host?: string
  readonly port?: number
}): Promise<PracticeBank> {
  let played: Play = plainPlay
  let logins = 0
  let anonymous = 0
  let wrongPins = 0
  let messages = 0
  let lastFrom: string | null = null
  let sent: readonly Uint8Array[] = []
  const segments: string[] = []
  const dialogs = new Map<string, Dialog>()
  const holds = new Map<Moment, { readonly reached: () => void; readonly free: Promise<void> }>()

  /** A refusal, which ends the dialog. The sentence may repeat the PIN, as a careless bank might. */
  const refusal = (codes: readonly number[], pin: string): Said[] =>
    codes.map((code) => ({
      code,
      text: played.repeatsPin
        ? `Abgelehnt mit der PIN ${pin}.`
        : code === 9942
          ? 'PIN ungültig.'
          : 'Der Auftrag wurde abgelehnt.',
    }))

  const wantsApproval = (to: number, named: boolean, code = 30): AnswerSegment[] => [
    aboutMessage(fine),
    aboutOrder(to, { code, text: 'Auftrag empfangen, bitte freigeben.' }),
    ...(named
      ? [{ id: 'HITAN', version: 7, to, content: '4++UEBUNG-1+Bitte in der App freigeben.' }]
      : []),
  ]

  /**
   * The first dialog gets the number of the system, and any gets the
   * parameters and the account in so far as it has not got them yet, which
   * the client says with their versions.
   */
  function signIn(message: AskedMessage): AnswerSegment[] {
    const at = (id: string) => message.orders.find((order) => order.id === id)?.number ?? 0
    const synchronized = at('HKSYN')
    const held = (index: number) =>
      message.orders.find((order) => order.id === 'HKVVB')?.elements[index]
    const account =
      `202051::280:${practiceBankCode}+${played.accountIban ?? practiceIban}+${escaped(message.user)}+1+EUR` +
      `+Elektro Nord GmbH++Girokonto++HKSPA:1+${played.camt ? 'HKCAZ:1' : 'HKKAZ:1'}`

    return [
      aboutMessage({ code: 3060, text: 'Es gibt Hinweise.' }),
      aboutOrder(
        at('HKVVB'),
        { code: 3050, text: 'Neue Parameter enthalten.' },
        { code: 3920, text: 'Zugelassene Verfahren für den Benutzer', with: ['946'] },
        { code: 901, text: 'PIN gültig.' },
        { code: 20, text: 'Anmeldung erfolgreich.' },
      ),
      ...(held(0) === String(parametersVersion)
        ? []
        : bankParameters(at('HKVVB'), played.maxDays, played.camtAnywhere)),
      ...(synchronized === 0
        ? []
        : [
            {
              id: 'HISYN',
              version: 4,
              to: synchronized,
              content: `UEBUNG${randomBytes(8).toString('hex')}`,
            },
          ]),
      ...(held(1) === String(accountsVersion)
        ? []
        : [
            {
              id: 'HIUPA',
              version: 4,
              to: at('HKVVB'),
              content: `${escaped(message.user)}+${String(accountsVersion)}+0`,
            },
            { id: 'HIUPD', version: 6, to: at('HKVVB'), content: account },
          ]),
      ...(at('HKTAN') === 0
        ? []
        : [
            aboutOrder(at('HKTAN'), { code: 3076, text: 'Keine starke Anmeldung notwendig.' }),
            { id: 'HITAN', version: 7, to: at('HKTAN'), content: '4++noref+nochallenge' },
          ]),
    ]
  }

  function transactions(dialog: Dialog, order: AskedSegment): AnswerSegment[] {
    const mark = plain(order.elements[6])

    if (mark !== '' && mark !== dialog.rest?.mark) {
      return [
        aboutMessage({ code: 9050, text: 'Teilweise fehlerhaft.' }),
        aboutOrder(order.number, { code: 9210, text: 'Unbekannter Aufsetzpunkt.' }),
      ]
    }

    if (plain(split(order.elements[0] ?? '', ':')[0]) !== practiceIban) {
      return [
        aboutMessage({ code: 9050, text: 'Teilweise fehlerhaft.' }),
        aboutOrder(order.number, { code: 9210, text: 'Dieses Konto gibt es nicht.' }),
      ]
    }

    let parts = dialog.rest?.parts ?? []
    let noted: readonly Uint8Array[] = []

    if (mark === '') {
      lastFrom = day(order.elements[3] ?? '')

      const writing = {
        iban: played.documentIban ?? practiceIban,
        from: played.ignoresFrom ? null : lastFrom,
        references: played.references,
        balances: played.balances,
        quote: played.quote,
      }
      const documents = [
        ...played.documents.flatMap(
          (entries, index) => statementOf(entries, String(index), writing) ?? [],
        ),
        ...(played.nonsense === null ? [] : [Buffer.from(played.nonsense, 'utf8')]),
      ]
      const inEach = Math.max(1, Math.ceil(documents.length / played.parts))

      parts = Array.from({ length: Math.ceil(documents.length / inEach) }, (_, index) =>
        documents.slice(index * inEach, (index + 1) * inEach),
      )
      noted = [statementOf(played.noted, 'noted', { ...writing, balances: 'none' }) ?? []].flat()
      sent = documents
    }

    const [now, ...rest] = parts

    if (now === undefined) {
      return [aboutMessage(fine), aboutOrder(order.number, nothingThere)]
    }

    const next = `TEIL-${String(rest.length)}`

    dialog.rest = rest.length === 0 ? null : { mark: next, parts: rest }

    return [
      aboutMessage(fine),
      aboutOrder(
        order.number,
        rest.length === 0
          ? done
          : { code: 3040, text: 'Es liegen weitere Umsätze vor.', with: [next] },
      ),
      {
        id: 'HICAZ',
        version: 1,
        to: order.number,
        content:
          `${practiceIban}:UEBUNGDEXXX:202051::280:${practiceBankCode}` +
          `+${escaped('urn:iso:std:iso:20022:tech:xsd:camt.052.001.08')}` +
          `+${now.map(binary).join(':')}` +
          (noted.length === 0 ? '' : `+${noted.map(binary).join(':')}`),
      },
    ]
  }

  /** What the bank says to a message, or how it says nothing. */
  async function answer(
    text: string,
  ): Promise<
    string | 'silence' | 'maintenance' | 'empty' | { text: string; status: number; cut: boolean }
  > {
    const message = readMessage(text)

    if (message === null) {
      return writeMessage({ dialog: '0', number: 1 }, [
        aboutMessage({ code: 9010, text: 'Das ist keine Nachricht.' }),
      ])
    }

    const asked = message.orders.map((order) => order.id)
    const login = message.orders.find((order) => order.id === 'HKIDN')

    const unknown = message.user === '' && plain(login?.elements[1]) === nobody

    segments.push(...asked.filter((id) => id.startsWith('HK')))
    logins += login === undefined || unknown ? 0 : 1
    anonymous += unknown ? 1 : 0

    let dialog = dialogs.get(message.dialog)

    if (login !== undefined && message.dialog === '0') {
      dialog = {
        id: `UE${randomBytes(8).toString('hex')}`,
        first: asked.includes('HKSYN'),
        anonymous: unknown,
        lastNumber: 0,
        rest: null,
      }
      dialogs.set(dialog.id, dialog)
    }

    const envelope = { dialog: dialog?.id ?? message.dialog, number: message.number }
    const end = (...said: readonly Said[]) => {
      dialogs.delete(envelope.dialog)

      return writeMessage(envelope, [aboutMessage(...said)])
    }

    if (
      dialog === undefined ||
      message.number !== dialog.lastNumber + 1 ||
      message.endNumber !== message.number ||
      message.saidLength !== message.length
    ) {
      return end(
        { code: 9010, text: 'Nummer oder Länge der Nachricht stimmt nicht.' },
        { code: 9800, text: 'Dialog abgebrochen.' },
      )
    }

    dialog.lastNumber = message.number

    const stranger = message.orders.find((order) => !known.has(order.id))

    if (stranger !== undefined || asked.length === 0) {
      return writeMessage(envelope, [
        aboutMessage({ code: 9050, text: 'Teilweise fehlerhaft.' }),
        ...(stranger === undefined
          ? []
          : [aboutOrder(stranger.number, { code: 9010, text: 'Unbekannter Auftrag.' })]),
      ])
    }

    const order = message.orders.find(({ id }) => id === 'HKSPA' || id === 'HKCAZ')
    const moment: Moment | null =
      login !== undefined
        ? dialog.anonymous
          ? 'anonymous'
          : dialog.first
            ? 'first'
            : 'second'
        : order?.id === 'HKSPA'
          ? 'accounts'
          : order?.id === 'HKCAZ'
            ? plain(order.elements[6]) === ''
              ? 'order'
              : 'next'
            : asked.includes('HKEND') && !dialog.anonymous
              ? 'end'
              : null

    const now = (when: Moment | 'every' | null) => when === 'every' || (when ?? '') === moment
    // Nobody looks at it for the first time where somebody signs off.
    const looks =
      !dialog.anonymous &&
      Math.max(0, withPin.indexOf(moment ?? 'first')) >= withPin.indexOf(played.looksAtPinFrom)
    const wrongPin = looks && message.pin !== options.pin

    wrongPins += wrongPin ? 1 : 0
    messages += dialog.anonymous ? 0 : 1

    if (moment !== null) {
      const held = holds.get(moment)

      if (held !== undefined) {
        holds.delete(moment)
        held.reached()
        await held.free
      }

      if (moment === 'order' && played.waitsMs > 0) {
        // Not what keeps the bank from ending.
        await waited(played.waitsMs, undefined, { ref: false })
      }
    }

    if (now(played.silentAt)) {
      return 'silence'
    }

    if (now(played.maintenanceAt)) {
      return 'maintenance'
    }

    if (now(played.emptyAt)) {
      return 'empty'
    }

    if (moment !== null && played.instead?.at === moment) {
      const { segments: said, status, cut = false } = played.instead

      return { text: writeMessage(envelope, said), status, cut }
    }

    if ((!dialog.anonymous && message.user !== practiceLogin) || wrongPin) {
      return end(...refusal([9800, 9942], message.pin))
    }

    if (moment !== null && played.refuses?.at === moment) {
      const said = refusal(played.refuses.codes, message.pin)

      return login !== undefined
        ? end(...said)
        : writeMessage(envelope, [
            aboutMessage({ code: 9050, text: 'Teilweise fehlerhaft.' }),
            aboutOrder(order?.number ?? 0, ...said),
          ])
    }

    if (moment !== null && played.wantsApproval?.at === moment) {
      return writeMessage(
        envelope,
        wantsApproval(
          (login ?? order)?.number ?? 0,
          played.wantsApproval.named,
          played.wantsApproval.code,
        ),
      )
    }

    if (dialog.anonymous && login !== undefined) {
      return writeMessage(envelope, [
        aboutMessage(fine),
        aboutOrder(login.number, done),
        ...bankParameters(login.number, played.maxDays, played.camtAnywhere),
      ])
    }

    if (login !== undefined) {
      return writeMessage(envelope, signIn(message))
    }

    if (asked.includes('HKEND')) {
      return end(fine, { code: 100, text: 'Dialog beendet.' })
    }

    // Somebody who is no customer has no accounts either.
    if (dialog.anonymous) {
      return end(...refusal([9800], ''))
    }

    if (order?.id === 'HKCAZ') {
      return writeMessage(envelope, transactions(dialog, order))
    }

    return writeMessage(envelope, [
      aboutMessage(fine),
      aboutOrder(order?.number ?? 0, done),
      {
        id: 'HISPA',
        version: 1,
        to: order?.number ?? 0,
        content: `J:${played.accountIban ?? practiceIban}:UEBUNGDEXXX:202051::280:${practiceBankCode}`,
      },
    ])
  }

  async function serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await bodyOf(request)

    // Only here: how the preview puts transactions in that name its own invoices.
    if (request.method === 'PUT' && request.url === '/practice/entries') {
      const { documents, noted = [] } = (JSON.parse(body) ?? {}) as Partial<Play>

      // Kept as they are where these are none, or the next question would end in a fault.
      if (!Array.isArray(documents) || !documents.every(areEntries) || !areEntries(noted)) {
        response.writeHead(400).end()

        return
      }

      played = { ...played, documents, noted }
      response.writeHead(204).end()

      return
    }

    // Only here as well: which fault the page is looked at with.
    if (request.method === 'PUT' && request.url === '/practice/case') {
      const wanted: unknown = JSON.parse(body)

      if (typeof wanted !== 'string' || !Object.hasOwn(practiceCases, wanted)) {
        response.writeHead(400).end()

        return
      }

      const { documents, noted } = played

      played = { ...plainPlay, documents, noted, ...practiceCases[wanted] }
      response.writeHead(204).end()

      return
    }

    if (request.method !== 'POST' || request.url !== '/') {
      response.writeHead(404).end()

      return
    }

    const said = await answer(Buffer.from(body, 'base64').toString('latin1'))

    if (said === 'silence') {
      return
    }

    if (said === 'empty') {
      response.writeHead(200, { 'Content-Type': 'text/plain' }).end()

      return
    }

    if (said === 'maintenance') {
      response
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end('<html><body>Wartung</body></html>')

      return
    }

    const { text, status, cut } =
      typeof said === 'string' ? { text: said, status: 200, cut: false } : said
    const written = Buffer.from(text, 'latin1').toString(played.bare ? 'latin1' : 'base64')

    response.writeHead(status, { 'Content-Type': 'text/plain' })

    if (cut) {
      response.write(written.slice(0, written.length / 2), () => response.destroy())
    } else {
      response.end(written, 'latin1')
    }
  }

  const server = createServer((request, response) => {
    serve(request, response).catch(() => {
      if (!response.headersSent) {
        response.writeHead(400)
      }

      response.end()
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, options.host ?? '127.0.0.1', resolve)
  })

  return {
    address: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`,
    get logins() {
      return logins
    },
    get anonymous() {
      return anonymous
    },
    get messages() {
      return messages
    },
    get wrongPins() {
      return wrongPins
    },
    get segments() {
      return [...segments]
    },
    get lastFrom() {
      return lastFrom
    },
    get sent() {
      return sent
    },
    play(change) {
      played = { ...played, ...change }
    },
    hold(at) {
      let reach: () => void = () => undefined
      let release: () => void = () => undefined
      const reached = new Promise<void>((resolve) => {
        reach = resolve
      })
      const free = new Promise<void>((resolve) => {
        release = resolve
      })

      holds.set(at, { reached: reach, free })

      return { reached, release }
    },
    async stop() {
      const closed = new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })

      // Also those it never answered, which would keep it open.
      server.closeAllConnections()
      await closed
    },
  }
}
