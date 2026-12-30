import { createHash } from 'node:crypto'

import {
  BadRequestException,
  Controller,
  ServiceUnavailableException,
  Get,
  Inject,
  Param,
  PayloadTooLargeException,
  type Provider,
  Put,
  Req,
  type Type,
  UnprocessableEntityException,
} from '@nestjs/common'
import {
  fileHashProblem,
  fileDamaged,
  fileNotChecked,
  fileSizeProblem,
  largestFileBytes,
} from '@opengewerk/platform-domain'
import { and, eq } from 'drizzle-orm'
import type { Request } from 'express'

import { RequiresPermission } from '../api/authorization.js'
import { bodyReads } from '../api/body-reads.js'
import { AcceptsBody } from '../api/origin.js'
import { CurrentIdentity, type RequestIdentity } from '../api/identity.js'
import type { AccessRules } from '../authentication/access.js'
import { Database } from '../database/database.js'
import { files } from '../database/schema/files.js'
import { INSTANCE_SETTINGS } from '../instance/instance.controller.js'
import type { InstanceSettingsCache } from '../instance/settings.js'
import { storedMediaType } from './media-type.js'
import { fileRowFor } from './rows.js'
import { NoScanSlot, scanSlots } from './scan-slots.js'
import { type FileScanner, noFileScanner, type ScanResult, scannerWaitMs } from './scanner.js'
import { type FileStorage, noFileStorage } from './store.js'
import { tenantStorage } from './tenant-storage.js'
import {
  type Admission,
  type UploadAllowance,
  uploadAllowance,
  UploadLimits,
} from './upload-limits.js'

/**
 * The content addressed file store, under which a module hands it to the
 * routes that keep and read files. An interface of its own rather than the
 * class, so that a module built without one gets a store that says so the
 * moment it is used, instead of writing into some directory nobody chose.
 */
export const FILE_STORE = Symbol('FileStore')

/**
 * The virus scanner every route that takes a file from outside asks before it
 * stores one (#340), under which a module hands it to them.
 */
export const FILE_SCANNER = Symbol('FileScanner')

/** The handler of `InfectedFileHandler`, wrapped, for the routes to inject. */
export const INFECTED_FILES = Symbol('InfectedFiles')

/** A file a scan found something in, as the application hears of it. */
export interface InfectedFile {
  readonly sha256: string
  readonly sizeBytes: number
  readonly mediaType: string
  /** The name of what the scanner found, as it names it. */
  readonly signature: string
  /** Who sent it, where no account did: the sender of a mail. */
  readonly sender?: string | undefined
}

/**
 * What the application does with a file the scanner refused, besides not
 * storing it: tell whoever leads, in its own words. It runs before the refusal
 * goes out, and a failure of it keeps the refusal as it is.
 */
export type InfectedFileHandler = (identity: RequestIdentity, file: InfectedFile) => Promise<void>

/**
 * What is left after the wait for a place and the scan, for asking the room
 * again (#340); with both, it ends before the proxy gives up.
 */
export const afterScanMs = 10_000

/** How long a refused file waits for its finding to be told; shorter in a test. */
export const infectedTelling = { ms: 15_000 }

/**
 * When a file clamd fails on every time counts as one that cannot be checked
 * (#1286): after `times` failures, the first and the last at least `overMs`
 * apart, it is refused as such (422) and not for now (503). A device then
 * takes it off its list, and what names it comes back as a conflict where a
 * person can let it go; before, it stayed in front of everything the device
 * made after it. Kept for `kept` files at most, the oldest let go first, and
 * in memory: a restart begins again.
 */
export const scanFailureLimits = {
  times: 3,
  overMs: 3_600_000,
  /** A file quiet this long begins again: days offline are no hour of failures. */
  quietMs: 86_400_000,
  kept: 10_000,
}

/** The failures clamd had with a file, by tenant and hash. */
const scanFailures = new Map<string, { count: number; first: number; last: number }>()

/** When clamd last answered for any file: proof that it works. */
let scannerAnswered = Number.NEGATIVE_INFINITY

/**
 * Counts a failure of clamd with this file of this tenant, and says whether
 * the file has now failed often enough and long enough to count as one that
 * cannot be checked.
 *
 * A failure counts only when clamd answered for another file since the one
 * before: a scanner that fails on every file, with its `/tmp` full through a
 * night, says nothing about this one, and a photo is not to be refused for
 * good over it. By tenant: another tenant that sends the same bytes in a busy
 * hour does not use up the tries of this one.
 */
function failedAgain(key: string): boolean {
  const now = performance.now()
  const seenBefore = scanFailures.get(key)
  const before =
    seenBefore !== undefined && now - seenBefore.last <= scanFailureLimits.quietMs
      ? seenBefore
      : undefined
  const counts = before === undefined || scannerAnswered > before.last
  const seen = {
    count: (before?.count ?? 0) + (counts ? 1 : 0),
    first: before?.first ?? now,
    last: now,
  }

  // Taken out and put back, so that the map is in the order of the last
  // failure, and the one dropped when it is full is the one longest quiet.
  scanFailures.delete(key)
  scanFailures.set(key, seen)

  while (scanFailures.size > scanFailureLimits.kept) {
    const oldest = scanFailures.keys().next().value

    if (oldest === undefined) {
      break
    }

    scanFailures.delete(oldest)
  }

  // And this failure has to count itself: a scanner that has failed on every
  // file since does not turn three early ones into a refusal for good.
  return (
    counts && seen.count >= scanFailureLimits.times && now - seen.first >= scanFailureLimits.overMs
  )
}

/** The sentence a refused file is answered with. */
export function infectedFileRefusal(signature: string): string {
  return (
    `In der Datei hat der Virenscanner Schadsoftware gefunden (${signature}). ` +
    'Sie ist nicht gespeichert.'
  )
}

/**
 * Scans the bytes of a file and refuses them with a finding, after telling
 * the application. A file nobody could check, with no scanner there, goes
 * on; one a scanner that is there could not check is refused for now, with a
 * status a device sends it again on (503).
 */
export async function scanBeforeStoring(
  scanner: FileScanner,
  identity: RequestIdentity,
  file: Omit<InfectedFile, 'signature'>,
  bytes: Uint8Array,
  infected: InfectedFileHandler | undefined,
  admission?: Admission,
  since = performance.now(),
): Promise<void> {
  // One time for the place, the scan and the room after it, from `since`,
  // which the route takes before `admit` asks the room the first time, so
  // that the answer comes before the proxy gives up: a file stored after a
  // 504 would be stored where the sender was told it was not.
  const until = since + scanSlots.limits.waitMs + scannerWaitMs + afterScanMs
  let result: ScanResult

  try {
    // A place on the scanner first, so that no sender takes all of it.
    result = scanner.switchedOn
      ? await scanSlots.run(
          { tenant: identity.tenantId, account: identity.userId },
          // The scan gets what is left of the time after the wait for a
          // place, less what the room asked after it may take.
          () => scanner.scan(bytes, until - afterScanMs - performance.now()),
          // The wait for a place gets what is left after `admit`.
          until - scannerWaitMs - afterScanMs - performance.now(),
          // A scan clamd goes on with keeps its place until clamd is done.
          (scanned) => (scanned.state === 'failed' ? scanned.stillBusy : undefined),
        )
      : await scanner.scan(bytes)
  } catch (error) {
    if (!(error instanceof NoScanSlot)) {
      throw error
    }

    // It never reached the scanner: not the sender's doing.
    admission?.release()

    throw new ServiceUnavailableException(
      `${error.message} Die Datei ist nicht gespeichert; ein neuer Versuch geht gleich.`,
    )
  }

  if (result.state === 'failed') {
    // A scanner the file never reached is not the sender's doing: the file
    // does not count against the hour it was counted in. One it reached
    // counts as any other, whether it answered with an error, broke off or
    // took too long, so that files that fill or slow it are bounded.
    if (!result.reached) {
      admission?.release()
    }

    // Failed on this file again and again, over a long enough time: it
    // counts as one that cannot be checked, and is refused for good (#1286).
    if (result.reached && failedAgain(`${identity.tenantId}:${file.sha256}`)) {
      throw new UnprocessableEntityException(
        `Der Virenscanner ist mehrmals an dieser Datei gescheitert, zuletzt: ${result.reason} ` +
          'Sie lässt sich nicht prüfen und ist nicht gespeichert.',
      )
    }

    const message =
      `Der Virenscanner konnte die Datei nicht prüfen. ${result.reason} ` +
      'Sie ist nicht gespeichert; ein neuer Versuch geht später.'

    // One the scanner had is about this file, and a device goes on with the
    // next (#1285); one it never reached would be the same for every file.
    throw new ServiceUnavailableException(
      result.reached ? { statusCode: 503, code: fileNotChecked, message } : message,
    )
  }

  // An answer about a file: clamd is shown to work, and what failed on this
  // one before no longer counts. Its own answer is no proof for itself: a
  // file that fails, is checked and fails again begins again.
  if (result.state !== 'unchecked') {
    scanFailures.delete(`${identity.tenantId}:${file.sha256}`)
    scannerAnswered = performance.now()
  }

  // Unchecked is for no scanner at all; one switched on that says it is a
  // scanner that did not check.
  if (result.state === 'unchecked' && scanner.switchedOn) {
    admission?.release()

    throw new ServiceUnavailableException(
      `Der Virenscanner konnte die Datei nicht prüfen. ${result.reason} ` +
        'Sie ist nicht gespeichert; ein neuer Versuch geht später.',
    )
  }

  if (result.state === 'unscannable') {
    throw new UnprocessableEntityException(`${result.reason} Sie ist nicht gespeichert.`)
  }

  if (result.state !== 'infected') {
    // The scan took a while, and others may have stored meanwhile: the room
    // is asked again, and a file without room is the server's doing.
    if (scanner.switchedOn && admission) {
      // Past the time already, after a slow first look at the room and a
      // long scan: not stored, as the proxy may have answered for it.
      if (performance.now() >= until) {
        admission.release()

        throw new ServiceUnavailableException(
          'Die Prüfung der Datei hat länger gedauert, als eine Anfrage dauern darf. Sie ist ' +
            'nicht gespeichert; ein neuer Versuch geht später.',
        )
      }

      let gaveUp: ReturnType<typeof setTimeout> | undefined

      try {
        await Promise.race([
          admission.stillRoom(),
          new Promise<never>((_, reject) => {
            gaveUp = setTimeout(
              () => {
                reject(
                  new ServiceUnavailableException(
                    'Der Platz für die Datei ließ sich nicht rechtzeitig prüfen. Sie ist nicht ' +
                      'gespeichert; ein neuer Versuch geht später.',
                  ),
                )
              },
              Math.max(0, until - performance.now()),
            )
          }),
        ])
      } catch (error) {
        admission.release()

        throw error
      } finally {
        clearTimeout(gaveUp)
      }
    }

    // Past the time, with a scanner or without one, after a slow first look
    // at the room: not stored, as the proxy may have answered for it.
    if (performance.now() >= until) {
      admission?.release()

      throw new ServiceUnavailableException(
        'Die Prüfung der Datei hat länger gedauert, als eine Anfrage dauern darf. Sie ist ' +
          'nicht gespeichert; ein neuer Versuch geht später.',
      )
    }

    return
  }

  // The finding is told within a time of its own: a database that does not
  // answer holds the refusal no longer than that.
  let gaveUp: ReturnType<typeof setTimeout> | undefined
  // The refusal stops waiting, the telling goes on and may still be written.
  const tooLong = new Error('Telling the finding took longer than it may.')

  try {
    await Promise.race([
      infected?.(identity, { ...file, signature: result.signature }),
      new Promise<never>((_, reject) => {
        gaveUp = setTimeout(() => {
          reject(tooLong)
        }, infectedTelling.ms)
      }),
    ])
  } catch (error) {
    console.error(
      error === tooLong
        ? 'Ein Fund des Virenscanners wird noch gemeldet; die Ablehnung wartet nicht länger darauf.'
        : 'Ein Fund des Virenscanners ließ sich nicht melden:',
      error,
    )
  } finally {
    clearTimeout(gaveUp)
  }

  throw new UnprocessableEntityException(infectedFileRefusal(result.signature))
}

/** How a file travels: as bytes, with a type a form cannot send. */
export const fileUploadType = 'application/octet-stream'

const refusal =
  'Eine Datei wird als application/octet-stream geschickt, mit ihrem Typ im Kopf X-Media-Type.'

/**
 * The route the bytes of a file are stored through, ahead of the record that
 * names them, under the right the application gives it.
 *
 * A device that took a photo without a network holds the bytes and their hash
 * and nothing else the server knows; this is where the bytes go when the
 * network is back, before the record is sent through the outbox. Addressed by
 * hash, so sending the same file again is harmless: the store keeps it once,
 * the tenant has one row for it, and a device that lost the answer to its last
 * upload simply sends it again.
 *
 * Made by a function because the right is the application's: what a file is
 * stored for, a record of its own or a photo at a defect, is what decides who
 * may store one, and the foundation knows neither.
 */
function filesController(right: string): Type<unknown> {
  @Controller('files')
  class FilesController {
    constructor(
      readonly database: Database,
      @Inject(FILE_STORE) readonly store: FileStorage,
      readonly limits: UploadLimits,
      @Inject(FILE_SCANNER) readonly scanner: FileScanner,
      @Inject(INFECTED_FILES) readonly infected: { readonly handle?: InfectedFileHandler },
    ) {}

    /**
     * Whether files are checked for viruses, for the screens that take them
     * to say so when they are not (#340): no scanner set up, or switched off.
     * A scanner that is switched on and starting refuses files for now
     * instead, and that is said with each.
     */
    @Get('scanner')
    @RequiresPermission(right)
    scannerState() {
      return { available: this.scanner.switchedOn }
    }

    /**
     * The body is the file itself as `application/octet-stream`, a type no
     * form can send, and the type the browser gave it travels in
     * `X-Media-Type`. The hash in the address has to be the hash of the body:
     * a file damaged on its way is refused here and not stored under a name
     * that claims otherwise. And it has to fit into what the account and the
     * tenant may still store in this hour, and into the room the volume
     * keeps (`UploadLimits`).
     */
    @Put(':sha256')
    @RequiresPermission(right)
    @AcceptsBody([fileUploadType], refusal)
    async upload(
      @CurrentIdentity() identity: RequestIdentity,
      @Param('sha256') sha256: string,
      @Req() request: Request,
    ) {
      const malformed = fileHashProblem(sha256)

      if (malformed) {
        throw new BadRequestException(malformed)
      }

      // A photo that waits for one person, sent while another is signed in
      // on the same browser, would count against the one now and leave the
      // list of the one before. The client names the person it waits for
      // (`workingAsHeader`), and the guard refuses it for another account
      // before this handler runs, as on every route.
      //
      // The body keeps its place in the limits of reading until the scanner
      // is done with it, so that files waiting on it are bounded as files being
      // read are (#340).
      const { bytes, declared } = await bodyReads.holding(
        request,
        largestFileBytes,
        async (body) => {
          if (body === null) {
            throw new PayloadTooLargeException(fileSizeProblem(largestFileBytes + 1) ?? undefined)
          }

          const empty = fileSizeProblem(body.byteLength)

          if (empty) {
            throw new BadRequestException(empty)
          }

          const bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength)

          if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
            throw new UnprocessableEntityException({
              statusCode: 422,
              code: fileDamaged,
              message:
                'Der Inhalt passt nicht zu seiner Prüfsumme. Die Datei ist unterwegs beschädigt ' +
                'worden; der nächste Abgleich schickt sie noch einmal.',
            })
          }

          const declared = request.header('x-media-type') ?? ''

          // The time of the scan starts before the first look at the room (#340).
          const since = performance.now()
          const counted = await this.limits.admit(identity, bytes.byteLength)

          // Checked before it is stored, and refused with a finding (#340). A
          // device lets go of a file refused this way and does not send it again.
          await scanBeforeStoring(
            this.scanner,
            identity,
            { sha256, sizeBytes: bytes.byteLength, mediaType: storedMediaType(bytes, declared) },
            bytes,
            this.infected.handle,
            counted,
            since,
          )

          return { bytes, declared }
        },
      )

      // Into the store first, then the row: the other order could leave a
      // row pointing at a file nobody wrote.
      const blob = await this.store.put(bytes)

      return this.database.forTenant(identity, async (tx) => {
        await fileRowFor(tx, identity.tenantId, blob, storedMediaType(bytes, declared))

        // The row that was there already keeps its type: the same bytes are
        // the same file, whatever a second upload declared.
        const [row] = await tx
          .select({ sha256: files.sha256, sizeBytes: files.sizeBytes, mediaType: files.mediaType })
          .from(files)
          .where(and(eq(files.tenantId, identity.tenantId), eq(files.sha256, blob.sha256)))

        return row
      })
    }
  }

  return FilesController
}

/** What the route of the file store is put together from. */
export interface FileParts<Right extends string> {
  /** The rights of the application, which have to hold the one named below. */
  readonly access: Pick<AccessRules<Right>, 'catalogue'>
  /** The right a person needs to store a file. */
  readonly upload: Right
  /** The store, or none: a module without one refuses every file with a sentence. */
  readonly store?: FileStorage
  /**
   * How much may be stored within an hour and how much room stays free, the
   * foundation's numbers unless the application has its own.
   */
  readonly allowance?: UploadAllowance
  /**
   * The limits themselves, where the application asks them outside these
   * routes as well, for the files it makes: one count for both. Left out, the
   * module counts with limits of its own, built from the allowance.
   */
  readonly limits?: UploadLimits
  /**
   * The virus scanner, or none: without one every file is stored unchecked,
   * and the screens say so (#340).
   */
  readonly scanner?: FileScanner
  /** What the application does with a file the scanner refused. */
  readonly infected?: InfectedFileHandler
}

/**
 * The route of the file store and what it is handed, for the module of an
 * application. A function and not a module of its own, for the reason
 * `authenticationParts` is one: the guard, the database and the identity
 * source are the application's to register, once.
 *
 * The module has nothing to read the body with in front of the route. The
 * route reads it itself, once the guards have let the request through.
 *
 * Beside the store it hands in the limits of storing (`UploadLimits`), one
 * for the whole module: every route of the application that takes a file
 * asks them before the bytes go into the store, and they count across all of
 * those routes.
 */
export function fileParts<Right extends string>(
  parts: FileParts<Right>,
): { readonly controllers: Type<unknown>[]; readonly providers: Provider[] } {
  if (!parts.access.catalogue.isRight(parts.upload)) {
    throw new Error(`The catalogue lacks the right to store a file: ${parts.upload}`)
  }

  const store = parts.store ?? noFileStorage

  return {
    controllers: [filesController(parts.upload)],
    providers: [
      { provide: FILE_STORE, useValue: store },
      { provide: FILE_SCANNER, useValue: parts.scanner ?? noFileScanner },
      { provide: INFECTED_FILES, useValue: { handle: parts.infected } },
      {
        provide: UploadLimits,
        // With the budget of a tenant from the settings of the instance (B9),
        // where the module has them.
        useFactory: (database: Database, settings: InstanceSettingsCache | null) =>
          parts.limits ??
          new UploadLimits(
            store,
            parts.allowance ?? uploadAllowance,
            Date.now,
            tenantStorage(database, settings),
          ),
        inject: [Database, { token: INSTANCE_SETTINGS, optional: true }],
      },
    ],
  }
}
