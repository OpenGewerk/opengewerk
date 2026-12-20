import { Controller, Get, NotFoundException, Param } from '@nestjs/common'
import { Database } from '@opengewerk/platform-server'

import { incomeStatementIn } from '../income-statement/income-statements.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/** The profit of a year as receipts less expenses (EÜR, #341), for whoever reads the journal. */
@Controller('income-statements')
export class IncomeStatementsController {
  constructor(private readonly database: Database) {}

  @Get(':year')
  @RequiresPermission('journal.read')
  of(@CurrentIdentity() identity: RequestIdentity, @Param('year') year: string) {
    if (!/^20\d{2}$/.test(year)) {
      throw new NotFoundException('Für dieses Jahr gibt es keine Einnahmenüberschussrechnung.')
    }

    return this.database.readingTenant(identity, (tx) => incomeStatementIn(tx, Number(year)))
  }
}
