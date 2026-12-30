import { Readable } from 'node:stream'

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
import { auditTable, berlinClock, taxAuditFindLength } from '@opengewerk/domain'
import { Database, encodedFileName } from '@opengewerk/platform-server'
import type { Response } from 'express'

import { dosMoment, zipPieces } from '../privacy/zip.js'
import { auditRows } from '../tax-audit/tables.js'
import {
  auditFiles,
  auditPage,
  closeAudit,
  noteExport,
  openAudits,
  setUpAudit,
  TaxAuditRefused,
  taxAuditsOf,
} from '../tax-audit/tax-audits.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

async function answered<Result>(work: () => Promise<Result>): Promise<Result> {
  try {
    return await work()
  } catch (error) {
    throw error instanceof TaxAuditRefused ? new UnprocessableEntityException(error.message) : error
  }
}

/** The tax audits of the business (#345): set up, handed over and ended by whoever keeps the books. */
@Controller('tax-audits')
export class TaxAuditsController {
  constructor(private readonly database: Database) {}

  @Get()
  @RequiresPermission('tax_audit.manage')
  list(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.readingTenant(identity, (tx) => taxAuditsOf(tx))
  }

  @Post()
  @RequiresPermission('tax_audit.manage')
  setUp(
    @CurrentIdentity() identity: RequestIdentity,
    @Body() body: Readonly<Record<string, unknown>> | undefined,
  ) {
    return answered(() =>
      this.database.forTenant(identity, (tx) =>
        setUpAudit(tx, identity, body ?? {}, todayInGermany()),
      ),
    )
  }

  @Put(':id/closed')
  @HttpCode(204)
  @RequiresPermission('tax_audit.manage')
  async close(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
  ): Promise<void> {
    await answered(() => this.database.forTenant(identity, (tx) => closeAudit(tx, id)))
  }

  /** The files handed over (Z3), as one ZIP. `POST`, for it is noted at the audit. */
  @Post(':id/files')
  @RequiresPermission('tax_audit.manage')
  async files(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const now = new Date()
    const clock = berlinClock(now)
    const { audit, entries } = await answered(() =>
      this.database.readingTenant(identity, (tx) =>
        auditFiles(tx, identity.tenantId, id, clock.day),
      ),
    )

    await this.database.forTenant(identity, (tx) => noteExport(tx, identity.userId, id))

    response.setHeader('Cache-Control', 'no-store')

    return new StreamableFile(
      Readable.from(
        zipPieces(
          entries,
          dosMoment({
            year: Number(clock.day.slice(0, 4)),
            month: Number(clock.day.slice(5, 7)),
            day: Number(clock.day.slice(8, 10)),
            hour: Math.floor(clock.minute / 60),
            minute: clock.minute % 60,
            second: now.getUTCSeconds(),
          }),
        ),
      ),
      {
        type: 'application/zip',
        disposition: `attachment; filename="Betriebspruefung.zip"; filename*=UTF-8''${encodedFileName(`Betriebsprüfung ${audit.from} bis ${audit.until}.zip`)}`,
      },
    )
  }
}

/** What the auditor reads in the application itself (Z1): the same tables, of an open audit alone. */
@Controller('tax-audit-data')
export class TaxAuditDataController {
  constructor(private readonly database: Database) {}

  @Get()
  @RequiresPermission('tax_audit.read')
  async open(@CurrentIdentity() identity: RequestIdentity) {
    const audits = await this.database.readingTenant(identity, (tx) =>
      openAudits(tx, todayInGermany()),
    )

    return audits.map(({ id, from, until, openUntil }) => ({ id, from, until, openUntil }))
  }

  @Get(':id/:table')
  @RequiresPermission('tax_audit.read')
  async table(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Param('table') key: string,
    @Query('find') find = '',
    @Query('sort') sort?: string,
    @Query('down') down?: string,
    @Query('page') page = '0',
  ) {
    const table = auditTable(key)

    if (table === undefined) {
      throw new NotFoundException('Diese Tabelle gibt es nicht.')
    }

    if (!/^\d{1,5}$/.test(page)) {
      throw new BadRequestException('Diese Seite der Tabelle gibt es nicht.')
    }

    if (typeof find !== 'string' || find.length > taxAuditFindLength) {
      throw new BadRequestException(
        `Gesucht wird nach einem Text mit höchstens ${String(taxAuditFindLength)} Zeichen.`,
      )
    }

    return this.database.readingTenant(identity, async (tx) => {
      const audit = (await openAudits(tx, todayInGermany())).find((each) => each.id === id)

      if (audit === undefined) {
        throw new NotFoundException('Diese Prüfung ist nicht offen.')
      }

      return auditPage(table, await auditRows(tx, table.key, audit), {
        find,
        sort: typeof sort === 'string' ? sort : null,
        down: down === '1',
        page: Number(page),
      })
    })
  }
}
