import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UnprocessableEntityException,
} from '@nestjs/common'
import {
  AcceptsBody,
  Database,
  fileRowFor,
  fileUploadType,
  storedMediaType,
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
import { IncomingFiles, receivedFileName, served } from './incoming-file.js'

const gone = 'Diese E-Rechnung gibt es nicht.'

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
    private readonly files: IncomingFiles,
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
    return { ...invoices, scanned: this.files.scanned }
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
    const { file, blob, accepted } = await this.files.take(
      identity,
      request,
      'application/xml',
      async ({ bytes }, scanToo) => {
        const read = await readOrRefuse(bytes)

        // And the papers inside it, which the scanner saw as text and somebody
        // will open as files.
        for (const paper of readInvoiceAttachments(read.xml)) {
          await scanToo(paper)
        }

        return read
      },
    )

    return this.database.forTenant(identity, async (tx) => {
      await fileRowFor(tx, identity.tenantId, blob, file.mediaType)

      return keepReceivedInvoice(tx, identity.tenantId, file, accepted)
    })
  }

  /** One invoice, read from its original. */
  @Get(':invoiceId')
  @RequiresPermission('incoming_invoice.read')
  async one(@CurrentIdentity() identity: RequestIdentity, @Param('invoiceId') invoiceId: string) {
    const row = await this.rowOf(identity, invoiceId)
    const { invoice } = await readInvoiceFile(await this.files.original(row.fileSha256))

    return { ...row, invoice }
  }

  /** The original, byte for byte, always as a download: an XML may carry a stylesheet. */
  @Get(':invoiceId/original')
  @RequiresPermission('incoming_invoice.read')
  async file(@CurrentIdentity() identity: RequestIdentity, @Param('invoiceId') invoiceId: string) {
    const row = await this.rowOf(identity, invoiceId)

    return served(
      await this.files.original(row.fileSha256),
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
    const { xml, invoice } = await readInvoiceFile(await this.files.original(row.fileSha256))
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
}
