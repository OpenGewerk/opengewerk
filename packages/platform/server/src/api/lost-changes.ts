import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common'
import { changeHeader, givenUpHeader, mostGivenUp } from '@opengewerk/platform-domain'
import type { Request, Response } from 'express'
import { finalize, type Observable } from 'rxjs'

import { isUuid } from '../database/identifier.js'
import { giveUpBody, lateChange } from './body-reads.js'
import { identityProperty, type RequestWithIdentity, userProperty } from './identity.js'

/** How long the next request waits for a change the page has given up, counted once per change. */
const waitedForMs = 10_000
/** How long a change that was given up is refused should it still arrive. */
const refusedForMs = 60 * 60 * 1000
/** How many given up changes are kept per account; the oldest goes first. */
const keptPerAccount = 200

/** Gives a request up that has not begun to change anything; false for one that may have. */
type GiveUp = () => boolean

interface RunningChange {
  readonly id: string
  readonly address: string
  readonly ended: Promise<void>
  /** When a page first said that it had given this change up. */
  givenUpAt?: number
  /**
   * The requests that carry it: a browser or a proxy may send one a second
   * time. Each gives itself up where it can, and says whether it could.
   */
  readonly requests: Set<GiveUp>
  readonly end: () => void
}

/**
 * The changes pages have given up, because no answer came (opengewerk#1532).
 *
 * In the memory of the process like the budget of writing: an instance is one
 * process. A restart ends every request that is running and forgets the ones
 * still on their way; such a one would have to reach the server after it is
 * up again.
 */
@Injectable()
export class LostChanges {
  private readonly running = new Map<string, RunningChange>()
  /** Per account, the changes that are not taken any more, and until when that is kept. */
  private readonly refused = new Map<string, Map<string, number>>()

  constructor(
    private readonly patienceMs: number = waitedForMs,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Takes note that a page has given these changes up, and waits for those
   * that are running. A change to the address of one that still runs after
   * that is refused: it could be overtaken. Everything else goes on, so that
   * an import whose answer got lost does not hold up a whole page.
   *
   * Returns the ones that can do nothing any more. The page goes on naming the
   * others, so that a later change to their address waits as well.
   */
  async giveUp(
    account: string,
    changes: readonly string[],
    changing?: string,
  ): Promise<readonly string[]> {
    const running = changes.flatMap((change) => {
      // Also one that is running: it may be sent a second time after it has ended.
      this.refuse(account, change)

      const found = this.running.get(keyOf(account, change))

      // One whose body is still coming in writes nothing any more: nothing to wait for.
      if (found === undefined || [...found.requests].map((stop) => stop()).every(Boolean)) {
        return []
      }

      found.givenUpAt ??= this.now()
      return [{ change: found, until: found.givenUpAt + this.patienceMs }]
    })

    // Each for its own time, so that one that has run for long takes none from a newer one.
    const waited = await Promise.all(
      running.map(async ({ change, until }) => ({
        change,
        ended: await endsWithin(change, until - this.now()),
      })),
    )
    const overtaking = waited.filter(({ ended }) => !ended).map(({ change }) => change)

    if (overtaking.some((change) => change.address === changing)) {
      throw new ServiceUnavailableException(
        'Die Änderung von eben wird noch gespeichert. Bitte gleich noch einmal versuchen.',
      )
    }

    return changes.filter((id) => overtaking.every((change) => change.id !== id))
  }

  /** Lets a change run and returns what says that it has ended, or refuses one that was given up. */
  begin(
    account: string,
    change: string,
    address: string,
    giveUp: GiveUp = () => false,
  ): () => void {
    if ((this.refused.get(account)?.get(change) ?? 0) > this.now()) {
      throw lateChange()
    }

    const key = keyOf(account, change)
    const running = this.running.get(key) ?? started(change, address)

    // A function of its own for each request, so that the same one counts twice.
    const request = () => giveUp()

    running.requests.add(request)
    this.running.set(key, running)

    return () => {
      running.requests.delete(request)

      if (running.requests.size === 0) {
        this.running.delete(key)
        running.end()
      }
    }
  }

  /** Takes this change no more should it arrive, for as long as that is kept. */
  refuse(account: string, change: string): void {
    const now = this.now()
    const own = this.refused.get(account) ?? new Map<string, number>()

    own.delete(change)
    own.set(change, now + refusedForMs)
    this.refused.set(account, own)

    for (const [other, kept] of this.refused) {
      for (const [id, until] of kept) {
        // In the order they came in, so the first one still good ends it.
        if (until > now && kept.size <= keptPerAccount) {
          break
        }

        kept.delete(id)
      }

      if (kept.size === 0) {
        this.refused.delete(other)
      }
    }
  }
}

function started(id: string, address: string): RunningChange {
  let end: () => void = () => undefined
  const ended = new Promise<void>((resolve) => {
    end = resolve
  })

  return { id, address, ended, requests: new Set(), end }
}

function keyOf(account: string, change: string): string {
  return `${account} ${change}`
}

/** Waits until this one has ended, no longer than that, and says whether it has. */
async function endsWithin(change: RunningChange, waitMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  const tired = new Promise<false>((resolve) => {
    timer = setTimeout(
      () => {
        resolve(false)
      },
      Math.max(waitMs, 0),
    )
  })
  const ended = await Promise.race([change.ended.then(() => true), tired])

  clearTimeout(timer)
  return ended
}

const changing = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * Keeps a change whose answer got lost from overtaking a newer one. Registered
 * by the application as the first interceptor of every route, with
 * `LostChanges` beside it: behind the guards, which know the account, and
 * around everything a route does, however many transactions that takes.
 *
 * A request that names nothing goes through as it always did, the one of a
 * page from before this version among them.
 */
@Injectable()
export class LostChangeInterceptor implements NestInterceptor {
  constructor(private readonly changes: LostChanges) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const http = context.switchToHttp()
    const request = http.getRequest<Request & RequestWithIdentity>()
    const account = request[identityProperty]?.userId ?? request[userProperty]?.userId

    if (!account) {
      return next.handle()
    }

    const address = changing.has(request.method) ? request.path : undefined
    const givenUp = (request.header(givenUpHeader) ?? '')
      .split(',', mostGivenUp)
      .map((id) => id.trim())
      .filter((id) => isUuid(id))

    const change = request.header(changeHeader)

    if (givenUp.length > 0) {
      const say = (settled: readonly string[]) =>
        http.getResponse<Response>().setHeader(givenUpHeader, settled.join(','))

      try {
        say(await this.changes.giveUp(account, givenUp, address))
      } catch (error) {
        // Refused before it began, so there is nothing open about this one. The page would
        // otherwise count it among those without an answer, and attempt after attempt would
        // push out the one that still runs. Sent a second time it must not begin either.
        if (isUuid(change)) {
          this.changes.refuse(account, change)
          say([change])
        } else {
          say([])
        }

        throw error
      }
    }

    if (address === undefined || !isUuid(change)) {
      return next.handle()
    }

    const ended = this.changes.begin(account, change, address, () => giveUpBody(request))

    return next.handle().pipe(finalize(ended))
  }
}
