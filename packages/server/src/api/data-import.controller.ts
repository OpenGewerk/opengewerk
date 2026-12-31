import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  type StreamableFile,
} from '@nestjs/common'
import {
  type ColumnMapping,
  columnMappingProblem,
  type ImportKind,
  importKindWords,
  isAllowed,
  isImportKind,
  missingPermission,
  type Permission,
  planImport,
  type TableRecord,
  tableRecords,
  type TableSheet,
  tableSheetProblem,
} from '@opengewerk/domain'
import {
  AcceptsTable,
  AcceptsTableFile,
  Database,
  tableAnswer,
  tableBodyOf,
  tableFormatOf,
  uploadedTable,
} from '@opengewerk/platform-server'
import type { Request, Response } from 'express'

import {
  exportOf,
  mostLinesOut,
  holdingsFor,
  importLock,
  writeRows,
} from '../data-import/data-import.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/** Asks for the rights of the kind, which the route cannot name beforehand. */
function mayOrRefuse(identity: RequestIdentity, ...rights: readonly Permission[]): void {
  for (const right of rights) {
    if (!isAllowed(identity, right)) {
      throw new ForbiddenException(missingPermission(right))
    }
  }
}

interface Asked {
  readonly kind: ImportKind
  readonly records: readonly TableRecord[]
  /** The lines of doubles somebody wants all the same. */
  readonly still: ReadonlySet<number>
}

/** What came with the sheet, or a 400 with the sentence that says what is wrong. */
function asked(body: unknown): Asked {
  const { kind, sheet, mapping, still } = (body ?? {}) as Record<string, unknown>

  if (!isImportKind(kind)) {
    throw new BadRequestException(
      'Was übernommen wird, sind Kunden, Objekte, Ansprechpartner, Anlagen oder Artikel.',
    )
  }

  const problem =
    tableSheetProblem(sheet) ??
    columnMappingProblem(mapping, importKindWords[kind].fields, sheet as TableSheet)

  if (problem !== null) {
    throw new BadRequestException(problem)
  }

  return {
    kind,
    records: tableRecords(sheet as TableSheet, mapping as ColumnMapping),
    still: new Set(
      Array.isArray(still) ? still.filter((line): line is number => Number.isInteger(line)) : [],
    ),
  }
}

/**
 * Master data from a table and into one (#349). The table is read, planned
 * and only then written: the plan is made again in the transaction that
 * writes, so that what somebody else entered meanwhile is seen.
 *
 * Behind the right to read the settings, which keeps whoever works on site
 * away from a list of all customers, and behind the right of each kind.
 */
@Controller('data-import')
export class DataImportController {
  constructor(private readonly database: Database) {}

  /** Reads a file and keeps nothing of it. */
  @Post('file')
  @HttpCode(200)
  @RequiresPermission('settings.read')
  @AcceptsTableFile()
  file(@Req() request: Request) {
    return uploadedTable(request)
  }

  /** What every row would become. Writes nothing. */
  @Post('plan')
  @HttpCode(200)
  @RequiresPermission('settings.read')
  @AcceptsTable()
  async plan(@CurrentIdentity() identity: RequestIdentity, @Req() request: Request) {
    const { kind, records } = asked(await tableBodyOf(request))

    mayOrRefuse(identity, ...importKindWords[kind].write)

    const rows = await this.database.readingTenant(identity, async (tx) =>
      planImport(kind, records, await holdingsFor(tx, kind)),
    )

    return rows.map(({ line, name, state, reason, mayStill }) => ({
      line,
      name,
      state,
      reason,
      mayStill,
    }))
  }

  /** Writes every new row and the doubles somebody asked for, all of them or none. */
  @Post()
  @RequiresPermission('settings.read')
  @AcceptsTable()
  async take(@CurrentIdentity() identity: RequestIdentity, @Req() request: Request) {
    const { kind, records, still } = asked(await tableBodyOf(request))

    mayOrRefuse(identity, ...importKindWords[kind].write)

    return this.database.forTenant(identity, async (tx) => {
      await importLock(tx, identity.tenantId)

      const holdings = await holdingsFor(tx, kind)
      const rows = planImport(kind, records, holdings)
      const wanted = rows.filter(
        (row) => row.state === 'new' || (row.mayStill && still.has(row.line)),
      )

      await writeRows(tx, identity.tenantId, kind, wanted, holdings, todayInGermany())

      return { taken: wanted.length, left: rows.length - wanted.length }
    })
  }
}

/** All records of a kind as a workbook or as separated values, in the form the import reads. */
@Controller('data-export')
export class DataExportController {
  constructor(private readonly database: Database) {}

  @Get(':kind')
  @RequiresPermission('settings.read')
  async table(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('kind') kind: string,
    @Query() query: Readonly<Record<string, unknown>>,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    if (!isImportKind(kind)) {
      throw new NotFoundException('Diese Liste gibt es nicht.')
    }

    mayOrRefuse(identity, importKindWords[kind].read)

    const format = tableFormatOf(query)
    const today = todayInGermany()
    const table = await this.database.readingTenant(identity, (tx) =>
      exportOf(tx, kind, format, today, isAllowed(identity, 'site.read')),
    )

    response.setHeader('Cache-Control', 'no-store')

    // How many go out in this format `exportOf` has said already.
    return tableAnswer(table, format, today, mostLinesOut)
  }
}
