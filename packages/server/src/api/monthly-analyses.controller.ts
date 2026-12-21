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
import type { JournalPeriod } from '@opengewerk/domain'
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
import { analysisPrintJob } from '../forms/monthly-analysis-print.js'
import { monthlyAnalysisIn } from '../income-statement/monthly-analyses.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

function monthFrom(key: string): JournalPeriod {
  const match = /^(20\d{2})-(0[1-9]|1[0-2])$/.exec(key)

  // The year before is shown as well, and the charts begin with 2024.
  if (match === null || Number(match[1]) < 2024) {
    throw new NotFoundException('Für diesen Monat gibt es keine BWA.')
  }

  return { year: Number(match[1]), month: Number(match[2]) }
}

/** The monthly business analysis (BWA, #343), for whoever reads the journal, and as a PDF for the bank. */
@Controller('monthly-analyses')
export class MonthlyAnalysesController {
  constructor(
    private readonly database: Database,
    @Inject(RENDERER) private readonly render: Renderer,
  ) {}

  @Get(':month')
  @RequiresPermission('journal.read')
  of(@CurrentIdentity() identity: RequestIdentity, @Param('month') key: string) {
    const month = monthFrom(key)

    return this.database.readingTenant(identity, (tx) => monthlyAnalysisIn(tx, month))
  }

  @Get(':month/pdf')
  @RequiresPermission('journal.read')
  async print(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('month') key: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const month = monthFrom(key)
    const { analysis, business } = await this.database.readingTenant(identity, async (tx) => ({
      analysis: await monthlyAnalysisIn(tx, month),
      business:
        (
          await tx
            .select({ name: tenants.name })
            .from(tenants)
            .where(eq(tenants.id, identity.tenantId))
        )[0]?.name ?? '',
    }))

    if (analysis.chart === null) {
      throw new NotFoundException('Ohne Kontenrahmen gibt es keine BWA.')
    }

    let bytes: Uint8Array

    try {
      bytes = await this.render(analysisPrintJob(analysis, business, todayInGermany()), identity)
    } catch (error) {
      if (error instanceof RendererUnavailableError) {
        throw new ServiceUnavailableException(error.message)
      }

      throw new BadGatewayException(error instanceof Error ? error.message : String(error))
    }

    response.setHeader('Cache-Control', 'no-store')

    return new StreamableFile(Buffer.from(bytes), {
      type: 'application/pdf',
      disposition: `inline; filename="BWA.pdf"; filename*=UTF-8''${encodedFileName(`BWA ${key}.pdf`)}`,
      length: bytes.byteLength,
    })
  }
}
