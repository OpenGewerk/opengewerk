import {
  type BeforeApplicationShutdown,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common'
import {
  type BankFetchNote,
  bankFetchNote,
  bankFetchSentences,
  type IsoDate,
  largestFileBytes,
  type TenantId,
} from '@opengewerk/domain'
import {
  Database,
  fileRowFor,
  type SecretKey,
  type TenantTransaction,
} from '@opengewerk/platform-server'

import { SECRETS } from '../../api/handed-in.js'
import type { RequestIdentity } from '../../api/identity.js'
import { IncomingFiles } from '../../api/incoming-file.js'
import { readSecret } from '../../secrets/store.js'
import { todayInGermany } from '../../today.js'
import { keepStatements } from '../bank.js'
import { balancesFit } from '../read-balances.js'
import { type ReadStatement, readStatements, UnreadableStatement } from '../read-camt.js'
import {
  type BankAccessRow,
  claimRun,
  closeLogin,
  type FetchFailure,
  finishRun,
  forgetMissing,
  holdPlace,
  isLastTry,
  isLocked,
  isRunning,
  isUnfinished,
  keepRun,
  lockAccess,
  openLogin,
  readAccess,
  type Run,
  type RunResult,
  type Tries,
} from './access.js'
import { alwaysLock, askBank, type Asked, bankIsThere, messageWaitMs } from './fints.js'
import { type Days, fetchFrom } from './period.js'

/**
 * What fetching transactions from a bank takes (#1461). An instance hands in
 * none, and then there is no route for it and no word of it on the page.
 */
export interface BankFetching {
  /** The number the product is registered with at the German banks. */
  readonly productId: string
  /** Why an address is not one the login may be sent to, or null where it is. */
  readonly addressProblem: (address: string) => string | null
  /** How long a message, the bank as a whole and the checks of all documents may take. Shorter in tests. */
  readonly limits?: {
    readonly messageMs: number
    readonly bankMs: number
    readonly scanMs: number
  }
}

/** What `ApiModule` was handed in for it. */
export const BANK_FETCHING = Symbol('BankFetching')

const usualLimits = { messageMs: messageWaitMs, bankMs: 120_000, scanMs: 600_000 }

/**
 * How long the place is kept for the bank: longer than it has, the last
 * message it may take its time with among it.
 */
const placeForBankMs = 180_000

/**
 * How long it is kept from one document to the next. A single one may wait
 * for a place on the virus scanner and then be scanned for minutes.
 */
const placeForDocumentMs = 360_000

/** How the bank page is told that and how transactions are fetched. */
export interface FetchingView {
  readonly running: boolean
  /** The bank refused the login or may have, and is not asked again until there is another PIN. */
  readonly locked: boolean
  /** The last fetch that worked. */
  readonly last: { readonly at: string; readonly added: number } | null
  /** How the last one ended, where it brought nothing. */
  readonly failure: FetchFailure | null
  /** The bank left one try without an answer, and is not asked again if it does so once more. */
  readonly lastTry: boolean
  readonly balanceDiffers: boolean
  /** From when to when there are days the bank gives no more, until somebody has read them in. */
  readonly missing: Days | null
}

/** An end the database did not take, with all it needs to be written later. */
interface Unwritten {
  readonly identity: RequestIdentity
  readonly run: Run
  readonly failure: FetchFailure
  readonly tries: Tries
  /** The PIN the bank refused, where it did. */
  readonly refusedPin: string | null
  readonly endedAt: Date
}

/** Ends a fetch with a kind and nothing else: there is no sentence in it that could be written anywhere. */
class FetchFailed extends Error {
  constructor(
    readonly failure: FetchFailure,
    readonly codes: readonly number[] = [],
    /** Whether the bank must not be asked with this PIN any more. */
    readonly lock = false,
  ) {
    super(failure)
  }
}

/** The place of a fetch while it runs. */
interface Place {
  run: Run
  /** What the fetch does to the count of unclear tries, should it end here. */
  tries: Tries
  /** Until when the bank may be asked, a moment of `performance.now()`. */
  readonly deadline: number
}

/** The place went to another fetch, or its time is up: nothing may be written. */
class PlaceLost extends Error {}

/** One of the sentences of a fetch, with what to do now. */
const sentenceOf = (note: BankFetchNote): string => {
  const { said, advice } = bankFetchSentences[note]

  return advice === null ? said : `${said} ${advice}`
}

/**
 * How the last fetch ended, for whoever is told. Of one nobody wrote the end
 * of that is not known, and what stands there is about the one before it.
 */
const failureOf = (access: BankAccessRow, now: Date): FetchFailure | null =>
  isUnfinished(access, now) ? 'failed' : access.lastFailure

/**
 * Why no bank is asked at an address, whatever the rule says that was handed
 * in. An access that is locked is free again with another PIN alone, and
 * nobody can type one in yet (#1462): a business whose bank was away twice
 * would be stuck.
 *
 * And the library reads each document in this process, before any limit of
 * this application: a bank that means harm could keep the server busy with a
 * small one. The step that brings the PIN takes this out, and not before
 * that reading has a limit of its own.
 */
const elsewhereProblem = (address: string): string | null =>
  URL.canParse(address) && new URL(address).hostname === '127.0.0.1'
    ? null
    : 'OpenGewerk ruft bisher nur von der Übungsbank ab.'

const clock = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** "Abruf 2026-12-29 1432 (1).xml", by the clock of Germany. */
const nameOf = (at: Date, number: number): string =>
  `Abruf ${todayInGermany(at)} ${clock.format(at).replace(':', '')} (${String(number)}).xml`

const plainIban = (iban: string): string => iban.replaceAll(/\s/g, '').toUpperCase()

/**
 * Fetches the transactions of a business from its bank (#1461). A click
 * starts it and is answered at once; the page asks for how it stands. What
 * comes in goes the way of a statement read in by hand: counted, through the
 * virus scanner, read, stored byte for byte, each transaction once. Either
 * all of it is there afterwards or nothing.
 */
@Injectable()
export class BankFetches implements BeforeApplicationShutdown {
  private readonly logger = new Logger(BankFetches.name)
  private readonly running = new Set<Promise<unknown>>()
  /** Ends the database did not take, by business: written before anybody is asked again. */
  private readonly unwritten = new Map<TenantId, Unwritten>()
  private readonly limits: NonNullable<BankFetching['limits']>

  constructor(
    private readonly database: Database,
    private readonly files: IncomingFiles,
    @Inject(SECRETS) private readonly key: SecretKey | null,
    @Inject(BANK_FETCHING) private readonly fetching: BankFetching,
  ) {
    this.limits = fetching.limits ?? usualLimits
  }

  /** The clock; a test moves it by replacing this. */
  now: () => Date = () => new Date()

  /** Waits for every fetch that runs. */
  async settled(): Promise<void> {
    while (this.running.size > 0) {
      await Promise.allSettled([...this.running])
    }
  }

  /**
   * Lets what runs come to its end, but no longer than a bank has for it. An
   * end that is still to be written comes first: the time there is may be shorter.
   */
  async beforeApplicationShutdown(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const enough = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.limits.bankMs + this.limits.messageMs)
    })
    const finished = async (): Promise<void> => {
      await this.writeAllEnds()
      await this.settled()
      await this.writeAllEnds()
    }

    await Promise.race([finished(), enough])
    clearTimeout(timer)
  }

  /**
   * Writes the end of the last fetch of a business where the database did not
   * take it. Also before the page says how it stands: a login that is still
   * open there bars the click that would write it.
   */
  async writeEnd(tenantId: TenantId): Promise<void> {
    const end = this.unwritten.get(tenantId)
    const { key } = this

    if (end === undefined || key === null) {
      return
    }

    await this.database.forTenant(end.identity, (tx) => this.writtenEnd(tx, key, end))

    // Another one may have come since.
    if (this.unwritten.get(tenantId) === end) {
      this.unwritten.delete(tenantId)
    }
  }

  private async writeAllEnds(): Promise<void> {
    await Promise.allSettled([...this.unwritten.keys()].map((tenantId) => this.writeEnd(tenantId)))
  }

  /** Both or neither: a place given back without the lock would let the same PIN out again. */
  private async writtenEnd(tx: TenantTransaction, key: SecretKey, end: Unwritten): Promise<void> {
    if (end.refusedPin !== null) {
      await lockAccess(tx, key, end.run, end.refusedPin, end.endedAt)
    }

    await finishRun(tx, end.run, { failure: end.failure }, end.tries, end.endedAt)
  }

  /** How it stands, or null where the business has no access to a bank. */
  async view(tx: TenantTransaction): Promise<FetchingView | null> {
    const access = await readAccess(tx)

    return access === null
      ? null
      : {
          running: isRunning(access, this.now()),
          locked: isLocked(access, this.now()),
          last:
            access.lastSucceededAt === null
              ? null
              : { at: access.lastSucceededAt.toISOString(), added: access.lastAdded ?? 0 },
          failure: failureOf(access, this.now()),
          lastTry: isLastTry(access, this.now()),
          balanceDiffers: access.lastBalanceDiffers ?? false,
          missing:
            access.missingFrom === null || access.missingUntil === null
              ? null
              : { from: access.missingFrom, until: access.missingUntil },
        }
  }

  /** Takes down that somebody has read in the days that were missing. */
  async missingReadIn(identity: RequestIdentity, days: Days): Promise<void> {
    await this.database.forTenant(identity, (tx) => forgetMissing(tx, days))
  }

  /** Starts a fetch, or says why there is none. Nobody has been asked anything by then. */
  async start(identity: RequestIdentity): Promise<void> {
    const { key } = this

    if (key === null) {
      throw new ServiceUnavailableException(
        'Dieser Instanz fehlt der Schlüssel für hinterlegte Zugangsdaten.',
      )
    }

    await this.writeEnd(identity.tenantId)

    // From one moment on, both how long the place is kept and how long the bank may be asked: where
    // the database takes its time, that is missing at the bank, and the place outlives the asking.
    const now = this.now()
    const deadline = performance.now() + this.limits.bankMs

    const begun = await this.database.forTenant(identity, async (tx) => {
      const access = await readAccess(tx)

      if (access === null) {
        throw new NotFoundException('Für diesen Betrieb ist kein Bankzugang eingerichtet.')
      }

      const problem = elsewhereProblem(access.url) ?? this.fetching.addressProblem(access.url)

      if (problem !== null) {
        throw new UnprocessableEntityException(problem)
      }

      if (access.startDay > todayInGermany(now)) {
        throw new UnprocessableEntityException('Der Tag, ab dem abgerufen wird, kommt erst noch.')
      }

      const run = await claimRun(tx, now, new Date(now.getTime() + placeForBankMs))

      if (run === null) {
        // Read again: what stands in the way may have come since.
        const inTheWay = await readAccess(tx)

        throw new ConflictException(
          inTheWay !== null && isLocked(inTheWay, now)
            ? sentenceOf(bankFetchNote(true, failureOf(inTheWay, now)) ?? 'locked_unclear')
            : 'Es läuft schon ein Abruf.',
        )
      }

      const pin = await readSecret(tx, key, identity.tenantId, 'bank_pin')

      if (pin.state !== 'readable') {
        throw new UnprocessableEntityException(
          'Zu diesem Bankzugang ist keine PIN hinterlegt, die sich lesen lässt.',
        )
      }

      return { access, run, pin: pin.value }
    })

    this.track(this.fetch(identity, key, begun.access, begun.run, begun.pin, now, deadline))
  }

  private track(work: Promise<unknown>): void {
    const running = work.finally(() => {
      this.running.delete(running)
    })

    running.catch(() => undefined)
    this.running.add(running)
  }

  /** One fetch from its place to its end, which it writes whatever happens in between. */
  private async fetch(
    identity: RequestIdentity,
    key: SecretKey,
    access: BankAccessRow,
    claimed: Run,
    pin: string,
    startedAt: Date,
    deadline: number,
  ): Promise<void> {
    // The place as it was kept last, which is what the end of it is written to, and what the PIN
    // has been through by then.
    const place: Place = { run: claimed, tries: 'kept', deadline }

    try {
      await this.bringIn(identity, key, access, place, pin, startedAt)
    } catch (error) {
      if (error instanceof PlaceLost) {
        this.logger.warn('A fetch from a bank lost its place and wrote nothing.')

        return
      }

      const { failure, codes, lock } =
        error instanceof FetchFailed
          ? error
          : { failure: 'failed' as const, codes: [], lock: false }

      // The kind and the codes. The sentence of an error may be the bank's own.
      this.logger.warn(
        `A fetch from a bank ended with ${failure}` +
          (codes.length === 0 ? '.' : ` (${codes.join(', ')}).`),
      )

      const end: Unwritten = {
        identity,
        run: place.run,
        failure,
        tries: place.tries,
        refusedPin: lock ? pin : null,
        endedAt: this.now(),
      }

      try {
        await this.database.forTenant(identity, (tx) => this.writtenEnd(tx, key, end))
      } catch {
        // What stands in the row holds the PIN back at least as much as this end would, but for a
        // refusal that came with the question.
        this.unwritten.set(identity.tenantId, end)
        this.logger.error('The end of a fetch from a bank could not be written.')
      }
    }
  }

  private async bringIn(
    identity: RequestIdentity,
    key: SecretKey,
    access: BankAccessRow,
    place: Place,
    pin: string,
    startedAt: Date,
  ): Promise<void> {
    let missing: Days | null = null
    // Whether the bank had taken the login, so that what it refuses then is the question.
    let signedIn = false
    const today = todayInGermany(startedAt)
    const lastSuccess =
      access.lastSucceededAt === null ? null : todayInGermany(access.lastSucceededAt)
    const taken = () => {
      signedIn = true
    }
    const answer = await this.asked(identity, key, access, place, pin, taken, (maxDays) => {
      const period = fetchFrom({ startDay: access.startDay, lastSuccess, today, maxDays })

      if (period === null) {
        throw new Error('A fetch began before its first day.')
      }

      missing = period.missing

      return period.from
    })

    if (answer.kind === 'refused') {
      // Refused with the question, and not for the PIN as far as the bank says: whether that is good
      // is not clear.
      const unclear =
        signedIn &&
        (answer.lock || place.tries === 'one_more') &&
        !answer.codes.some((code) => alwaysLock.has(code))

      throw new FetchFailed(unclear ? 'failed' : 'refused', answer.codes, answer.lock)
    }

    if (answer.kind === 'unreadable') {
      throw new FetchFailed('unreadable', [], answer.lock)
    }

    if (answer.kind === 'unclear') {
      throw new FetchFailed('failed')
    }

    if (answer.kind !== 'documents') {
      throw new FetchFailed(answer.kind)
    }

    const keepPlace = async (): Promise<void> => {
      const kept = await this.database.forTenant(identity, (tx) =>
        keepRun(tx, place.run, new Date(this.now().getTime() + placeForDocumentMs)),
      )

      if (kept === null) {
        throw new PlaceLost()
      }

      place.run = kept
    }

    await keepPlace()

    const until = performance.now() + this.limits.scanMs
    const files = await this.checked(identity, access, answer.documents, async () => {
      if (performance.now() > until) {
        throw new FetchFailed('failed')
      }

      await keepPlace()
    })
    const fits = answer.documents.map(balancesFit)

    await this.database.forTenant(identity, async (tx) => {
      if (!(await holdPlace(tx, place.run))) {
        throw new PlaceLost()
      }

      let added = 0

      for (const [index, { file, blob, accepted }] of files.entries()) {
        await fileRowFor(tx, identity.tenantId, blob, file.mediaType)

        const read = await keepStatements(
          tx,
          identity.tenantId,
          { sha256: file.sha256, name: nameOf(startedAt, index + 1) },
          sinceDay(accepted, access.startDay),
        )

        added += read.added
      }

      const finished = await finishRun(
        tx,
        place.run,
        {
          failure: null,
          added,
          missing,
          systemId: answer.systemId,
          // One that does not fit is enough; none that could be told leaves it as it was.
          balanceDiffers: fits.includes(false) ? true : fits.includes(true) ? false : null,
        } satisfies RunResult,
        place.tries,
        this.now(),
      )

      // Thrown, so that what was just written goes with it.
      if (!finished) {
        throw new PlaceLost()
      }
    })
  }

  /**
   * Asks the bank, without a transaction open. Waited for to its very end,
   * also past the time the bank has: the place is given back with what became
   * of the login and not before.
   *
   * Where the last try was unclear, the bank is asked without the PIN first
   * whether it is there. One that is down for hours would otherwise get the
   * second and last try, and lock a business whose PIN is good.
   */
  private async asked(
    identity: RequestIdentity,
    key: SecretKey,
    access: BankAccessRow,
    place: Place,
    pin: string,
    taken: () => void,
    from: (maxDays: number | null) => IsoDate,
  ): Promise<Asked['answer']> {
    const { messageMs } = this.limits
    const { run, deadline } = place
    const { url, bankCode, login, iban } = access
    const { productId } = this.fetching

    if (run.tries > 0 && !(await bankIsThere({ url, bankCode, productId }, deadline, messageMs))) {
      return { kind: 'unreachable' }
    }

    // Until it is known what the PIN went through.
    let barred = false

    place.tries = 'one_more'

    const { answer, tries } = await askBank(
      { url, bankCode, login, pin, iban, productId },
      from,
      deadline,
      messageMs,
      {
        opening: async () => {
          // An error too bars it: what is not written down is not sent.
          barred = true
          barred = !(await this.database.forTenant(identity, (tx) => openLogin(tx, key, run, pin)))

          return !barred
        },
        accepted: async () => {
          taken()

          try {
            await this.database.forTenant(identity, (tx) => closeLogin(tx, run))
          } catch {
            // It stays open then until the bank has answered, which is the safe side.
            this.logger.warn('That a bank took a login could not be written.')
          }
        },
      },
    )

    place.tries = tries

    // Nothing about the bank then: it was not asked.
    if (barred) {
      throw new FetchFailed('failed')
    }

    return answer
  }

  /** Everything the documents have to be before one of them is kept. */
  private async checked(
    identity: RequestIdentity,
    access: BankAccessRow,
    documents: readonly Uint8Array[],
    afterEach: () => Promise<void>,
  ) {
    const bytes = documents.reduce((sum, document) => sum + document.byteLength, 0)

    try {
      if (bytes > largestFileBytes) {
        throw new PayloadTooLargeException()
      }

      return await this.files.takeFetched(
        identity,
        documents,
        'application/xml',
        async (document) => {
          const statements = readStatements(document.bytes)

          if (statements.some(({ iban }) => iban !== plainIban(access.iban))) {
            throw new FetchFailed('unreadable')
          }

          await afterEach()

          return statements
        },
      )
    } catch (error) {
      if (error instanceof UnreadableStatement) {
        throw new FetchFailed('unreadable')
      }

      // Too large, a virus, or a scanner that did not answer: the task of a virus is written.
      throw error instanceof HttpException ? new FetchFailed('failed') : error
    }
  }
}

/**
 * What of the statements begins with the start day. Taken out only after
 * they were read, because two that look alike are counted within a day. What
 * the bank sent stays whole in the store.
 */
const sinceDay = (statements: readonly ReadStatement[], startDay: IsoDate): ReadStatement[] =>
  statements.map((statement) => ({
    ...statement,
    transactions: statement.transactions.filter(({ bookedOn }) => bookedOn >= startDay),
  }))
