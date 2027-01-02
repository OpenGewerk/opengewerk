import type { IsoDate } from '@opengewerk/domain'
import {
  BankCommunicationError,
  type ClientResponse,
  type CustomerMessage,
  CustomerOrderMessage,
  type Dialog,
  FinTSClient,
  FinTSConfig,
  HttpClient,
  Message,
} from 'lib-fints'

import type { Tries } from './access.js'
import { NotSent, post } from './post.js'
import { codesIn, documentsIn, messageStart, textOf } from './raw-answer.js'

/**
 * The connection to a bank over FinTS (#1461, ADR 0019), and the one file
 * that knows the library for it.
 *
 * It asks for transactions and for nothing else, once, and says how that
 * ended. What leaves here is a kind and the codes of the bank: never a
 * sentence of the bank, never an error of the library and nothing it was
 * caused by, because a bank may write into its answer what it was sent, the
 * PIN included.
 */

export interface BankAccess {
  readonly url: string
  readonly bankCode: string
  readonly login: string
  readonly pin: string
  readonly iban: string
  /** The number the product is registered with at the German banks. */
  readonly productId: string
}

export type Answer =
  /** The documents byte for byte as the bank sent them; none where there are no transactions. */
  | {
      readonly kind: 'documents'
      readonly documents: readonly Uint8Array[]
      readonly systemId: string | null
    }
  /** The bank said no. With `lock` it must not be asked again with the same PIN. */
  | { readonly kind: 'refused'; readonly lock: boolean; readonly codes: readonly number[] }
  /** Something came that makes no sense. With `lock` it answered a login, which may be refused. */
  | { readonly kind: 'unreadable'; readonly lock: boolean }
  /** An answer to a login that says neither that it was taken nor that it was not. */
  | { readonly kind: 'unclear' }
  /** `no_answer` where the PIN went out and nothing came back, `unreachable` where it does not matter. */
  | { readonly kind: 'approval' | 'no_camt' | 'no_account' | 'unreachable' | 'no_answer' }

/** What a bank answered, and what the PIN went through for it. */
export interface Asked {
  readonly answer: Answer
  readonly tries: Tries
}

/** What has to be written down on the way, each called once at most and waited for. */
export interface Steps {
  /** Before the first message with the PIN. Nothing is sent where it says no or fails. */
  readonly opening: () => Promise<boolean>
  /** Once the bank took the last login, before the question for the transactions. */
  readonly accepted: () => Promise<void>
}

/**
 * The codes that speak of the PIN or of an access that is locked: 9942 PIN
 * wrong, 9910 and 9930 and 9931 access locked, 3938 locked for now. Those
 * below 9000 are no error to the format and still say that the PIN is good
 * for nothing: 3916 and 3932 it has to be changed first, 3918 and 3931 it is
 * locked. The PIN is what signs a message here, so those that speak of a
 * signature are about it as well: 9040, 9340 and 9941 wrong, 9030, 9330, 9350
 * and 9360 locked. Some of the codes have other meanings beside. With any of
 * them the bank is not asked again, whatever else it says: one more wrong try
 * may lock the account for the owner as well.
 */
export const alwaysLock: ReadonlySet<number> = new Set([
  9942, 9910, 9930, 9931, 3938, 3916, 3918, 3931, 3932, 9030, 9040, 9330, 9340, 9350, 9360, 9941,
])

/** The whole message refused, and the dialog broken off: at a login that may be the PIN. */
const mayBeTheLogin = new Set([9000, 9800])

/** What says no more than that something else in the answer is an error. */
const pointsElsewhere = new Set([9000, 9050, 9800])

/**
 * What a bank says of a question that is wrong in itself, as one for days too
 * far back. Of any other error nobody knows whether it had looked at the PIN.
 */
const wrongQuestion = 9210

/** A strong login is wanted, which is an approval and no wrong PIN. */
const strongLogin = 9075

/** What a bank says where it wants an approval: that, or a strong login. */
const wantsApproval = new Set([strongLogin, 30, 3955, 3956, 3957])

/** An order carried out, and the ways to approve that the user has: a bank says so of a login it took. */
const provesLogin = new Set([20, 3920])

/** There are no transactions. */
const nothingThere = 3010

/** From here on a code is an error. */
const firstError = 9000

/** How long the bank has for one message, unless told otherwise. */
export const messageWaitMs = 30_000

/** How long it has for the end of a dialog nobody needs any more. */
const goodbyeWaitMs = 5_000

/** The version of the product, which the banks take with five signs at most. */
const productVersion = '1'

const plainIban = (iban: string): string => iban.replaceAll(/\s/g, '').toUpperCase()

/** What became of one message to the bank. */
interface Exchange {
  /** Whether it signed in, so that a refusal may be about the PIN. */
  readonly login: boolean
  /** Whether it asked for the transactions. */
  readonly order: boolean
  /** Whether it signed off, which nobody needs an answer to. */
  readonly end: boolean
  /**
   * `unsent` where nothing left this machine, `nothing` where no answer came, or none of a bank:
   * an error of the server, a page of the web.
   */
  outcome: 'unsent' | 'nothing' | 'unreadable' | 'read'
  codes: readonly number[]
  /** How many documents each segment with transactions has. */
  documents: readonly number[]
}

const locks = ({ codes }: Exchange): boolean => codes.some((code) => alwaysLock.has(code))

/**
 * Whether an answer shows that the bank took a login. That it names no error
 * is not enough: it may do no more than warn of a PIN that is not good. So
 * there has to be a sign of it, and no warning about the user that is not known.
 */
const isProven = (login: Exchange): boolean =>
  login.outcome === 'read' &&
  login.codes.some((code) => provesLogin.has(code)) &&
  !login.codes.some(
    (code) => code >= firstError || (code >= 3900 && code < 4000 && !provesLogin.has(code)),
  )

/** Whether the bank says why it refused the question for the transactions, and that is not the PIN. */
function isExplained({ codes }: Exchange): boolean {
  const errors = codes.filter((code) => code >= firstError)
  const known = (code: number) => code === wrongQuestion || code === strongLogin

  return (
    errors.length === 0 ||
    (errors.some(known) && errors.every((code) => known(code) || pointsElsewhere.has(code)))
  )
}

/**
 * Whether something went out with the PIN and what became of it nobody knows.
 * `before` is what went out until then: once the bank took the PIN, it may
 * say nothing to somebody who signs off.
 */
function isUnclear(exchange: Exchange, before: readonly Exchange[]): boolean {
  if (exchange.outcome === 'unsent') {
    return false
  }

  if (exchange.outcome !== 'read') {
    return !(exchange.end && before.some((each) => each.login && isProven(each)))
  }

  return exchange.login
    ? !isProven(exchange) && !exchange.codes.some((code) => wantsApproval.has(code))
    : exchange.order && !isExplained(exchange)
}

/** The first of them that is unclear. */
const unclearOf = (exchanges: readonly Exchange[]): Exchange | undefined =>
  exchanges.find((exchange, index) => isUnclear(exchange, exchanges.slice(0, index)))

/** Whether the bank took the login of a dialog. */
function loginTaken(exchanges: readonly Exchange[]): boolean {
  const login = exchanges.find((exchange) => exchange.login)

  return login !== undefined && isProven(login)
}

/**
 * What all that was sent does to the count of unclear tries. Every message
 * has the PIN in it, and when a bank looks at it is its own affair: so the
 * answer to the question for the transactions settles it, and nothing before.
 */
function triesOf(exchanges: readonly Exchange[]): Tries {
  if (exchanges.some((each) => each.order && each.outcome === 'read' && isExplained(each))) {
    return 'cleared'
  }

  return unclearOf(exchanges) === undefined ? 'kept' : 'one_more'
}

/**
 * The way to the bank, in place of the library's own, which tells an answer
 * it cannot read from none at all in no way, and keeps the codes in it to
 * itself. The library writes and reads the messages as before.
 */
class Connection extends HttpClient {
  /** Of the dialog there is. */
  exchanges: Exchange[] = []
  /** Of all dialogs. */
  readonly all: Exchange[] = []
  private opened = false
  private accepted = false

  constructor(
    url: string,
    /** A moment of `performance.now()`, from which on nothing is sent any more. */
    private readonly deadline: number,
    protected waitMs: number,
    private readonly steps: Steps,
  ) {
    super(url)
  }

  /** The message after which nothing more goes out, because it is not known what became of the PIN. */
  unclear(): Exchange | undefined {
    return unclearOf(this.all)
  }

  override async sendMessage(message: CustomerMessage): Promise<Message> {
    const body = Buffer.from(message.encode(), 'latin1').toString('base64')
    const order = message.findSegment('HKCAZ') !== undefined

    // Some of these codes are no error to the library, which would go on, with the PIN in each message.
    if (this.all.some(locks)) {
      throw new BankCommunicationError('The bank said not to ask again.')
    }

    // Whatever the library makes of it: another message would be another try for a bank that counts.
    if (this.unclear() !== undefined) {
      throw new BankCommunicationError('Nobody knows what became of the PIN.')
    }

    if (!this.opened) {
      if (!(await this.steps.opening().catch(() => false))) {
        throw new BankCommunicationError('Nothing may be sent.')
      }

      this.opened = true
    }

    // The library sends the question only behind an answer to the login, which is read by then.
    if (order && !this.accepted && loginTaken(this.exchanges)) {
      this.accepted = true
      await this.steps.accepted()
    }

    if (performance.now() >= this.deadline) {
      throw new BankCommunicationError('The time for the bank is up.')
    }

    const exchange: Exchange = {
      login: message.findSegment('HKIDN') !== undefined,
      order,
      end: message.findSegment('HKEND') !== undefined,
      outcome: 'nothing',
      codes: [],
      documents: [],
    }

    this.exchanges.push(exchange)
    this.all.push(exchange)

    try {
      const reply = await post(new URL(this.url), body, {
        deadline: this.deadline,
        waitMs: this.waitMs,
      })
      const succeeded = reply.status >= 200 && reply.status < 300
      const sent = reply.body.toString('latin1').trim()
      const text = textOf(sent)
      const isMessage = text.startsWith(messageStart)

      exchange.codes = codesIn(text, !reply.whole)

      if (succeeded ? isMessage : exchange.codes.length > 0) {
        exchange.outcome = 'unreadable'
      }

      // One without its Base64 is good for its codes alone: its documents may not be what they were.
      if (!succeeded || !reply.whole || !isMessage || sent === text) {
        throw new Error('No message of a bank.')
      }

      exchange.documents = documentsIn(text)

      const answer = Message.decode(
        text,
        message instanceof CustomerOrderMessage && message.supportsPartedResponseSegments
          ? message.orderResponseSegId
          : undefined,
      )

      if (answer.getBankAnswers().length === 0) {
        throw new Error('No answer of a bank.')
      }

      exchange.outcome = 'read'

      return answer
    } catch (error) {
      if (error instanceof NotSent) {
        exchange.outcome = 'unsent'
      }

      // Without what caused it, which may repeat what the bank wrote.
      throw new BankCommunicationError('The bank did not answer, or with nothing that can be read.')
    }
  }
}

/** The question whether a bank is there, which ends with the first answer. */
class Knock extends Connection {
  override async sendMessage(message: CustomerMessage): Promise<Message> {
    if (this.all.length > 0) {
      if (message.findSegment('HKEND') === undefined) {
        throw new BankCommunicationError('The question is answered.')
      }

      this.waitMs = Math.min(this.waitMs, goodbyeWaitMs)
    }

    return super.sendMessage(message)
  }
}

/**
 * Lets every dialog of a client go over a connection. The library makes both
 * inside of itself, so the dialog is met where the client keeps it, a private
 * place, which the exact version in `package.json` holds still.
 */
function connect(client: FinTSClient, connection: Connection): void {
  let current: Dialog | undefined

  Object.defineProperty(client, 'currentDialog', {
    get: () => current,
    set: (dialog: Dialog) => {
      dialog.httpClient = connection
      current = dialog
    },
  })
}

/** The errors among the codes of a login, but for those that say no more than that it wants an approval. */
function errorsAtLogin(codes: readonly number[]): readonly number[] {
  // Once and not for each code: a bank may send hundreds of thousands.
  const approval = codes.includes(strongLogin)

  return [...new Set(codes)].filter(
    (code) =>
      code >= firstError && code !== strongLogin && !(approval && pointsElsewhere.has(code)),
  )
}

/**
 * Whether the PIN may have been refused in a dialog, by what came over the
 * line and whatever the library made of it. Where that is not clear it
 * counts as refused: the same PIN is not sent once more to find out.
 */
function refusedPin(exchanges: readonly Exchange[], first: boolean): Answer | null {
  const said = [...new Set(exchanges.flatMap(({ codes }) => codes))]

  if (said.some((code) => alwaysLock.has(code))) {
    return {
      kind: 'refused',
      lock: true,
      codes: said.filter((code) => code >= firstError || alwaysLock.has(code)),
    }
  }

  const login = exchanges.find((exchange) => exchange.login)
  const errors = errorsAtLogin(login?.codes ?? [])

  // Behind a first login that was taken, a refusal of the second may be about something else.
  if (first ? errors.length > 0 : errors.some((code) => mayBeTheLogin.has(code))) {
    return { kind: 'refused', lock: true, codes: errors }
  }

  return login?.outcome === 'unreadable' ? { kind: 'unreadable', lock: true } : null
}

/** What went wrong with an answer that says nothing against the PIN, or null where nothing did. */
function troubleIn(exchanges: readonly Exchange[], response: ClientResponse): Answer | null {
  const codes = [...new Set(response.bankAnswers.map((answer) => answer.code))]
  const errors = codes.filter((code) => code >= firstError)

  // An approval counts as a success with the library, which has not looked at the rest then.
  if (response.requiresTan) {
    return { kind: 'approval' }
  }

  if (response.success) {
    // An error may still be among the codes, of the question for the accounts, which a bank may
    // refuse: what it adds is not needed.
    return null
  }

  if (codes.includes(strongLogin)) {
    return { kind: 'approval' }
  }

  if (errors.length > 0) {
    return { kind: 'refused', lock: errors.some((code) => mayBeTheLogin.has(code)), codes: errors }
  }

  if (codes.length > 0) {
    return null
  }

  return exchanges.at(-1)?.outcome === 'unreadable'
    ? { kind: 'unreadable', lock: false }
    : { kind: 'unreachable' }
}

/**
 * What to say where a message was left open, or null where none was or the
 * bank named an error with the question. Not left to the library, which goes
 * without the answer about the accounts, takes a login for good that does no
 * more than warn, and tells what was not sent as not answered.
 */
function leftOpen(connection: Connection): Answer | null {
  const open = connection.unclear()

  if (open === undefined || (open.order && open.outcome === 'read')) {
    return null
  }

  switch (open.outcome) {
    case 'nothing':
      return { kind: 'unreachable' }
    case 'unreadable':
      return { kind: 'unreadable', lock: false }
    default:
      return { kind: 'unclear' }
  }
}

/**
 * The library throws where a bank wants an approval and leaves out the
 * segment that belongs to it. Its other errors say that the answer makes no
 * sense to it.
 */
const thrown = (error: unknown): Answer =>
  error instanceof Error && error.message.startsWith('HITAN segment not found')
    ? { kind: 'approval' }
    : { kind: 'unreadable', lock: false }

/**
 * Whether a bank answers at all, asked without the login and without the PIN:
 * the format has a dialog for somebody who is no customer. Any message of a
 * bank will do, a refusal too, and what it says is about nobody. The client
 * is one of its own, which has never been told who asks.
 */
export async function bankIsThere(
  access: Pick<BankAccess, 'url' | 'bankCode' | 'productId'>,
  deadline: number,
  waitMs: number = messageWaitMs,
): Promise<boolean> {
  const client = new FinTSClient(
    FinTSConfig.forFirstTimeUse(access.productId, productVersion, access.url, access.bankCode),
  )
  const connection = new Knock(access.url, deadline, waitMs, {
    opening: () => Promise.resolve(true),
    accepted: () => Promise.resolve(),
  })

  connect(client, connection)

  try {
    await client.synchronize()
  } catch {
    // What came is known, whatever the library makes of it.
  }

  const outcome = connection.all[0]?.outcome

  return outcome === 'read' || outcome === 'unreadable'
}

/**
 * Asks a bank for the transactions of an account.
 *
 * `from` says from which day on, once the bank has said how many days back
 * it lets anybody ask. `deadline` is a moment of `performance.now()`: past
 * it nothing more is sent, so that all of it has come to its end `waitMs`
 * after it at the latest, or as long as a connection may take.
 */
export async function askBank(
  access: BankAccess,
  from: (maxDays: number | null) => IsoDate,
  deadline: number,
  waitMs: number,
  steps: Steps,
): Promise<Asked> {
  const connection = new Connection(access.url, deadline, waitMs, steps)
  const answer = await transactionsOver(connection, access, from, deadline)
  const tries = triesOf(connection.all)

  return {
    answer: answer.kind === 'unreachable' && tries === 'one_more' ? { kind: 'no_answer' } : answer,
    tries,
  }
}

async function transactionsOver(
  connection: Connection,
  access: BankAccess,
  from: (maxDays: number | null) => IsoDate,
  deadline: number,
): Promise<Answer> {
  const config = FinTSConfig.forFirstTimeUse(
    access.productId,
    productVersion,
    access.url,
    access.bankCode,
    access.login,
    access.pin,
  )
  const client = new FinTSClient(config)

  connect(client, connection)

  let first = true

  try {
    const signedIn = await client.synchronize()
    const failedLogin =
      refusedPin(connection.exchanges, first) ??
      leftOpen(connection) ??
      troubleIn(connection.exchanges, signedIn)

    if (failedLogin !== null) {
      return failedLogin
    }

    if (!signedIn.success) {
      return { kind: 'unreadable', lock: false }
    }

    const account = config.bankingInformation.upd?.bankAccounts.find(
      ({ iban }) => iban !== undefined && plainIban(iban) === plainIban(access.iban),
    )

    if (account === undefined) {
      return { kind: 'no_account' }
    }

    // Asked here, because the library would go over to MT940 without a word.
    if (
      !config.isTransactionSupported('HKCAZ') ||
      !config.isAccountTransactionSupported(account, 'HKCAZ')
    ) {
      return { kind: 'no_camt' }
    }

    // The accounts are known by now. Asked for them once more in the next dialog, a bank that
    // refuses the question would end it before the transactions.
    for (const each of config.bankingInformation.upd?.bankAccounts ?? []) {
      each.isSepaAccount ??= true
    }

    if (performance.now() >= deadline) {
      return { kind: 'unreachable' }
    }

    const maxDays = config.getTransactionParameters<{ maxDays?: number }>('HKCAZ')?.maxDays || null
    // Midnight in UTC, because that is how the library writes the day down.
    const since = new Date(`${from(maxDays)}T00:00:00Z`)

    first = false
    connection.exchanges = []

    const answer = await client.getAccountStatements(account, since)
    const trouble =
      refusedPin(connection.exchanges, first) ??
      leftOpen(connection) ??
      troubleIn(connection.exchanges, answer)

    if (trouble !== null) {
      return trouble
    }

    // Also where the library could not read a document itself, as one without a balance.
    const documents = (answer.rawDocuments ?? []).map((document) => document.bytes)
    const came = connection.exchanges.flatMap((exchange) => exchange.documents)

    // The library leaves out what is beyond 99 in one segment, and a segment of a version it does
    // not know, without a word.
    // Taken as it is, that would be a success with transactions missing for good.
    if (came.reduce((sum, count) => sum + count, 0) !== documents.length) {
      return { kind: 'unreadable', lock: false }
    }

    return documents.length > 0 || answer.bankAnswers.some(({ code }) => code === nothingThere)
      ? {
          kind: 'documents',
          documents,
          systemId: config.bankingInformation.systemId || null,
        }
      : { kind: 'unreadable', lock: false }
  } catch (error) {
    return refusedPin(connection.exchanges, first) ?? thrown(error)
  }
}
