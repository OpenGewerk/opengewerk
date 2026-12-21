import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common'
import { Database, pick } from '@opengewerk/platform-server'

import {
  cashBookOf,
  cashNoteInvoices,
  CashBookRefused,
  removeCashNote,
  reverseCashEntry,
  takeCashNote,
  writeCashEntry,
} from '../cash-book/cash-book.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

async function refusedAsAnswer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof CashBookRefused) {
      throw new UnprocessableEntityException(error.message)
    }

    throw error
  }
}

/**
 * The cash book of #336: read and written in the office, under the rights of
 * the payments, since an invoice paid in cash is a payment.
 */
@Controller('cash-book')
export class CashBookController {
  constructor(private readonly database: Database) {}

  /** A month (`?month=2026-10`), the current one without it. */
  @Get()
  @RequiresPermission('payment.read')
  month(@CurrentIdentity() identity: RequestIdentity, @Query('month') month?: string) {
    const today = todayInGermany()

    return refusedAsAnswer(() =>
      // One moment for all of it: the lines and the notes still out, read
      // apart, would otherwise count money handed over between them twice or
      // not at all.
      this.database.readingTenant(identity, (tx) =>
        cashBookOf(tx, month ?? today.slice(0, 7), today),
      ),
    )
  }

  @Post()
  @RequiresPermission('payment.write')
  write(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const input = pick(body, [
      'kind',
      'on',
      'amountCents',
      'text',
      'tax',
      'documentId',
      'customerId',
      'key',
    ])

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, (tx) =>
        writeCashEntry(
          tx,
          identity.tenantId,
          {
            kind: input['kind'],
            on: input['on'],
            amountCents: input['amountCents'],
            text: input['text'] ?? '',
            tax: input['tax'],
            documentId: input['documentId'],
            customerId: input['customerId'],
            key: input['key'],
          },
          todayInGermany(),
        ),
      ),
    )
  }

  /** Cancels a line with a line of its own, today. */
  @Post(':entryId/reversal')
  @RequiresPermission('payment.write')
  reverse(@CurrentIdentity() identity: RequestIdentity, @Param('entryId') entryId: string) {
    return refusedAsAnswer(() =>
      this.database.forTenant(identity, (tx) =>
        reverseCashEntry(tx, identity.tenantId, entryId, todayInGermany(), identity.userId),
      ),
    )
  }
}

/**
 * The notes of cash from the site (#336): taken by the office into the cash
 * book, removed by their author with a connection.
 */
@Controller('cash-notes')
export class CashNotesController {
  constructor(private readonly database: Database) {}

  /**
   * The open invoices the money of a note can go onto (#1289), also those of
   * a customer restricted on a request for deletion: only for whoever takes it.
   */
  @Get(':noteId/invoices')
  @RequiresPermission('payment.write')
  invoices(@CurrentIdentity() identity: RequestIdentity, @Param('noteId') noteId: string) {
    return refusedAsAnswer(() =>
      // One moment for all of it: the note found open and the invoices named
      // with it come from the same state of the database.
      this.database.readingTenant(identity, (tx) => cashNoteInvoices(tx, noteId, todayInGermany())),
    )
  }

  @Post(':noteId/taking')
  @RequiresPermission('payment.write')
  take(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('noteId') noteId: string,
    @Body() body: unknown,
  ) {
    const input = pick(body, ['documentId', 'on', 'version'])

    return refusedAsAnswer(() =>
      this.database.forTenant(identity, (tx) =>
        takeCashNote(
          tx,
          identity.tenantId,
          noteId,
          {
            documentId: input['documentId'] ?? null,
            on: input['on'],
            version: input['version'],
          },
          todayInGermany(),
        ),
      ),
    )
  }

  /** Removed by whoever noted it, while the office has not taken the money. */
  @Delete(':noteId')
  @HttpCode(204)
  @RequiresPermission('job.progress')
  async remove(@CurrentIdentity() identity: RequestIdentity, @Param('noteId') noteId: string) {
    await refusedAsAnswer(() =>
      this.database.forTenant(identity, (tx) => removeCashNote(tx, noteId, identity.userId)),
    )
  }
}
