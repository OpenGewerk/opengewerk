import {
  type CallHandler,
  ConflictException,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common'
import {
  changeGivenUp,
  changeHeader,
  givenUpHeader,
  mostGivenUp,
} from '@opengewerk/platform-domain'
import type { Request, Response } from 'express'
import { finalize, type Observable } from 'rxjs'

import { isUuid } from '../database/identifier.js'
import { identityProperty, type RequestWithIdentity, userProperty } from './identity.js'

/** How long the next request waits for a change the page has given up, counted once per change. */
const waitedForMs = 10_000
/** How long a change that was given up is refused should it still arrive. */
const refusedForMs = 60 * 60 * 1000
/** How many given up changes are kept per account; the oldest goes first. */
const keptPerAccount = 200

interface RunningChange {
  readonly id: string
  readonly address: string
  readonly ended: Promise<void>
  /** When a page first said that it had given this change up. */
  givenUpAt?: number
  /** How many requests carry it: a browser or a proxy may send one a second time. */
  requests: number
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

      if (found === undefined) {
        return []
      }

      found.givenUpAt ??= this.now()
      return [found]
    })

    if (running.length === 0) {
      return changes
    }

    const first = Math.min(...running.map((change) => change.givenUpAt ?? this.now()))
    const overtaking = await stillRunning(running, first + this.patienceMs - this.now())

    if (overtaking.some((change) => change.address === changing)) {
      throw new ServiceUnavailableException(
        'Die Änderung von eben wird noch gespeichert. Bitte gleich noch einmal versuchen.',
      )
    }

    return changes.filter((id) => overtaking.every((change) => change.id !== id))
  }

  /** Lets a change run and returns what says that it has ended, or refuses one that was given up. */
  begin(account: string, change: string, address: string): () => void {
    if ((this.refused.get(account)?.get(change) ?? 0) > this.now()) {
      throw new ConflictException({
        statusCode: 409,
        code: changeGivenUp,
        message: 'Diese Änderung kam zu spät an und gilt nicht mehr.',
      })
    }

    const key = keyOf(account, change)
    const running = this.running.get(key) ?? started(change, address)

    running.requests += 1
    this.running.set(key, running)

    return () => {
      running.requests -= 1

      if (running.requests === 0) {
        this.running.delete(key)
        running.end()
      }
    }
  }

  /** Takes this change no more should it arrive, for as long as that is kept. */
  refuse(account: string, change: string): void {
    const now = this.now()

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

    const kept = this.refused.get(account) ?? new Map<string, number>()

    kept.delete(change)
    kept.set(change, now + refusedForMs)
    this.refused.set(account, kept)
  }
}

function started(id: string, address: string): RunningChange {
  let end: () => void = () => undefined
  const ended = new Promise<void>((resolve) => {
    end = resolve
  })

  return { id, address, ended, requests: 0, end }
}

function keyOf(account: string, change: string): string {
  return `${account} ${change}`
}

/** Waits until all of these have ended, no longer than this, and returns those that have not. */
async function stillRunning(
  changes: readonly RunningChange[],
  waitMs: number,
): Promise<readonly RunningChange[]> {
  const left = new Set(changes)
  const ended = Promise.all(
    changes.map(async (change) => {
      await change.ended
      left.delete(change)
    }),
  )
  let timer: NodeJS.Timeout | undefined
  const tired = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(waitMs, 0))
  })

  await Promise.race([ended, tired])
  clearTimeout(timer)

  return [...left]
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

    const ended = this.changes.begin(account, change, address)

    return next.handle().pipe(finalize(ended))
  }
}
