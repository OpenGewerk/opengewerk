import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common'
import { Database, isUuid, storedMediaType } from '@opengewerk/platform-server'
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm'

import { mailboxFiles, receivedInvoices } from '../database/schema/index.js'
import { MailboxRefused, MailboxUnreachable } from '../mailbox/client.js'
import {
  INVOICE_MAILBOX,
  type InvoiceMailboxContext,
  InvoiceMailboxes,
  type MailboxPass,
} from '../mailbox/mailbox.js'
import {
  connectionToTry,
  keepMailbox,
  mailboxInput,
  MailboxInvalid,
  MailboxSavedMeanwhile,
  mailboxRow,
  mailboxView,
  removeMailbox,
} from '../mailbox/settings.js'
import { holdMailboxFile } from '../purchase/incoming-invoices.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'
import { IncomingFiles, served } from './incoming-file.js'

/**
 * How often a business may try settings within ten minutes, as with its mail
 * server (GHSA-5664-h6fc-v729). Reading the mailbox that is kept is not
 * counted: it goes to the one server that took the login, one pass at a time.
 */
const triesAllowed = 30
const triesWithinMs = 10 * 60_000

async function said<Result>(work: () => Promise<Result> | Result): Promise<Result> {
  try {
    return await work()
  } catch (error) {
    throw error instanceof MailboxInvalid ? new BadRequestException(error.message) : error
  }
}

/**
 * The mailbox a business has its invoices sent to (#339), behind the rights
 * of its mail settings: the login opens a mailbox. The password goes one way,
 * no route hands it back.
 */
@Controller('settings/invoice-mailbox')
export class InvoiceMailboxController {
  private readonly tries = new Map<string, number[]>()

  constructor(
    private readonly database: Database,
    private readonly mailboxes: InvoiceMailboxes,
    @Inject(INVOICE_MAILBOX) private readonly context: InvoiceMailboxContext | null,
  ) {}

  @Get()
  @RequiresPermission('mail.read')
  async read(@CurrentIdentity() identity: RequestIdentity) {
    const { key } = this.ready()

    return {
      mailbox: await this.database.forTenant(identity, (tx) =>
        mailboxView(tx, identity.tenantId, key),
      ),
      lookedAt: this.mailboxes.lastLookedAt(identity.tenantId)?.toISOString() ?? null,
    }
  }

  /** Saves the settings the mail server took, and refuses the others with its reason. */
  @Put()
  @HttpCode(204)
  @RequiresPermission('mail.write')
  async save(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown): Promise<void> {
    const { key, open } = this.ready()
    const wanted = await said(() => mailboxInput(body))
    const { connection, before } = await said(() =>
      this.database.forTenant(identity, (tx) =>
        connectionToTry(tx, identity.tenantId, key, wanted),
      ),
    )

    this.tryAllowed(identity)

    let opened: { readonly uidValidity: string; readonly uidNext: number }

    try {
      const session = await open(connection)

      opened = { uidValidity: session.uidValidity, uidNext: session.uidNext }
      await session.close()
    } catch (error) {
      if (error instanceof MailboxRefused || error instanceof MailboxUnreachable) {
        throw new UnprocessableEntityException(`Nicht gespeichert. ${error.message}`)
      }

      throw error
    }

    try {
      await this.database.forTenant(identity, (tx) =>
        keepMailbox(tx, identity.tenantId, key, wanted, opened, before),
      )
    } catch (error) {
      if (error instanceof MailboxSavedMeanwhile) {
        throw new ConflictException(error.message)
      }

      throw error
    }
  }

  @Delete()
  @HttpCode(204)
  @RequiresPermission('mail.write')
  async remove(@CurrentIdentity() identity: RequestIdentity): Promise<void> {
    if (!(await this.database.forTenant(identity, (tx) => removeMailbox(tx, identity.tenantId)))) {
      throw new NotFoundException('Es ist kein Rechnungspostfach eingerichtet.')
    }
  }

  /** Reads the mailbox now and not in five minutes, and says after a while that it still does. */
  @Post('pass')
  @HttpCode(200)
  @RequiresPermission('incoming_invoice.write')
  pass(@CurrentIdentity() identity: RequestIdentity): Promise<MailboxPass> {
    this.ready()

    return this.mailboxes.passFor(identity.tenantId)
  }

  private ready(): InvoiceMailboxContext {
    if (this.context === null) {
      throw new ServiceUnavailableException(
        'Diese Instanz holt keine E-Mails ab, sie ist geschlossen oder ohne Versand gestartet.',
      )
    }

    return this.context
  }

  private tryAllowed(identity: RequestIdentity): void {
    const now = Date.now()
    const recent = (this.tries.get(identity.tenantId) ?? []).filter(
      (at) => now - at < triesWithinMs,
    )

    if (recent.length >= triesAllowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: `Das Postfach wurde in den letzten zehn Minuten ${String(triesAllowed)}-mal geöffnet. In ein paar Minuten geht es wieder.`,
          error: 'Too Many Requests',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      )
    }

    this.tries.set(identity.tenantId, [...recent, now])
  }
}

/** How many are listed: the files that wait before what is only told, and of each the newest first. */
export const filesShown = 200

/** What came by mail and waits for somebody (#339), for whoever takes invoices in. */
@Controller('mailbox-files')
export class MailboxFilesController {
  constructor(
    private readonly database: Database,
    private readonly files: IncomingFiles,
    private readonly mailboxes: InvoiceMailboxes,
  ) {}

  @Get()
  @RequiresPermission('incoming_invoice.read')
  list(@CurrentIdentity() identity: RequestIdentity) {
    // Before the files: a pass that ends in between may have brought one more,
    // and whoever looks on asks once again.
    const reading = this.mailboxes.reads(identity.tenantId)

    return this.database.readingTenant(identity, async (tx) => {
      const row = await mailboxRow(tx)
      const files = await tx
        .select({
          id: mailboxFiles.id,
          fileName: mailboxFiles.fileName,
          problem: mailboxFiles.problem,
          sender: mailboxFiles.sender,
          subject: mailboxFiles.subject,
          receivedOn: mailboxFiles.receivedOn,
          receivedInvoiceId: mailboxFiles.receivedInvoiceId,
          invoiceNumber: receivedInvoices.number,
        })
        .from(mailboxFiles)
        .leftJoin(receivedInvoices, eq(receivedInvoices.id, mailboxFiles.receivedInvoiceId))
        .orderBy(
          isNotNull(mailboxFiles.problem),
          desc(mailboxFiles.createdAt),
          desc(mailboxFiles.id),
        )
        .limit(filesShown + 1)

      return {
        // Whether there is a mailbox, what is wrong with it, and whether it is being read.
        mailbox:
          row === null
            ? null
            : {
                problem: row.problem,
                stopped: row.stopped,
                reading,
              },
        files: files.slice(0, filesShown),
        more: files.length > filesShown,
      }
    })
  }

  /** The file itself, as it came. */
  @Get(':id/file')
  @RequiresPermission('incoming_invoice.read')
  async file(@CurrentIdentity() identity: RequestIdentity, @Param('id') id: string) {
    const [row] = isUuid(id)
      ? await this.database.readingTenant(identity, (tx) =>
          tx
            .select()
            .from(mailboxFiles)
            .where(eq(mailboxFiles.id, id as never)),
        )
      : []

    if (row === undefined || row.fileSha256 === null) {
      throw new NotFoundException('Diese Datei gibt es nicht mehr.')
    }

    const bytes = await this.files.original(row.fileSha256)

    return served(bytes, storedMediaType(bytes, 'application/octet-stream'), row.fileName)
  }

  /**
   * Puts away what was only told (#1502), of those somebody saw: what came
   * since stays, and so does a file that waits, whatever is asked.
   */
  @Post('notices/put-away')
  @HttpCode(204)
  @RequiresPermission('incoming_invoice.write')
  async putNoticesAway(
    @CurrentIdentity() identity: RequestIdentity,
    @Body() body: unknown,
  ): Promise<void> {
    const ids = (body as { ids?: unknown } | null)?.ids

    if (!Array.isArray(ids) || ids.length === 0 || ids.length > filesShown || !ids.every(isUuid)) {
      throw new BadRequestException(
        `Es braucht die Kennungen von einem bis ${String(filesShown)} Hinweisen.`,
      )
    }

    await this.database.forTenant(identity, (tx) =>
      tx
        .delete(mailboxFiles)
        .where(and(inArray(mailboxFiles.id, ids as never[]), isNotNull(mailboxFiles.problem))),
    )
  }

  /** Puts a file away that is no invoice. It goes for good. */
  @Delete(':id')
  @HttpCode(204)
  @RequiresPermission('incoming_invoice.write')
  async putAway(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
  ): Promise<void> {
    const gone = isUuid(id)
      ? await this.database.forTenant(identity, async (tx) => {
          await holdMailboxFile(tx, id)

          return tx
            .delete(mailboxFiles)
            .where(eq(mailboxFiles.id, id as never))
            .returning({ id: mailboxFiles.id })
        })
      : []

    if (gone.length === 0) {
      throw new ConflictException('Diese Datei ist schon erfasst oder weggelegt.')
    }
  }
}
