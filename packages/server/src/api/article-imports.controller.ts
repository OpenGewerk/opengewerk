import { createHash } from 'node:crypto'

import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  Patch,
  PayloadTooLargeException,
  Post,
  Put,
  Req,
  UnprocessableEntityException,
} from '@nestjs/common'
import {
  type ArticleImportId,
  fileHashProblem,
  importFileBytes,
  isAllowed,
  type SupplierId,
} from '@opengewerk/domain'
import {
  AcceptsBody,
  bodyBytesOf,
  Database,
  FILE_SCANNER,
  FILE_STORE,
  type FileScanner,
  INFECTED_FILES,
  type InfectedFileHandler,
  scanBeforeStoring,
  type FileStorage,
  fileRowFor,
  fileUploadType,
  storedMediaType,
  UploadLimits,
} from '@opengewerk/platform-server'
import type { Request } from 'express'

import { ArticleImports, type Importer } from '../datanorm/imports.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/**
 * Imports from DATANORM (#297), at the supplier whose files they are. Under
 * `purchase.write` and with `article.write` besides: an import writes the
 * catalogue and the supplier's prices in one, and whoever may do only one of
 * the two may not start it. Today both belong to the owner and the office.
 *
 * Reading and taking over run in the background; the routes answer at once
 * with the import, and the screen asks again until its state moves on.
 */
/** A file of a delivery that did not come in whole: too slow, or broken off by its sender. */
class FileNotReceived extends HttpException {}

/**
 * How long a file of an import may take to come in: 30 seconds without a
 * byte, and just under five minutes in all. That is a zipped catalogue of
 * about 100 MB at 2.7 Mbit/s, or a file of 200 MB at about 5.5 Mbit/s. Node
 * ends every request whose body is not in five minutes after its first byte
 * (`requestTimeout`), for every route of the server alike. The route ends at
 * a fixed time just before, by the few seconds headers, guards and the check
 * of the supplier take as a rule, and counts the file as cut off. The sender
 * sees a broken connection either way; that it hears why is #1156.
 * Until #1153 the route promised ten minutes, which never held. Five minutes
 * of waiting for an account and its business whose file was cut off, so that
 * sending slowly does not hold a place again and again.
 *
 * The instance reads files of at most twice the largest file at once, counted
 * by the length each announces, as `bodyReads` counts every other body: a
 * file without a length counts as the largest. Until #1156 it counted two
 * files, small or large, and a sender that announced a byte held one of the
 * two as long as a catalogue. Past its first 30 seconds a file is in whole or
 * comes at 10 kB/s at least, which every line does, so that a few announced
 * bytes do not hold the one place of a business for five minutes either.
 */
export const importReadLimits: Readonly<{
  quietMs: number
  wholeMs: number
  instanceBytes: number
  waitAfterCutMs: number
  leastBytesPerSecond: number
}> = {
  quietMs: 30_000,
  wholeMs: 295_000,
  instanceBytes: 2 * importFileBytes,
  waitAfterCutMs: 300_000,
  leastBytesPerSecond: 10_000,
}

/**
 * The length a file announces, or the largest a file may be where it
 * announces none: what it may grow to while it is read. A request with
 * neither `content-length` nor `transfer-encoding` has no body in HTTP/1.1
 * (RFC 9112, 6.3), and Node reads it as empty; its zero holds nothing.
 */
function lengthOf(request: Request): number {
  const said = Number(request.header('content-length') ?? '')
  const announced = request.header('transfer-encoding') === undefined && Number.isFinite(said)

  return announced ? Math.min(Math.max(said, 0), importFileBytes) : importFileBytes
}

@Controller('suppliers/:supplierId/imports')
export class ArticleImportsController {
  /**
   * The tenants whose file of a delivery is being read right now. A body of
   * up to 200 MB is held in memory while it is read and hashed, and the
   * budgets of the hour count it only afterwards, so they bound what is
   * stored and not what is held (security reviews of #777). So one file at a
   * time for each tenant, and `instanceBytes` in all on the instance, which
   * bounds the memory without one tenant locking out the others.
   */
  private readonly readingFor = new Set<string>()

  /** The bytes the files being read right now announced, all tenants together. */
  private held = 0

  /**
   * The accounts and the tenants whose last file was cut off for coming in
   * too slowly, and when. Both wait: a tenant with several accounts does not
   * take the place again with the next one.
   */
  private readonly cutAt = new Map<string, number>()

  /** `importReadLimits`, shorter in a test. */
  readLimits = { ...importReadLimits }

  /** Why a file of this person of `length` bytes is not read now, or null when it is. */
  private busyFor(identity: RequestIdentity, length: number): string | null {
    // The clock that never jumps, for the waits as for the pace
    // (opengewerk#1162): a system clock set forward would end a wait early.
    const now = performance.now()

    // What waited long enough goes, so that the list holds only who waits.
    for (const [key, at] of this.cutAt) {
      if (at + this.readLimits.waitAfterCutMs <= now) {
        this.cutAt.delete(key)
      }
    }

    const waiting =
      this.cutAt.has(`account:${identity.userId}`) || this.cutAt.has(`tenant:${identity.tenantId}`)

    if (waiting) {
      return 'Die letzte Datei kam nicht vollständig an. Bitte in ein paar Minuten noch einmal versuchen.'
    }

    if (this.readingFor.has(identity.tenantId)) {
      return 'Gerade wird schon eine Datei eines Imports dieses Betriebs gespeichert. Bitte gleich noch einmal versuchen.'
    }

    if (this.held + length > this.readLimits.instanceBytes) {
      return 'Gerade werden schon Dateien von Importen gespeichert. Bitte gleich noch einmal versuchen.'
    }

    return null
  }

  constructor(
    private readonly imports: ArticleImports,
    private readonly database: Database,
    @Inject(FILE_STORE) private readonly store: FileStorage,
    private readonly limits: UploadLimits,
    @Inject(FILE_SCANNER) private readonly scanner: FileScanner,
    @Inject(INFECTED_FILES) private readonly infected: { readonly handle?: InfectedFileHandler },
  ) {}

  private importerOf(identity: RequestIdentity): Importer {
    if (!isAllowed(identity, 'article.write')) {
      throw new ForbiddenException()
    }

    return { tenantId: identity.tenantId, userId: identity.userId }
  }

  /**
   * Stores one file of a delivery, before the import names it: as the route
   * of the foundation stores every file, the body the file itself with its
   * hash in the address, within what the account, the tenant and the
   * instance may store in this hour and the room the volume keeps, only up
   * to `importFileBytes` instead of 25 MB.
   */
  @Put('files/:sha256')
  @RequiresPermission('purchase.write')
  @AcceptsBody(
    [fileUploadType],
    'Eine Datei eines Imports wird als application/octet-stream geschickt.',
  )
  async upload(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('supplierId') supplierId: string,
    @Param('sha256') sha256: string,
    @Req() request: Request,
  ) {
    const importer = this.importerOf(identity)

    const malformed = fileHashProblem(sha256)

    if (malformed) {
      throw new BadRequestException(malformed)
    }

    // Both refused before a byte of the body is read.
    await this.imports.refuseUnlessSupplier(importer, supplierId as SupplierId)

    const length = lengthOf(request)
    const busy = this.busyFor(identity, length)

    if (busy) {
      throw new HttpException(
        { statusCode: HttpStatus.TOO_MANY_REQUESTS, message: busy },
        HttpStatus.TOO_MANY_REQUESTS,
      )
    }

    this.readingFor.add(identity.tenantId)
    this.held += length

    try {
      return await this.stored(identity, sha256, request, length)
    } catch (error) {
      if (error instanceof FileNotReceived) {
        const now = performance.now()

        this.cutAt.set(`account:${identity.userId}`, now)
        this.cutAt.set(`tenant:${identity.tenantId}`, now)
      }

      throw error
    } finally {
      this.readingFor.delete(identity.tenantId)
      this.held -= length
    }
  }

  /** The body, read within `readLimits`; one that stalls or takes too long is cut off. */
  private async bodyOf(request: Request, length: number): Promise<Buffer | null> {
    const { quietMs, wholeMs, leastBytesPerSecond } = this.readLimits
    const late = new Error('The file came in too slowly')
    const cut = () => request.destroy(late)
    const deadline = setTimeout(cut, wholeMs)
    // Past the first `quietMs` the file of `length` bytes has to come so fast
    // that the rest of it arrives within `wholeMs`, as `bodyReads` asks of
    // every large body. A file sent evenly within the time stays ahead of
    // this line; a sender that holds a place with a byte now and then falls
    // behind it.
    const started = performance.now()
    let received = 0
    // Silence is measured on the bytes of the file and not on the socket: the
    // framing of a chunked body (an extension that never ends) keeps a socket
    // busy without a byte of the file.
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
        const byLength = span > 0 ? (length * past) / span : 0
        const needed = Math.min(length, Math.max(byLength, (leastBytesPerSecond * past) / 1000))

        if (past > 0 && received < needed) {
          cut()
        }
      },
      Math.max(50, Math.min(1000, quietMs / 3)),
    )

    request.on('data', count)
    // A sender that breaks off ends the request with `close` and not always
    // with an error; the place is given back either way.
    let closed: () => void = () => undefined
    const brokenOff = new Promise<never>((_, reject) => {
      closed = () => {
        if (!request.complete) {
          reject(new Error('The sender broke off'))
        }
      }
      request.once('close', closed)

      // Closed already, while the route was still asking whether the supplier
      // is the business's: `close` came before anybody listened, and nothing
      // else would end the read and give the place back. A request that is
      // destroyed gives no byte more, even where all of them had come in,
      // unless something in front of the route read the body already.
      if (request.destroyed && !Buffer.isBuffer(request.body)) {
        reject(new Error('The sender broke off'))
      }
    })

    try {
      return await Promise.race([bodyBytesOf(request, importFileBytes), brokenOff])
    } catch (error) {
      // Whether cut off for being slow or broken off by the sender: a file
      // that did not come in whole counts the same, so that breaking off
      // just before the deadline is no way around the wait.
      const status = error === late ? HttpStatus.REQUEST_TIMEOUT : HttpStatus.BAD_REQUEST

      throw new FileNotReceived(
        {
          statusCode: status,
          message:
            error === late
              ? 'Die Datei kam zu langsam an und wurde nicht gespeichert.'
              : 'Die Datei kam nicht vollständig an und wurde nicht gespeichert.',
        },
        status,
      )
    } finally {
      clearTimeout(deadline)
      clearTimeout(quiet)
      clearInterval(pace)
      request.off('data', count)
      request.off('close', closed)
      brokenOff.catch(() => undefined)
    }
  }

  private async stored(
    identity: RequestIdentity,
    sha256: string,
    request: Request,
    length: number,
  ) {
    const body = await this.bodyOf(request, length)

    if (body === null) {
      throw new PayloadTooLargeException(
        `Eine Datei eines Imports hat höchstens ${String(importFileBytes / 1_000_000)} MB.`,
      )
    }

    if (body.byteLength === 0) {
      throw new BadRequestException('Die Datei ist leer.')
    }

    const bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength)

    if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
      throw new UnprocessableEntityException(
        'Der Inhalt passt nicht zu seiner Prüfsumme. Die Datei ist unterwegs beschädigt worden.',
      )
    }

    // The time of the scan starts before the first look at the room (#340).
    const since = performance.now()
    const counted = await this.limits.admit(identity, bytes.byteLength)

    // Through the virus scanner like every file from outside (#340).
    await scanBeforeStoring(
      this.scanner,
      identity,
      { sha256, sizeBytes: bytes.byteLength, mediaType: storedMediaType(bytes, '') },
      bytes,
      this.infected.handle,
      counted,
      since,
    )

    // Into the store first, then the row, as the foundation does.
    const blob = await this.store.put(bytes)

    await this.database.forTenant(identity, (tx) =>
      fileRowFor(tx, identity.tenantId, blob, storedMediaType(bytes, '')),
    )

    return { sha256: blob.sha256, sizeBytes: bytes.byteLength }
  }

  @Get()
  @RequiresPermission('purchase.write')
  list(@CurrentIdentity() identity: RequestIdentity, @Param('supplierId') supplierId: string) {
    return this.imports.list(this.importerOf(identity), supplierId as SupplierId)
  }

  /** Names the uploaded files, `{ files: [{ name, sha256 }], charset? }`, and starts reading. */
  @Post()
  @HttpCode(202)
  @RequiresPermission('purchase.write')
  start(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('supplierId') supplierId: string,
    @Body() body: unknown,
  ) {
    return this.imports.start(this.importerOf(identity), supplierId as SupplierId, body)
  }

  @Get(':importId')
  @RequiresPermission('purchase.write')
  get(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('supplierId') supplierId: string,
    @Param('importId') importId: string,
  ) {
    return this.imports.get(
      this.importerOf(identity),
      supplierId as SupplierId,
      importId as ArticleImportId,
    )
  }

  /** The options of the preview, `{ charset?, validFrom? }`; reads again. */
  @Patch(':importId')
  @HttpCode(202)
  @RequiresPermission('purchase.write')
  change(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('supplierId') supplierId: string,
    @Param('importId') importId: string,
    @Body() body: unknown,
  ) {
    return this.imports.change(
      this.importerOf(identity),
      supplierId as SupplierId,
      importId as ArticleImportId,
      body,
    )
  }

  @Post(':importId/apply')
  @HttpCode(202)
  @RequiresPermission('purchase.write')
  apply(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('supplierId') supplierId: string,
    @Param('importId') importId: string,
  ) {
    return this.imports.apply(
      this.importerOf(identity),
      supplierId as SupplierId,
      importId as ArticleImportId,
    )
  }

  @Post(':importId/discard')
  @HttpCode(200)
  @RequiresPermission('purchase.write')
  discard(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('supplierId') supplierId: string,
    @Param('importId') importId: string,
  ) {
    return this.imports.discard(
      this.importerOf(identity),
      supplierId as SupplierId,
      importId as ArticleImportId,
    )
  }
}
