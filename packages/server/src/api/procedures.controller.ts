import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Res,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common'
import {
  berlinClock,
  type ProcedureNoteKey,
  procedureNoteKeys,
  type ProcedureNotes,
  procedureNoteWords,
  recordText,
} from '@opengewerk/domain'
import {
  BACKUP_STATUS,
  Database,
  encodedFileName,
  isUuid,
  markdownHtml,
  RENDERER,
  type Renderer,
  RendererUnavailableError,
  VERSION,
} from '@opengewerk/platform-server'
import type { Response } from 'express'

import { sheetHead, sheetJob } from '../forms/grid-documents.js'
import { dayInWords, documentStyle } from '../privacy/documents.js'
import {
  keepProcedureNotes,
  keepProcedureVersion,
  procedureInstance,
  procedureNotesOf,
  procedureVersionOf,
  procedureVersionsOf,
} from '../procedures/procedures.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

const title = 'Verfahrensdokumentation'

/**
 * The texts the business changed, each as it is kept, or a 400 with the
 * sentence that says why not. One that is left out stays, so that two people
 * at two texts do not undo each other.
 */
function notesFrom(body: unknown): Partial<ProcedureNotes> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestException('Die Texte kamen nicht an.')
  }

  const fields = body as Record<string, unknown>
  const textOf = (key: ProcedureNoteKey) => {
    const kept = recordText(fields[key], procedureNoteWords[key].label)

    if (kept !== null && typeof kept === 'object') {
      throw new BadRequestException(kept.problem)
    }

    return kept
  }

  return Object.fromEntries(
    procedureNoteKeys.filter((key) => key in fields).map((key) => [key, textOf(key)]),
  )
}

/**
 * The documentation of the procedures (#346) under "Einstellungen": its
 * versions, what only the business knows, and each version as a PDF. Read by
 * whoever reads the settings and written by whoever changes them.
 */
@Controller('procedure-documentation')
export class ProceduresController {
  constructor(
    private readonly database: Database,
    @Inject(RENDERER) private readonly render: Renderer,
    @Inject(VERSION) private readonly version: string | null,
    @Inject(BACKUP_STATUS) private readonly backups: string | null,
  ) {}

  @Get()
  @RequiresPermission('settings.read')
  read(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.readingTenant(identity, async (tx) => ({
      notes: await procedureNotesOf(tx),
      versions: await procedureVersionsOf(tx),
    }))
  }

  /** Keeps what the business wrote, and the version that comes of it. */
  @Put('notes')
  @HttpCode(204)
  @RequiresPermission('settings.write')
  async write(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown): Promise<void> {
    const notes = notesFrom(body)
    const instance = await procedureInstance(this.database, this.version, this.backups)

    await this.database.forTenant(identity, async (tx) => {
      await keepProcedureNotes(tx, identity.tenantId, notes)
      await keepProcedureVersion(tx, identity.tenantId, instance, todayInGermany())
    })
  }

  /** Compares now and not in the night; `number` is null where nothing changed. */
  @Post('versions')
  @RequiresPermission('settings.write')
  async compare(@CurrentIdentity() identity: RequestIdentity) {
    const instance = await procedureInstance(this.database, this.version, this.backups)

    return {
      number: await this.database.forTenant(identity, (tx) =>
        keepProcedureVersion(tx, identity.tenantId, instance, todayInGermany()),
      ),
    }
  }

  @Get('versions/:id/pdf')
  @RequiresPermission('settings.read')
  async print(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const version = isUuid(id)
      ? await this.database.readingTenant(identity, (tx) => procedureVersionOf(tx, id))
      : undefined

    if (version === undefined) {
      throw new NotFoundException('Diese Fassung gibt es nicht.')
    }

    // The business as it was called then, and nothing of today's letterhead.
    const keeper = { name: version.business, address: '', phone: null, email: null }
    const number = String(version.number)
    const since = `Fassung ${number} vom ${dayInWords(berlinClock(version.createdAt).day)}`
    let bytes: Uint8Array

    try {
      bytes = await this.render(
        sheetJob(
          title,
          `${sheetHead(title, [keeper.name, since], keeper)}<div class="document">${markdownHtml(version.content)}</div>`,
          `${title}, ${keeper.name}, ${since}`,
          documentStyle,
        ),
        identity,
      )
    } catch (error) {
      if (error instanceof RendererUnavailableError) {
        throw new ServiceUnavailableException(error.message)
      }

      throw new BadGatewayException(error instanceof Error ? error.message : String(error))
    }

    response.setHeader('Cache-Control', 'no-store')

    return new StreamableFile(bytes, {
      type: 'application/pdf',
      disposition: `attachment; filename="${title}-${number}.pdf"; filename*=UTF-8''${encodedFileName(`${title} Fassung ${number}.pdf`)}`,
    })
  }
}
