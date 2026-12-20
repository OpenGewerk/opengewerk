import { createHash } from 'node:crypto'

import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  InternalServerErrorException,
  NotFoundException,
  Param,
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  StreamableFile,
  UnprocessableEntityException,
} from '@nestjs/common'
import { largestFileBytes } from '@opengewerk/domain'
import {
  AcceptsBody,
  bodyReads,
  Database,
  dispositionFor,
  FILE_SCANNER,
  FILE_STORE,
  type FileScanner,
  type FileStorage,
  fileRowFor,
  fileUploadType,
  INFECTED_FILES,
  type InfectedFileHandler,
  scanBeforeStoring,
  storedMediaType,
  StoredFileDamagedError,
  StoredFileMissingError,
  UploadLimits,
} from '@opengewerk/platform-server'
import type { Request } from 'express'

import { UnreadableInvoice } from '../purchase/invoice-xml.js'
import {
  type ReadFile,
  readInvoiceAttachment,
  readInvoiceAttachments,
  readInvoiceFile,
} from '../purchase/receive-invoice.js'
import {
  keepReceivedInvoice,
  receivedInvoice,
  receivedInvoicesOf,
} from '../purchase/received-invoices.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/** The header the name of the file travels in, as `encodeURIComponent` writes it. */
const fileNameHeader = 'x-file-name'

const gone = 'Diese E-Rechnung gibt es nicht.'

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

  const last = name.split(/[\\/]/).at(-1) ?? ''
  const plain = [...last.replace(/\p{C}/gu, '').trim()].slice(0, 255).join('')

  return plain === '' ? 'Rechnung' : plain
}

/** Reads the invoice out of a file, or says why it holds none. */
async function readOrRefuse(bytes: Uint8Array): Promise<ReadFile> {
  try {
    return await readInvoiceFile(bytes)
  } catch (error) {
    if (error instanceof UnreadableInvoice) {
      throw new UnprocessableEntityException(error.message)
    }

    throw error
  }
}

/**
 * The e-invoices a business received (#337): an XRechnung or a ZUGFeRD PDF is
 * taken in as it came, checked, and read in the office from its original.
 */
@Controller('received-invoices')
export class ReceivedInvoicesController {
  constructor(
    private readonly database: Database,
    @Inject(FILE_STORE) private readonly store: FileStorage,
    private readonly limits: UploadLimits,
    @Inject(FILE_SCANNER) private readonly scanner: FileScanner,
    @Inject(INFECTED_FILES) private readonly infected: { readonly handle?: InfectedFileHandler },
  ) {}

  /** What came in, the newest first, a page at a time (`?page=1` is the second). */
  @Get()
  @RequiresPermission('incoming_invoice.read')
  async list(@CurrentIdentity() identity: RequestIdentity, @Query('page') page?: string) {
    const asked = page ?? '0'

    if (!/^\d{1,5}$/.test(asked)) {
      throw new BadRequestException('Diese Seite der Liste gibt es nicht.')
    }

    const invoices = await this.database.forTenant(identity, (tx) =>
      receivedInvoicesOf(tx, Number(asked)),
    )

    // Whether what comes in here is checked for viruses (#340): the question
    // of the files is behind a right the bookkeeping does not have.
    return { ...invoices, scanned: this.scanner.switchedOn }
  }

  /**
   * Takes a file in: the body is the file itself, its name in `X-File-Name`.
   * Read before it is stored, so that a file that holds no e-invoice is
   * refused with the reason and leaves nothing behind. One that breaks a rule
   * is kept all the same: it came, and the answer names what is wrong.
   */
  @Post()
  @RequiresPermission('incoming_invoice.write')
  @AcceptsBody([fileUploadType], 'Eine E-Rechnung wird als application/octet-stream geschickt.')
  async receive(@CurrentIdentity() identity: RequestIdentity, @Req() request: Request) {
    // The body keeps its place in the limits of reading until the scanner is
    // done with it, as with every file (#340).
    const { bytes, sha256, mediaType, read } = await bodyReads.holding(
      request,
      largestFileBytes,
      async (body) => {
        if (body === null) {
          throw new PayloadTooLargeException(
            `Eine E-Rechnung darf höchstens ${String(largestFileBytes / 1_000_000)} MB groß sein.`,
          )
        }

        if (body.byteLength === 0) {
          throw new BadRequestException('Die Datei ist leer.')
        }

        const bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
        const sha256 = createHash('sha256').update(bytes).digest('hex')
        const mediaType = storedMediaType(bytes, 'application/xml')
        // The time of the scan starts before the first look at the room (#340).
        const since = performance.now()
        const counted = await this.limits.admit(identity, bytes.byteLength)

        // Through the virus scanner before anything here takes it apart (#340).
        await scanBeforeStoring(
          this.scanner,
          identity,
          { sha256, sizeBytes: bytes.byteLength, mediaType },
          bytes,
          this.infected.handle,
          counted,
          since,
        )

        const read = await readOrRefuse(bytes)

        // And the papers inside it, which the scanner saw as text and somebody
        // will open as files.
        for (const paper of readInvoiceAttachments(read.xml)) {
          await scanBeforeStoring(
            this.scanner,
            identity,
            {
              sha256: createHash('sha256').update(paper).digest('hex'),
              sizeBytes: paper.byteLength,
              mediaType: storedMediaType(paper, 'application/octet-stream'),
            },
            paper,
            this.infected.handle,
            counted,
            since,
          )
        }

        return { bytes, sha256, mediaType, read }
      },
    )

    // Into the store first, then the rows, as with every file.
    const blob = await this.store.put(bytes)
    const name = receivedFileName(request.header(fileNameHeader))

    return this.database.forTenant(identity, async (tx) => {
      await fileRowFor(tx, identity.tenantId, blob, mediaType)

      return keepReceivedInvoice(tx, identity.tenantId, { sha256, name }, read)
    })
  }

  /** One invoice, read from its original. */
  @Get(':invoiceId')
  @RequiresPermission('incoming_invoice.read')
  async one(@CurrentIdentity() identity: RequestIdentity, @Param('invoiceId') invoiceId: string) {
    const row = await this.rowOf(identity, invoiceId)
    const { invoice } = await readInvoiceFile(await this.original(row.fileSha256))

    return { ...row, invoice }
  }

  /** The original, byte for byte, always as a download: an XML may carry a stylesheet. */
  @Get(':invoiceId/original')
  @RequiresPermission('incoming_invoice.read')
  async file(@CurrentIdentity() identity: RequestIdentity, @Param('invoiceId') invoiceId: string) {
    const row = await this.rowOf(identity, invoiceId)

    return served(
      await this.original(row.fileSha256),
      row.container === 'pdf' ? 'application/pdf' : 'application/octet-stream',
      row.fileName,
    )
  }

  /** A paper that came inside the invoice, by its place in `invoice.attachments`. */
  @Get(':invoiceId/attachments/:place')
  @RequiresPermission('incoming_invoice.read')
  async attachment(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('invoiceId') invoiceId: string,
    @Param('place') place: string,
  ) {
    const row = await this.rowOf(identity, invoiceId)
    const { xml, invoice } = await readInvoiceFile(await this.original(row.fileSha256))
    const named = /^\d{1,4}$/.test(place) ? invoice.attachments[Number(place)] : undefined
    const bytes = named === undefined ? null : readInvoiceAttachment(xml, Number(place))

    if (named === undefined || bytes === null) {
      throw new NotFoundException('Diesen Anhang gibt es nicht.')
    }

    // What it is, from its bytes and not from what the invoice says of it.
    return served(
      bytes,
      storedMediaType(bytes, 'application/octet-stream'),
      receivedFileName(named.name ?? undefined),
    )
  }

  private async rowOf(identity: RequestIdentity, invoiceId: string) {
    const row = await this.database.forTenant(identity, (tx) => receivedInvoice(tx, invoiceId))

    if (row === null) {
      throw new NotFoundException(gone)
    }

    return row
  }

  /** The bytes as they came. One that is gone or damaged is a fault of the installation. */
  private async original(sha256: string): Promise<Uint8Array> {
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

function served(bytes: Uint8Array, mediaType: string, name: string): StreamableFile {
  return new StreamableFile(Buffer.from(bytes), {
    type: mediaType,
    disposition: dispositionFor(mediaType, name),
    length: bytes.byteLength,
  })
}
