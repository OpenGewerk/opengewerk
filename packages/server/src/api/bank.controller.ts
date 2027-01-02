import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UnprocessableEntityException,
} from '@nestjs/common'
import { isAllowed, missingPermission } from '@opengewerk/domain'
import {
  AcceptsBody,
  Database,
  fileRowFor,
  fileUploadType,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import type { Request } from 'express'

import {
  BankRefused,
  bankView,
  bookOnAccount,
  bookPayables,
  bookReceivables,
  keepStatements,
  linkRecorded,
  removeRule,
  renameAccount,
  setIgnored,
  unlink,
} from '../bank/bank.js'
import { BankFetches } from '../bank/fetching/fetch.js'
import { readStatements, UnreadableStatement } from '../bank/read-camt.js'
import { PaymentRefused } from '../payments/payments.js'
import { IncomingInvoiceChanged, IncomingInvoiceRefused } from '../purchase/incoming-invoices.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'
import { IncomingFiles } from './incoming-file.js'

type Values = Readonly<Record<string, unknown>>

/** A role of the business may have the journal alone: then no invoice is paid here either. */
function paysInvoices(identity: RequestIdentity): void {
  if (!isAllowed(identity, 'payment.write')) {
    throw new ForbiddenException(missingPermission('payment.write'))
  }
}

/**
 * The bank account of the business (#333): statements read in, and each
 * transaction booked by a person, from a proposal or by hand. Behind the
 * rights of the journal, which the owner and the bookkeeping have: a
 * statement shows everything the business earns and pays. What pays an
 * invoice needs the right to record payments too, as at the invoice itself.
 */
@Controller('bank')
export class BankController {
  constructor(
    private readonly database: Database,
    private readonly files: IncomingFiles,
    /** There only where the module was handed what fetching from a bank takes (#1461). */
    @Optional() private readonly fetches?: BankFetches,
  ) {}

  @Get()
  @RequiresPermission('journal.read')
  async list(
    @CurrentIdentity() identity: RequestIdentity,
    @Query('show') show?: string,
    @Query('page') page = '0',
  ) {
    if (!/^\d{1,5}$/.test(page)) {
      throw new BadRequestException('Diese Seite der Liste gibt es nicht.')
    }

    // How the last fetch ended may still have to be written, and the page only reads. Where the
    // database does not take it now either, the page says what stands there.
    await this.fetches?.writeEnd(identity.tenantId).catch(() => undefined)

    const [view, fetching] = await this.database.readingTenant(identity, async (tx) => [
      await bankView(tx, { open: show !== 'all', page: Number(page) }, todayInGermany(), {
        book: isAllowed(identity, 'journal.write'),
        payInvoices: isAllowed(identity, 'payment.write'),
        readCustomers: isAllowed(identity, 'payment.read'),
        readSuppliers: isAllowed(identity, 'incoming_invoice.read'),
      }),
      (await this.fetches?.view(tx)) ?? null,
    ])

    // Whether a statement is checked for viruses (#340), as with the invoices that come in.
    // How fetching stands is said only where there is an access to fetch over (#1461).
    return { ...view, scanned: this.files.scanned, ...(fetching === null ? {} : { fetching }) }
  }

  /** Takes a statement in: the body is the file itself, its name in `X-File-Name`. */
  @Post('statements')
  @RequiresPermission('journal.write')
  @AcceptsBody([fileUploadType], 'Ein Kontoauszug wird als application/octet-stream geschickt.')
  async receive(@CurrentIdentity() identity: RequestIdentity, @Req() request: Request) {
    const { file, blob, accepted } = await this.files.take(
      identity,
      request,
      'application/xml',
      ({ bytes }) => {
        try {
          return readStatements(bytes)
        } catch (error) {
          if (error instanceof UnreadableStatement) {
            throw new UnprocessableEntityException(error.message)
          }

          throw error
        }
      },
    )

    return this.database.forTenant(identity, async (tx) => {
      await fileRowFor(tx, identity.tenantId, blob, file.mediaType)

      return keepStatements(tx, identity.tenantId, file, accepted)
    })
  }

  @Post('transactions/:id/receivables')
  @HttpCode(204)
  @RequiresPermission('journal.write')
  receivables(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: Values | undefined,
  ) {
    paysInvoices(identity)

    return this.change(identity, (tx) =>
      bookReceivables(tx, identity.tenantId, id, body ?? {}, todayInGermany()),
    )
  }

  @Post('transactions/:id/payables')
  @HttpCode(204)
  @RequiresPermission('journal.write')
  payables(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: Values | undefined,
  ) {
    paysInvoices(identity)

    return this.change(identity, (tx) =>
      bookPayables(tx, identity.tenantId, id, body ?? {}, todayInGermany()),
    )
  }

  @Post('transactions/:id/booking')
  @HttpCode(204)
  @RequiresPermission('journal.write')
  booking(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: Values | undefined,
  ) {
    return this.change(identity, (tx) => bookOnAccount(tx, identity.tenantId, id, body ?? {}))
  }

  @Post('transactions/:id/links')
  @HttpCode(204)
  @RequiresPermission('journal.write')
  recorded(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: Values | undefined,
  ) {
    return this.change(identity, (tx) =>
      linkRecorded(tx, identity.tenantId, id, body ?? {}, todayInGermany()),
    )
  }

  @Delete('transactions/:id/links/:linkId')
  @HttpCode(204)
  @RequiresPermission('journal.write')
  letGo(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Param('linkId') linkId: string,
  ) {
    return this.change(identity, (tx) => unlink(tx, identity.tenantId, id, linkId))
  }

  @Put('transactions/:id/ignored')
  @HttpCode(204)
  @RequiresPermission('journal.write')
  ignore(@CurrentIdentity() identity: RequestIdentity, @Param('id') id: string) {
    return this.change(identity, (tx) => setIgnored(tx, id, true))
  }

  @Delete('transactions/:id/ignored')
  @HttpCode(204)
  @RequiresPermission('journal.write')
  reopen(@CurrentIdentity() identity: RequestIdentity, @Param('id') id: string) {
    return this.change(identity, (tx) => setIgnored(tx, id, false))
  }

  @Patch('accounts/:id')
  @HttpCode(204)
  @RequiresPermission('journal.write')
  rename(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: Values | undefined,
  ) {
    return this.change(identity, (tx) => renameAccount(tx, id, body?.['name']))
  }

  @Delete('rules/:id')
  @HttpCode(204)
  @RequiresPermission('journal.write')
  forget(@CurrentIdentity() identity: RequestIdentity, @Param('id') id: string) {
    return this.change(identity, (tx) => removeRule(tx, identity.tenantId, id))
  }

  private async change(
    identity: RequestIdentity,
    work: (tx: TenantTransaction) => Promise<void>,
  ): Promise<void> {
    try {
      await this.database.forTenant(identity, work)
    } catch (error) {
      if (
        error instanceof BankRefused ||
        error instanceof PaymentRefused ||
        error instanceof IncomingInvoiceRefused ||
        error instanceof IncomingInvoiceChanged
      ) {
        throw new UnprocessableEntityException(error.message)
      }

      throw error
    }
  }
}
