import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common'
import type { Request } from 'express'

import { bodyBytesOf } from './body-bytes.js'
import { identityProperty, type RequestWithIdentity } from './identity.js'

/**
 * How much of the bodies of large requests the process holds at once while it
 * reads them, for one tenant and for the instance, and how long one may take:
 * 30 seconds without a byte and four minutes in all, which is still a file of
 * 25 MB at under 1 Mbit/s. A body is read whole into memory before anything
 * checks it, and the budgets of the hour count it only once it is in; without
 * this, many slow bodies at once held as many megabytes as their senders
 * liked for as long as Node let them.
 */
export const bodyReadLimits: Readonly<{
  tenantBytes: number
  instanceBytes: number
  quietMs: number
  wholeMs: number
}> = {
  tenantBytes: 64_000_000,
  instanceBytes: 256_000_000,
  quietMs: 30_000,
  wholeMs: 240_000,
}

/** The sentence for a body refused because too much is being read already. */
export const bodiesBusy =
  'Gerade werden sehr viele Daten auf einmal angenommen. Bitte gleich noch einmal versuchen.'

/** The sentence for a body cut off because it came too slowly. */
export const bodyTooSlow = 'Die Daten kamen zu langsam an und wurden nicht angenommen.'

/** The sentence for a body whose sender broke off. */
export const bodyBrokenOff = 'Die Daten kamen nicht vollständig an und wurden nicht angenommen.'

/**
 * The reads of large bodies the process is doing now: the bytes each tenant
 * and all of them may still hold, and the time each read is given. One for
 * the process, shared by every route that reads a large body (files, the
 * outbox, tables), so that their bytes count together.
 */
class BodyReads {
  /** `bodyReadLimits`, shorter or smaller in a test. */
  limits = { ...bodyReadLimits }

  private held = 0
  private readonly heldBy = new Map<string, number>()

  /**
   * The body of a request up to `most` bytes, as `bodyBytesOf` reads it, or
   * null when it is longer. It counts against what its tenant and the
   * instance may hold at once from the length it announces, or `most` where
   * it announces none, and is refused with 429 before a byte is read when
   * that would be more. It is cut off when it stalls or takes too long, and
   * whatever happens its bytes count no longer once the read is over.
   *
   * @throws HttpException 429 when too much is being read already
   * @throws HttpException 408 when the body came too slowly
   * @throws BadRequestException when its sender broke off
   */
  async read(request: Request, most: number): Promise<Buffer | null> {
    // An application that still reads the body in front of the route holds
    // it already; there is nothing left to wait for.
    if (Buffer.isBuffer(request.body)) {
      return bodyBytesOf(request, most)
    }

    const tenant = (request as RequestWithIdentity)[identityProperty]?.tenantId ?? ''
    const said = Number(request.header('content-length') ?? '')
    const announced = request.header('transfer-encoding') === undefined && Number.isFinite(said)
    const charge = announced ? Math.min(Math.max(said, 0), most) : most
    const ofTenant = this.heldBy.get(tenant) ?? 0

    if (
      this.held + charge > this.limits.instanceBytes ||
      ofTenant + charge > this.limits.tenantBytes
    ) {
      throw new HttpException(
        { statusCode: HttpStatus.TOO_MANY_REQUESTS, message: bodiesBusy },
        HttpStatus.TOO_MANY_REQUESTS,
      )
    }

    this.held += charge
    this.heldBy.set(tenant, ofTenant + charge)

    try {
      return await this.timed(request, most)
    } finally {
      this.held -= charge

      const left = (this.heldBy.get(tenant) ?? 0) - charge

      if (left > 0) {
        this.heldBy.set(tenant, left)
      } else {
        this.heldBy.delete(tenant)
      }
    }
  }

  /** The body, read within the time it is given; one that stalls or takes too long is cut off. */
  private async timed(request: Request, most: number): Promise<Buffer | null> {
    const late = new Error('The body came in too slowly')
    const cut = () => request.destroy(late)
    const deadline = setTimeout(cut, this.limits.wholeMs)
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

    request.setTimeout(this.limits.quietMs, cut)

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
      request.setTimeout(0)
      request.off('close', closed)
      brokenOff.catch(() => undefined)
    }
  }
}

/** The reads of large bodies of this process (`BodyReads`). */
export const bodyReads = new BodyReads()
