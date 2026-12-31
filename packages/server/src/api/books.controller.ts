import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UnprocessableEntityException,
} from '@nestjs/common'
import { Database, encodedFileName, listColleagues } from '@opengewerk/platform-server'
import type { Response } from 'express'

import { accessLogOf } from '../books/access-log.js'
import {
  answer,
  ask,
  bookDocument,
  bookDocuments,
  BooksRefused,
  closeInquiry,
  inquiriesOf,
} from '../books/books.js'
import { RequiresPermission } from './authorization.js'
import { DocumentFiles } from './document-files.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/** A refusal of the books as the answer of a route. */
async function answered<Result>(work: () => Promise<Result>): Promise<Result> {
  try {
    return await work()
  } catch (error) {
    throw error instanceof BooksRefused ? new UnprocessableEntityException(error.message) : error
  }
}

function pageOf(page: string): number {
  if (!/^\d{1,5}$/.test(page)) {
    throw new BadRequestException('Diese Seite der Liste gibt es nicht.')
  }

  return Number(page)
}

/** The names of whoever wrote, which the instance keeps and not the business. */
async function namesOf(database: Database, identity: RequestIdentity) {
  const colleagues = await listColleagues(database, identity)

  return (userId: string) =>
    colleagues.find((each) => each.userId === userId)?.name ?? 'Jemand ohne Zugang zum Betrieb'
}

/**
 * The documents the books are made of (#326), for whoever reads the journal:
 * issued invoices alone, and each as it was issued. The tax adviser has no
 * other way to them, and no draft is among them.
 */
@Controller('books')
export class BooksController {
  constructor(
    private readonly database: Database,
    private readonly files: DocumentFiles,
  ) {}

  @Get('documents')
  @RequiresPermission('journal.read')
  list(@CurrentIdentity() identity: RequestIdentity, @Query('page') page = '0') {
    const wanted = pageOf(page)

    return this.database.readingTenant(identity, (tx) => bookDocuments(tx, wanted))
  }

  @Get('documents/:id')
  @RequiresPermission('journal.read')
  async one(@CurrentIdentity() identity: RequestIdentity, @Param('id') id: string) {
    const found = await this.database.readingTenant(identity, (tx) => bookDocument(tx, id))

    if (found === null) {
      throw new NotFoundException('Diesen Beleg gibt es nicht.')
    }

    return found
  }

  @Get('documents/:id/pdf')
  @RequiresPermission('journal.read')
  pdf(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return this.file(identity, id, 'pdf', response)
  }

  @Get('documents/:id/xrechnung')
  @RequiresPermission('journal.read')
  xrechnung(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return this.file(identity, id, 'xrechnung', response)
  }

  private async file(
    identity: RequestIdentity,
    id: string,
    purpose: 'pdf' | 'xrechnung',
    response: Response,
  ): Promise<StreamableFile> {
    // A quote or a report has a number as well, and is none of the books.
    const found = await this.database.readingTenant(identity, (tx) => bookDocument(tx, id))

    if (found === null) {
      throw new NotFoundException('Diesen Beleg gibt es nicht.')
    }

    if (found.restricted) {
      throw new UnprocessableEntityException(
        'Der Kunde dieses Belegs ist nach einer Löschanfrage gesperrt. Der Beleg wird aufbewahrt und nicht mehr gezeigt.',
      )
    }

    const file = await this.files.issued(identity, id, purpose)
    const name = `${file.heading} ${file.number}`.replaceAll(/[\\/:*?"<>|]+/g, '-')
    const ending = purpose === 'pdf' ? 'pdf' : 'xml'

    response.setHeader('Cache-Control', 'no-store')

    return new StreamableFile(Buffer.from(file.bytes), {
      type: purpose === 'pdf' ? 'application/pdf' : 'application/xml; charset=utf-8',
      disposition: `${purpose === 'pdf' ? 'inline' : 'attachment'}; filename="Beleg.${ending}"; filename*=UTF-8''${encodedFileName(`${name}.${ending}`)}`,
      length: file.bytes.byteLength,
    })
  }
}

/** The questions about the documents of the books (#326), and their answers. */
@Controller('inquiries')
export class InquiriesController {
  constructor(private readonly database: Database) {}

  @Get()
  @RequiresPermission('inquiry.write')
  async list(
    @CurrentIdentity() identity: RequestIdentity,
    @Query('about') about?: string,
    @Query('show') show?: string,
  ) {
    const found = await this.database.readingTenant(identity, (tx) =>
      inquiriesOf(tx, identity, { subjectId: about, all: show === 'all' || about !== undefined }),
    )
    const name = found.length === 0 ? () => '' : await namesOf(this.database, identity)

    return found.map(({ askedBy, answers, ...each }) => ({
      ...each,
      askedBy: name(askedBy),
      answers: answers.map(({ writtenBy, ...written }) => ({
        ...written,
        writtenBy: name(writtenBy),
      })),
    }))
  }

  @Post()
  @RequiresPermission('inquiry.write')
  ask(
    @CurrentIdentity() identity: RequestIdentity,
    @Body() body: Readonly<Record<string, unknown>> | undefined,
  ) {
    return answered(() => this.database.forTenant(identity, (tx) => ask(tx, identity, body ?? {})))
  }

  @Post(':id/answers')
  @HttpCode(204)
  @RequiresPermission('inquiry.write')
  async answer(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: Readonly<Record<string, unknown>> | undefined,
  ): Promise<void> {
    await answered(() =>
      this.database.forTenant(identity, (tx) => answer(tx, identity, id, body?.['body'])),
    )
  }

  @Put(':id/closed')
  @HttpCode(204)
  @RequiresPermission('inquiry.write')
  async close(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
  ): Promise<void> {
    await answered(() => this.database.forTenant(identity, (tx) => closeInquiry(tx, identity, id)))
  }
}

/** What somebody from outside was shown (#326), for the owner. */
@Controller('access-log')
export class AccessLogController {
  constructor(private readonly database: Database) {}

  @Get()
  @RequiresPermission('audit.read')
  async list(@CurrentIdentity() identity: RequestIdentity, @Query('page') page = '0') {
    const wanted = pageOf(page)
    const { entries, more } = await this.database.readingTenant(identity, (tx) =>
      accessLogOf(tx, wanted),
    )
    const name = entries.length === 0 ? () => '' : await namesOf(this.database, identity)

    return {
      more,
      entries: entries.map(({ entry, firm }) => ({
        id: entry.id,
        // A firm names whoever asked by a number of its own (#351).
        who:
          entry.userId !== null
            ? name(entry.userId)
            : entry.userReference === null
              ? (firm ?? '')
              : `${firm ?? ''}, Kennung ${entry.userReference}`,
        at: entry.occurredAt.toISOString(),
        method: entry.method,
        path: entry.path,
        statusCode: entry.statusCode,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
      })),
    }
  }
}
