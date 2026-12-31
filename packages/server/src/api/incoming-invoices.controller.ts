import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  UnprocessableEntityException,
} from '@nestjs/common'
import { isAllowed, missingPermission } from '@opengewerk/domain'
import {
  incomingInvoiceStates,
  incomingRatesOn,
  suggestionOf,
} from '@opengewerk/domain/incoming-invoice'
import {
  AcceptsBody,
  Database,
  fileRowFor,
  fileUploadType,
  pick,
  storedMediaType,
} from '@opengewerk/platform-server'
import type { Request } from 'express'

import { CashBookRefused, payIncomingInvoiceInCash } from '../cash-book/cash-book.js'
import { BookingRefused } from '../database/journal.js'
import {
  approveIncomingInvoice,
  attachIncomingFile,
  cancelIncomingInvoice,
  cancelIncomingPayment,
  changeIncomingInvoice,
  enterIncomingInvoice,
  incomingInvoice,
  IncomingInvoiceChanged,
  incomingInvoiceForm,
  mailboxFileOf,
  IncomingInvoiceRefused,
  incomingInvoicesOf,
  payIncomingInvoice,
  paymentProposal,
  rejectIncomingInvoice,
  supplierOfReceived,
} from '../purchase/incoming-invoices.js'
import { receivedInvoice } from '../purchase/received-invoices.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'
import { IncomingFiles, served } from './incoming-file.js'
import { readOrRefuse } from './read-or-refuse.js'

/** What the paper of an invoice may be: what a scanner or a telephone makes of it. */
const papers = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
])

const gone = 'Diese Eingangsrechnung gibt es nicht.'

/** What the form of an invoice sends. */
const invoiceFields = [
  'supplierId',
  'receivedInvoiceId',
  'mailboxFileId',
  'number',
  'creditNote',
  'issuedOn',
  'suppliedOn',
  'receivedOn',
  'dueOn',
  'discounts',
  'particulars',
  'positions',
  'version',
] as const

/** Runs a step, with a refusal as the answer it is and nothing found as 404. */
async function answered<T>(work: () => Promise<T | null>): Promise<T> {
  let result: T | null

  try {
    result = await work()
  } catch (error) {
    if (error instanceof IncomingInvoiceChanged) {
      throw new ConflictException(error.message)
    }

    if (
      error instanceof IncomingInvoiceRefused ||
      error instanceof BookingRefused ||
      error instanceof CashBookRefused
    ) {
      throw new UnprocessableEntityException(error.message)
    }

    throw error
  }

  if (result === null) {
    throw new NotFoundException(gone)
  }

  return result
}

/**
 * The incoming invoices of a business (#338): entering and changing one is
 * for whoever takes invoices in, letting one through or taking it back for
 * whoever may approve, and paying for whoever records payments.
 */
@Controller('incoming-invoices')
export class IncomingInvoicesController {
  constructor(
    private readonly database: Database,
    private readonly files: IncomingFiles,
  ) {}

  /** A page of the list, `?state=entered` for those that wait. */
  @Get()
  @RequiresPermission('incoming_invoice.read')
  list(
    @CurrentIdentity() identity: RequestIdentity,
    @Query('page') page?: string,
    @Query('state') state?: string,
  ) {
    const asked = page ?? '0'
    const wanted = incomingInvoiceStates.find((each) => each === state) ?? null

    if (!/^\d{1,5}$/.test(asked) || (state !== undefined && wanted === null)) {
      throw new BadRequestException('Diese Seite der Liste gibt es nicht.')
    }

    return this.database.readingTenant(identity, (tx) =>
      incomingInvoicesOf(tx, Number(asked), wanted, todayInGermany()),
    )
  }

  /** What to pay, the one to pay first at the top. */
  @Get('proposal')
  @RequiresPermission('incoming_invoice.read')
  proposal(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.readingTenant(identity, (tx) => paymentProposal(tx, todayInGermany()))
  }

  /**
   * What the form starts from: the accounts of the business and, with
   * `?received=`, the values of an e-invoice (#337), read from its original.
   * Nothing is entered with that: somebody looks it over first.
   */
  @Get('form')
  @RequiresPermission('incoming_invoice.write')
  async form(
    @CurrentIdentity() identity: RequestIdentity,
    @Query('received') received?: string,
    @Query('mailed') mailed?: string,
  ) {
    const today = todayInGermany()
    const found = await this.database.readingTenant(identity, async (tx) => ({
      form: await incomingInvoiceForm(tx, today),
      received: received === undefined ? null : await receivedInvoice(tx, received),
      supplierId: received === undefined ? null : await supplierOfReceived(tx, received),
    }))

    if (received === undefined) {
      const file =
        mailed === undefined
          ? null
          : await this.database.readingTenant(identity, (tx) => mailboxFileOf(tx, mailed))

      if (mailed !== undefined && file === null) {
        throw new NotFoundException('Diese Datei ist schon erfasst oder weggelegt.')
      }

      return {
        ...found.form,
        suggestion: null,
        mailed:
          file === null ? null : { id: file.id, name: file.name, receivedOn: file.receivedOn },
      }
    }

    if (found.received === null) {
      throw new NotFoundException('Diese E-Rechnung gibt es nicht.')
    }

    const { invoice } = await readOrRefuse(
      await this.files.original(found.received.fileSha256),
      identity.tenantId,
    )
    const { shown, ...values } = suggestionOf(
      invoice,
      // A file may name any day; one no rule reaches back to is refused when it is entered.
      incomingRatesOn(invoice.deliveredOn ?? invoice.periodUntil ?? invoice.issuedOn ?? today) ??
        found.form.rates,
    )

    return {
      ...found.form,
      mailed: null,
      suggestion: {
        ...values,
        particulars: [...shown],
        receivedInvoiceId: found.received.id,
        receivedOn: todayInGermany(found.received.receivedAt),
        sellerName: invoice.seller.name,
        supplierId: found.supplierId,
      },
    }
  }

  @Get(':invoiceId')
  @RequiresPermission('incoming_invoice.read')
  async one(@CurrentIdentity() identity: RequestIdentity, @Param('invoiceId') invoiceId: string) {
    const invoice = await answered(() =>
      this.database.readingTenant(identity, (tx) =>
        incomingInvoice(tx, invoiceId, todayInGermany()),
      ),
    )

    // Whether a paper put to it is checked for viruses, for whoever is about to (#340).
    return { ...invoice, scanned: this.files.scanned }
  }

  @Post()
  @RequiresPermission('incoming_invoice.write')
  enter(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    return answered(() =>
      this.database.forTenant(identity, (tx) =>
        enterIncomingInvoice(tx, identity.tenantId, pick(body, invoiceFields), todayInGermany()),
      ),
    )
  }

  @Put(':invoiceId')
  @RequiresPermission('incoming_invoice.write')
  change(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('invoiceId') invoiceId: string,
    @Body() body: unknown,
  ) {
    return answered(() =>
      this.database.forTenant(identity, (tx) =>
        changeIncomingInvoice(
          tx,
          identity.tenantId,
          invoiceId,
          pick(body, invoiceFields),
          todayInGermany(),
        ),
      ),
    )
  }

  /**
   * Keeps the paper of an invoice with it, a PDF or a picture: the body is the
   * file, its name in `X-File-Name`, and `?version=` the invoice as it was shown.
   */
  @Post(':invoiceId/file')
  @RequiresPermission('incoming_invoice.write')
  @AcceptsBody([fileUploadType], 'Eine Rechnung wird als application/octet-stream geschickt.')
  async attach(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('invoiceId') invoiceId: string,
    @Req() request: Request,
    @Query('version') version?: string,
  ) {
    const { file, blob } = await this.files.take(
      identity,
      request,
      'application/octet-stream',
      ({ mediaType }) => {
        if (!papers.has(mediaType)) {
          throw new UnprocessableEntityException(
            'Zu einer Rechnung gehört ein PDF oder ein Bild. Eine E-Rechnung als XML wird unter „E-Rechnungen“ aufgenommen.',
          )
        }
      },
    )

    return answered(() =>
      this.database.forTenant(identity, (tx) =>
        attachIncomingFile(tx, invoiceId, Number(version), file, () =>
          fileRowFor(tx, identity.tenantId, blob, file.mediaType),
        ),
      ),
    )
  }

  @Get(':invoiceId/file')
  @RequiresPermission('incoming_invoice.read')
  async file(@CurrentIdentity() identity: RequestIdentity, @Param('invoiceId') invoiceId: string) {
    const invoice = await answered(() =>
      this.database.readingTenant(identity, (tx) =>
        incomingInvoice(tx, invoiceId, todayInGermany()),
      ),
    )

    if (invoice.fileSha256 === null || invoice.fileName === null) {
      throw new NotFoundException('Zu dieser Rechnung gibt es keine Datei.')
    }

    const bytes = await this.files.original(invoice.fileSha256)

    return served(bytes, storedMediaType(bytes, 'application/octet-stream'), invoice.fileName)
  }

  @Post(':invoiceId/approval')
  @HttpCode(200)
  @RequiresPermission('incoming_invoice.approve')
  approve(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('invoiceId') invoiceId: string,
    @Body() body: unknown,
  ) {
    return answered(() =>
      this.database.forTenant(identity, (tx) =>
        approveIncomingInvoice(tx, identity, invoiceId, pick(body, ['version']), todayInGermany()),
      ),
    )
  }

  @Post(':invoiceId/rejection')
  @HttpCode(200)
  @RequiresPermission('incoming_invoice.approve')
  reject(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('invoiceId') invoiceId: string,
    @Body() body: unknown,
  ) {
    return answered(() =>
      this.database.forTenant(identity, (tx) =>
        rejectIncomingInvoice(tx, identity, invoiceId, pick(body, ['version', 'reason'])),
      ),
    )
  }

  @Post(':invoiceId/cancellation')
  @HttpCode(200)
  @RequiresPermission('incoming_invoice.approve')
  cancel(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('invoiceId') invoiceId: string,
    @Body() body: unknown,
  ) {
    return answered(() =>
      this.database.forTenant(identity, (tx) =>
        cancelIncomingInvoice(tx, identity.tenantId, invoiceId, pick(body, ['version', 'reason'])),
      ),
    )
  }

  @Post(':invoiceId/payments')
  @RequiresPermission('payment.write')
  pay(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('invoiceId') invoiceId: string,
    @Body() body: unknown,
  ) {
    const { from, approve, ...payment } = pick(body, [
      'version',
      'paidOn',
      'amountCents',
      'discountCents',
      'from',
      'approve',
    ])

    // Let through and paid at a counter in one step (#1324): both rights, then.
    if (approve === true && !isAllowed(identity, 'incoming_invoice.approve')) {
      throw new ForbiddenException(missingPermission('incoming_invoice.approve'))
    }

    if ((from ?? 'bank') !== 'bank' && from !== 'cash') {
      throw new UnprocessableEntityException('Bezahlt wird über die Bank oder aus der Kasse.')
    }

    return answered(() =>
      this.database.forTenant(identity, (tx) =>
        from === 'cash'
          ? payIncomingInvoiceInCash(
              tx,
              identity,
              invoiceId,
              payment,
              todayInGermany(),
              approve === true,
            )
          : payIncomingInvoice(tx, identity.tenantId, invoiceId, payment, todayInGermany()),
      ),
    )
  }

  @Post(':invoiceId/payments/:paymentId/cancellation')
  @HttpCode(200)
  @RequiresPermission('payment.write')
  cancelPayment(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('invoiceId') invoiceId: string,
    @Param('paymentId') paymentId: string,
  ) {
    return answered(() =>
      this.database.forTenant(identity, (tx) =>
        cancelIncomingPayment(tx, identity, invoiceId, paymentId),
      ),
    )
  }
}
