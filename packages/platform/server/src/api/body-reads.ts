import { BadRequestException, ConflictException, HttpException, HttpStatus } from '@nestjs/common'
import { changeGivenUp } from '@opengewerk/platform-domain'
import type { Request } from 'express'

import { bodyBytesOf } from './body-bytes.js'
import { identityProperty, type RequestWithIdentity } from './identity.js'

/**
 * How much of the bodies of large requests the process holds at once while it
 * reads them, for one account, one tenant and the instance, and how long one
 * may take: 30 seconds without a byte and four minutes in all, which is still
 * a file of 25 MB at under 1 Mbit/s. A body is read whole into memory before
 * anything checks it, and the budgets of the hour count it only once it is
 * in; without this, many slow bodies at once held as many megabytes as their
 * senders liked for as long as Node let them.
 *
 * An account holds less than its tenant, and the tenant has room for a full
 * account and a largest file besides, so that one account cannot keep its
 * colleagues out. Past its first 30 seconds a body has to keep the pace at
 * which what it announced comes within the four minutes, or it is cut off:
 * holding a place costs the bytes of a real file and not a byte every half
 * minute. An account whose body was cut off or broken off waits two minutes
 * before it reads again (as with the files of an import of the application).
 *
 * The holders that routes nobody signs in to name (`BodyHolder`) have limits
 * of their own, in the same steps: a body of at most `namedAccountBytes`, as
 * much for one holder, room for a second beside it in its tenant, and all of
 * them together no more than `namedBytes`, as much as one account signed in:
 * what everybody who was not signed in held together before a route could
 * name a holder. So one holder that holds all it may keeps no other out.
 */
export const bodyReadLimits: Readonly<{
  accountBytes: number
  tenantBytes: number
  instanceBytes: number
  namedAccountBytes: number
  namedTenantBytes: number
  namedBytes: number
  quietMs: number
  wholeMs: number
  waitAfterCutMs: number
}> = {
  accountBytes: 40_000_000,
  tenantBytes: 65_000_000,
  instanceBytes: 256_000_000,
  namedAccountBytes: 10_000_000,
  namedTenantBytes: 20_000_000,
  namedBytes: 40_000_000,
  quietMs: 30_000,
  wholeMs: 240_000,
  waitAfterCutMs: 120_000,
}

/** The sentence for a body refused because too much is being read already. */
export const bodiesBusy =
  'Gerade werden sehr viele Daten auf einmal angenommen. Bitte gleich noch einmal versuchen.'

/** The sentence for an account that waits after a body of its was cut off. */
export const bodiesWait =
  'Die letzten Daten kamen nicht vollständig an. Bitte in ein paar Minuten noch einmal versuchen.'

/** The sentence for a body cut off because it came too slowly. */
export const bodyTooSlow = 'Die Daten kamen zu langsam an und wurden nicht angenommen.'

/** The sentence for a body whose sender broke off. */
export const bodyBrokenOff = 'Die Daten kamen nicht vollständig an und wurden nicht angenommen.'

/** The refusal of a change that arrives after its page has given it up (`LostChanges`). */
export function lateChange(): ConflictException {
  return new ConflictException({
    statusCode: HttpStatus.CONFLICT,
    code: changeGivenUp,
    message: 'Diese Änderung kam zu spät an und gilt nicht mehr.',
  })
}

/** The requests whose body is still coming in, and whether their page has given them up since. */
const comingIn = new WeakMap<object, { givenUp: boolean }>()

/**
 * Gives up a request whose body is still coming in, as on a line that went
 * dead halfway: its route has not begun, and should the rest arrive after
 * all it is refused (`lateChange`). Returns whether it was one of those.
 */
export function giveUpBody(request: object): boolean {
  const body = comingIn.get(request)

  if (body === undefined) {
    return false
  }

  body.givenUp = true
  return true
}

function refused(message: string): HttpException {
  return new HttpException(
    { statusCode: HttpStatus.TOO_MANY_REQUESTS, message },
    HttpStatus.TOO_MANY_REQUESTS,
  )
}

/**
 * Whom a read counts against where a route nobody signs in to names it: an
 * account and its tenant, so that its senders are not one account with
 * everybody else who is not signed in, and a sender whose body was cut off does
 * not make all of them wait. The route takes both from a set it checked before
 * (a tenant that exists, the address a request came from), never as a request
 * writes them. The account is one sender across tenants, as an account signed
 * in is one person in each of its tenants: what it holds and its wait after a
 * cut count wherever it sends. Their keys are kept apart from those of
 * accounts signed in, so that no holder a route names is ever an account or a
 * tenant; they read at most `namedAccountBytes` at a time, and all of them
 * together hold no more than `namedBytes`.
 */
export interface BodyHolder {
  readonly tenant: string
  readonly account: string
}

/** Bytes held, by key. */
class Held {
  private readonly by = new Map<string, number>()

  of(key: string): number {
    return this.by.get(key) ?? 0
  }

  add(key: string, bytes: number): void {
    const now = this.of(key) + bytes

    if (now > 0) {
      this.by.set(key, now)
    } else {
      this.by.delete(key)
    }
  }
}

/**
 * The reads of large bodies the process is doing now: the bytes each account,
 * each tenant and all of them may still hold, the accounts that wait after a
 * cut, and the time each read is given. One for the process, shared by every
 * route that reads a large body (files, the outbox, tables, a logo), so that
 * their bytes count together.
 */
class BodyReads {
  /** `bodyReadLimits`, shorter or smaller in a test. */
  limits = { ...bodyReadLimits }

  private held = 0
  /** What the holders routes name hold, all of them together. */
  private named = 0
  private readonly byTenant = new Held()
  private readonly byAccount = new Held()
  private readonly cutAt = new Map<string, number>()

  /**
   * The body of a request up to `most` bytes, as `bodyBytesOf` reads it, or
   * null when it is longer. It counts against what its account, its tenant and
   * the instance may hold at once (the account signed in, unless the route
   * names a `holder`) from the length it announces, or `most`
   * where it announces none, and is refused with 429 before a byte is read
   * when that would be more, or while its account waits after a cut. It is
   * cut off when it stalls or takes too long, and whatever happens its bytes
   * count no longer once the read is over.
   *
   * @throws Error when a route names a holder and lets it send more than `namedAccountBytes`
   * @throws HttpException 429 when too much is being read already, or the account waits
   * @throws HttpException 408 when the body came too slowly
   * @throws BadRequestException when its sender broke off
   * @throws ConflictException when its page gave the change up before it was in
   */
  read(request: Request, most: number, holder?: BodyHolder): Promise<Buffer | null> {
    return this.holding(request, most, (body) => Promise.resolve(body), holder)
  }

  /**
   * As `read`, and the body keeps its place until `use` is done with it: a
   * route that holds the bytes a while after reading them, as while the
   * scanner checks a file (#340), holds no more at once than one that only
   * reads. A cut or break while reading makes its account wait; what `use`
   * throws does not.
   */
  async holding<T>(
    request: Request,
    most: number,
    use: (body: Buffer | null) => Promise<T>,
    holder?: BodyHolder,
  ): Promise<T> {
    // A route that lets a holder send more than one may hold is wrong, not busy.
    if (holder !== undefined && most > this.limits.namedAccountBytes) {
      throw new Error(
        `A route reads at most ${String(this.limits.namedAccountBytes)} bytes for a holder it names`,
      )
    }

    const identity = (request as RequestWithIdentity)[identityProperty]
    // A holder a route names and an account signed in live under keys with
    // prefixes of their own, so that they never meet, whatever an id is like.
    const tenant =
      holder === undefined ? `signed:${identity?.tenantId ?? ''}` : `named:${holder.tenant}`
    const account =
      holder === undefined ? `signed:${identity?.userId ?? ''}` : `named:${holder.account}`
    const said = Number(request.header('content-length') ?? '')
    const announced = request.header('transfer-encoding') === undefined && Number.isFinite(said)
    // An application that still reads the body in front of the route holds
    // it already: nothing is left to wait for, and it counts as long as it is.
    const buffered = Buffer.isBuffer(request.body) ? (request.body as Buffer) : null

    // One longer than allowed is refused as too long, not as busy.
    if (buffered !== null && buffered.byteLength > most) {
      return use(null)
    }
    const charge =
      buffered !== null
        ? Math.min(buffered.byteLength, most)
        : announced
          ? Math.min(Math.max(said, 0), most)
          : most
    const named = holder === undefined ? 0 : charge
    const accountLimit =
      holder === undefined ? this.limits.accountBytes : this.limits.namedAccountBytes
    const tenantLimit =
      holder === undefined ? this.limits.tenantBytes : this.limits.namedTenantBytes
    // A clock that never goes back, so that the list stays in the order of the
    // cuts when the time of the system is set back.
    const now = performance.now()

    // What waited long enough goes, so that the list holds only who waits. It
    // is in the order of the cuts, and the first that still waits ends the
    // look: a read does not walk all who wait.
    for (const [key, at] of this.cutAt) {
      if (at + this.limits.waitAfterCutMs > now) {
        break
      }

      this.cutAt.delete(key)
    }

    if (this.cutAt.has(account)) {
      throw refused(bodiesWait)
    }

    if (
      this.held + charge > this.limits.instanceBytes ||
      this.named + named > this.limits.namedBytes ||
      this.byTenant.of(tenant) + charge > tenantLimit ||
      this.byAccount.of(account) + charge > accountLimit
    ) {
      throw refused(bodiesBusy)
    }

    this.held += charge
    this.named += named
    this.byTenant.add(tenant, charge)
    this.byAccount.add(account, charge)

    try {
      const reading = { givenUp: false }
      let body: Buffer | null

      comingIn.set(request, reading)

      try {
        body =
          buffered !== null
            ? await bodyBytesOf(request, most)
            : await this.timed(request, most, charge)
      } catch (error) {
        // Cut off or broken off: the account waits before it holds a place
        // again. Set anew at the end, so that the list stays in the order of
        // the cuts when two reads of one account are cut off.
        this.cutAt.delete(account)
        this.cutAt.set(account, performance.now())

        throw error
      } finally {
        comingIn.delete(request)
      }

      if (reading.givenUp) {
        throw lateChange()
      }

      return await use(body)
    } finally {
      this.held -= charge
      this.named -= named
      this.byTenant.add(tenant, -charge)
      this.byAccount.add(account, -charge)
    }
  }

  /**
   * The body, read within the time it is given; one that stalls, falls behind
   * the pace of its `charge` or takes too long is cut off.
   */
  private async timed(request: Request, most: number, charge: number): Promise<Buffer | null> {
    const { quietMs, wholeMs } = this.limits
    const late = new Error('The body came in too slowly')
    const cut = () => request.destroy(late)
    const deadline = setTimeout(cut, wholeMs)
    // Past the first `quietMs`, so much of what it announced that the rest
    // comes within `wholeMs` at the same pace. A file sent evenly within the
    // time stays ahead of this line all the way; a sender that holds a place
    // with a byte now and then falls behind it at once. Measured on the clock
    // that never jumps, as the waits are: a system clock set forward would
    // cut off a body that keeps the pace (opengewerk#1162).
    const started = performance.now()
    let received = 0
    // Silence is measured on the bytes of the body, not on the socket: the
    // framing of a chunked body (an extension that never ends) keeps a socket
    // busy without a byte of the body.
    let quiet = setTimeout(cut, quietMs)
    const count = (chunk: Buffer) => {
      received += chunk.byteLength
      clearTimeout(quiet)
      quiet = setTimeout(cut, quietMs)
    }
    const span = wholeMs - quietMs
    const pace = setInterval(
      () => {
        const past = performance.now() - started - quietMs

        if (past > 0 && span > 0 && received < (charge * past) / span) {
          cut()
        }
      },
      Math.max(50, Math.min(1000, quietMs / 3)),
    )

    request.on('data', count)
    // A sender that breaks off ends the request with `close` and not always
    // with an error.
    let closed: () => void = () => undefined
    const brokenOff = new Promise<never>((_, reject) => {
      closed = () => {
        if (!request.complete) {
          reject(new Error('The sender broke off'))
        }
      }
      request.once('close', closed)

      // Closed already, before the route came to read: `close` came before
      // anybody listened, and a request that is destroyed gives no byte more.
      if (request.destroyed) {
        reject(new Error('The sender broke off'))
      }
    })

    try {
      return await Promise.race([bodyBytesOf(request, most), brokenOff])
    } catch (error) {
      if (error === late) {
        throw new HttpException(
          { statusCode: HttpStatus.REQUEST_TIMEOUT, message: bodyTooSlow },
          HttpStatus.REQUEST_TIMEOUT,
        )
      }

      throw new BadRequestException(bodyBrokenOff)
    } finally {
      clearTimeout(deadline)
      clearTimeout(quiet)
      clearInterval(pace)
      request.off('data', count)
      request.off('close', closed)
      brokenOff.catch(() => undefined)
    }
  }
}

/** The reads of large bodies of this process (`BodyReads`). */
export const bodyReads = new BodyReads()
