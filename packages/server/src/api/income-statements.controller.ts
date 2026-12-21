import {
  BadGatewayException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Res,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common'
import {
  Database,
  encodedFileName,
  RENDERER,
  type Renderer,
  RendererUnavailableError,
} from '@opengewerk/platform-server'
import { eq } from 'drizzle-orm'
import type { Response } from 'express'

import { tenants } from '../database/schema/index.js'
import { statementPrintJob } from '../forms/income-statement-print.js'
import { incomeStatementIn } from '../income-statement/income-statements.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

const missing = 'Für dieses Jahr gibt es keine Einnahmenüberschussrechnung.'

function yearOf(key: string): number {
  if (!/^20\d{2}$/.test(key)) {
    throw new NotFoundException(missing)
  }

  return Number(key)
}

/** The profit of a year as receipts less expenses (EÜR, #341), for whoever reads the journal, and as a PDF. */
@Controller('income-statements')
export class IncomeStatementsController {
  constructor(
    private readonly database: Database,
    @Inject(RENDERER) private readonly render: Renderer,
  ) {}

  @Get(':year')
  @RequiresPermission('journal.read')
  of(@CurrentIdentity() identity: RequestIdentity, @Param('year') key: string) {
    const year = yearOf(key)

    return this.database.readingTenant(identity, (tx) => incomeStatementIn(tx, year))
  }

  @Get(':year/pdf')
  @RequiresPermission('journal.read')
  async print(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('year') key: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const year = yearOf(key)
    const { found, business } = await this.database.readingTenant(identity, async (tx) => ({
      found: await incomeStatementIn(tx, year),
      business:
        (
          await tx
            .select({ name: tenants.name })
            .from(tenants)
            .where(eq(tenants.id, identity.tenantId))
        )[0]?.name ?? '',
    }))

    if (found.statement === null) {
      throw new NotFoundException(missing)
    }

    let bytes: Uint8Array

    try {
      bytes = await this.render(statementPrintJob(found, business, todayInGermany()), identity)
    } catch (error) {
      if (error instanceof RendererUnavailableError) {
        throw new ServiceUnavailableException(error.message)
      }

      throw new BadGatewayException(error instanceof Error ? error.message : String(error))
    }

    response.setHeader('Cache-Control', 'no-store')

    return new StreamableFile(Buffer.from(bytes), {
      type: 'application/pdf',
      disposition: `inline; filename="EUER.pdf"; filename*=UTF-8''${encodedFileName(`EÜR ${key}.pdf`)}`,
      length: bytes.byteLength,
    })
  }
}
