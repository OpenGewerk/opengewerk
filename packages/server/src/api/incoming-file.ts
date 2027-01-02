import { createHash } from 'node:crypto'

import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  PayloadTooLargeException,
  StreamableFile,
} from '@nestjs/common'
import { largestFileBytes } from '@opengewerk/domain'
import {
  bodyReads,
  dispositionFor,
  FILE_SCANNER,
  FILE_STORE,
  type FileScanner,
  type FileStorage,
  INFECTED_FILES,
  type InfectedFileHandler,
  scanBeforeStoring,
  storedMediaType,
  StoredFileDamagedError,
  StoredFileMissingError,
  UploadLimits,
} from '@opengewerk/platform-server'
import type { Request } from 'express'

import { plainFileName } from '../files/file-name.js'
import type { RequestIdentity } from './identity.js'

/** The header the name of the file travels in, as `encodeURIComponent` writes it. */
const fileNameHeader = 'x-file-name'

/**
 * The name of an uploaded file as it is kept and handed out again: without a
 * path and without control characters, and never empty.
 */
export function receivedFileName(header: string | undefined): string {
  let name = header ?? ''

  try {
    name = decodeURIComponent(name)
  } catch {
    // Kept as it came: a name nobody encoded is still a name.
  }

  return plainFileName(name)
}

export interface IncomingFile {
  readonly bytes: Uint8Array
  readonly sha256: string
  readonly mediaType: string
  readonly name: string
}

/** Sends more bytes through the virus scanner, in the time and the place of the file they came in. */
export type ScanToo = (bytes: Uint8Array) => Promise<void>

/**
 * The files of invoices, which somebody outside wrote: counted, sent through
 * the virus scanner before anything here takes them apart, and stored only
 * once whoever asked for one has accepted it (#337, #338).
 */
@Injectable()
export class IncomingFiles {
  constructor(
    @Inject(FILE_STORE) private readonly store: FileStorage,
    private readonly limits: UploadLimits,
    @Inject(FILE_SCANNER) private readonly scanner: FileScanner,
    @Inject(INFECTED_FILES) private readonly infected: { readonly handle?: InfectedFileHandler },
  ) {}

  /** Whether files are checked for viruses on this instance (#340). */
  get scanned(): boolean {
    return this.scanner.switchedOn
  }

  /**
   * Reads the file out of a request and stores it. `accept` looks at it in
   * between and throws where it is not what was asked for: then nothing is
   * left behind. `declared` is the type where the bytes do not tell.
   */
  async take<Accepted>(
    identity: RequestIdentity,
    request: Request,
    declared: string,
    accept: (file: Omit<IncomingFile, 'name'>, scanToo: ScanToo) => Promise<Accepted> | Accepted,
  ): Promise<{
    readonly file: IncomingFile
    readonly blob: Awaited<ReturnType<FileStorage['put']>>
    readonly accepted: Accepted
  }> {
    // The body keeps its place in the limits of reading until the scanner is
    // done with it, as with every file (#340).
    const { accepted, ...file } = await bodyReads.holding(
      request,
      largestFileBytes,
      async (body) => {
        if (body === null) {
          throw new PayloadTooLargeException(
            `Die Datei darf höchstens ${String(largestFileBytes / 1_000_000)} MB groß sein.`,
          )
        }

        if (body.byteLength === 0) {
          throw new BadRequestException('Die Datei ist leer.')
        }

        const bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength)

        return this.examined(identity, bytes, declared, accept)
      },
    )

    return {
      file: { ...file, name: receivedFileName(request.header(fileNameHeader)) },
      // Into the store first, then the rows, as with every file.
      blob: await this.store.put(file.bytes),
      accepted,
    }
  }

  /**
   * The same for a file that came with a mail (#339), and no request brought:
   * scanned, looked at by `accept`, and stored only once it was accepted.
   * `sender` is named where the scanner finds something.
   */
  async fromMail<Accepted>(
    identity: RequestIdentity,
    mailed: {
      readonly bytes: Uint8Array
      readonly name: string
      readonly mediaType: string
      readonly sender: string
    },
    accept: (file: Omit<IncomingFile, 'name'>, scanToo: ScanToo) => Promise<Accepted> | Accepted,
  ): Promise<{
    readonly file: IncomingFile
    readonly blob: Awaited<ReturnType<FileStorage['put']>>
    readonly accepted: Accepted
  }> {
    const { accepted, ...file } = await this.examined(
      identity,
      mailed.bytes,
      mailed.mediaType,
      accept,
      mailed.sender,
    )

    return {
      file: { ...file, name: plainFileName(mailed.name) },
      blob: await this.store.put(file.bytes),
      accepted,
    }
  }

  /**
   * Takes files in that the server fetched itself (#1461): each goes the way
   * of one somebody sends, and none is stored before all of them were
   * accepted. Their names are given by whoever fetched them.
   */
  async takeFetched<Accepted>(
    identity: RequestIdentity,
    documents: readonly Uint8Array[],
    declared: string,
    accept: (file: Omit<IncomingFile, 'name'>, scanToo: ScanToo) => Promise<Accepted> | Accepted,
  ): Promise<
    readonly {
      readonly file: Omit<IncomingFile, 'name'>
      readonly blob: Awaited<ReturnType<FileStorage['put']>>
      readonly accepted: Accepted
    }[]
  > {
    const checked: (Omit<IncomingFile, 'name'> & { readonly accepted: Accepted })[] = []

    // One after the other: each waits for a place on the scanner.
    for (const bytes of documents) {
      checked.push(await this.examined(identity, bytes, declared, accept))
    }

    // Each was let in against the same room, as if it were the only one. With
    // nothing to store a full volume is no reason to refuse.
    if (documents.length > 0) {
      await this.limits.room(
        identity,
        documents.reduce((sum, { byteLength }) => sum + byteLength, 0),
      )
    }

    const taken = []

    for (const { accepted, ...file } of checked) {
      taken.push({ file, blob: await this.store.put(file.bytes), accepted })
    }

    return taken
  }

  /** Counts a file, sends it through the scanner and has it looked at. */
  private async examined<Accepted>(
    identity: RequestIdentity,
    bytes: Uint8Array,
    declared: string,
    accept: (file: Omit<IncomingFile, 'name'>, scanToo: ScanToo) => Promise<Accepted> | Accepted,
    sender?: string,
  ): Promise<Omit<IncomingFile, 'name'> & { readonly accepted: Accepted }> {
    // The time of the scan starts before the first look at the room (#340).
    const since = performance.now()
    const counted = await this.limits.admit(identity, bytes.byteLength)
    const scan = async (part: Uint8Array, mediaType: string) => {
      const sha256 = createHash('sha256').update(part).digest('hex')

      await scanBeforeStoring(
        this.scanner,
        identity,
        { sha256, sizeBytes: part.byteLength, mediaType, sender },
        part,
        this.infected.handle,
        counted,
        since,
      )

      return sha256
    }
    const mediaType = storedMediaType(bytes, declared)
    const taken = { bytes, sha256: await scan(bytes, mediaType), mediaType }

    return {
      ...taken,
      accepted: await accept(taken, async (part) => {
        await scan(part, storedMediaType(part, 'application/octet-stream'))
      }),
    }
  }

  /** The bytes as they came. One that is gone or damaged is a fault of the installation. */
  async original(sha256: string): Promise<Uint8Array> {
    try {
      return await this.store.get(sha256)
    } catch (error) {
      if (error instanceof StoredFileMissingError || error instanceof StoredFileDamagedError) {
        throw new InternalServerErrorException(error.message)
      }

      throw error
    }
  }
}

export function served(bytes: Uint8Array, mediaType: string, name: string): StreamableFile {
  return new StreamableFile(Buffer.from(bytes), {
    type: mediaType,
    disposition: dispositionFor(mediaType, name),
    length: bytes.byteLength,
  })
}
