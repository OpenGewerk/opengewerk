import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Res,
  UnprocessableEntityException,
} from '@nestjs/common'
import { isAllowed, missingPermission } from '@opengewerk/domain'
import { Database, listColleagues } from '@opengewerk/platform-server'
import type { Response } from 'express'

import {
  exportPayroll,
  payrollFileOf,
  payrollMonth,
  PayrollRefused,
  payrollSetup,
  setPayout,
  setPayrollPerson,
  setPayrollSettings,
  withdrawPayroll,
} from '../payroll/payroll.js'
import { todayInGermany } from '../today.js'
import { WagesRefused } from '../wages/wages.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/**
 * The hours, supplements and time without a file of a month are what the time
 * of others says: who reads them needs that right too, beside keeping absences.
 */
function readsTime(identity: RequestIdentity): void {
  if (!isAllowed(identity, 'time.read')) {
    throw new ForbiddenException(missingPermission('time.read'))
  }
}

async function answered<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof PayrollRefused || error instanceof WagesRefused) {
      throw new UnprocessableEntityException(error.message)
    }

    throw error
  }
}

/**
 * The payroll of a month (#348), for whoever keeps absences: it holds who was
 * sick and when, so reading the time of others is not enough. Which program
 * and which numbers it has is a setting of the business.
 */
@Controller('payroll')
export class PayrollController {
  constructor(private readonly database: Database) {}

  @Get('settings')
  @RequiresPermission('absence.write')
  setup(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.readingTenant(identity, (tx) => payrollSetup(tx, todayInGermany()))
  }

  @Put('settings')
  @HttpCode(204)
  @RequiresPermission('settings.write')
  async settings(
    @CurrentIdentity() identity: RequestIdentity,
    @Body() body: Readonly<Record<string, unknown>> | undefined,
  ) {
    await answered(() =>
      this.database.forTenant(identity, (tx) =>
        setPayrollSettings(tx, identity.tenantId, body ?? {}),
      ),
    )
  }

  @Put('people/:personId')
  @HttpCode(204)
  @RequiresPermission('absence.write')
  async person(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('personId') personId: string,
    @Body() body: Readonly<Record<string, unknown>> | undefined,
  ) {
    // Nothing sent is no word on the person, and would empty the personnel number.
    if (body === undefined) {
      throw new UnprocessableEntityException('Es fehlen die Angaben für die Lohnabrechnung.')
    }

    await answered(() =>
      this.database.forTenant(identity, (tx) =>
        setPayrollPerson(tx, identity.tenantId, personId, body),
      ),
    )
  }

  @Get('months/:month')
  @RequiresPermission('absence.write')
  async month(@CurrentIdentity() identity: RequestIdentity, @Param('month') month: string) {
    readsTime(identity)

    const view = await answered(() =>
      this.database.readingTenant(identity, (tx) => payrollMonth(tx, month, todayInGermany())),
    )
    // The name of an account is the instance's, and read outside the business.
    const colleagues =
      view.unfiled.length === 0 ? [] : await listColleagues(this.database, identity)

    return {
      ...view,
      unfiled: view.unfiled.map(({ userId, minutes }) => ({
        name:
          colleagues.find((each) => each.userId === userId)?.name ??
          'Jemand ohne Zugang zum Betrieb',
        minutes,
      })),
    }
  }

  @Put('months/:month/people/:personId/payout')
  @HttpCode(204)
  @RequiresPermission('absence.write')
  async payout(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('month') month: string,
    @Param('personId') personId: string,
    @Body() body: Readonly<Record<string, unknown>> | undefined,
  ) {
    // Paid out is out of the hours of others, which this reads.
    readsTime(identity)

    await answered(() =>
      this.database.forTenant(identity, (tx) =>
        setPayout(tx, identity.tenantId, month, personId, body?.minutes, body?.seen),
      ),
    )
  }

  @Post('months/:month/export')
  @HttpCode(204)
  @RequiresPermission('absence.write')
  async export(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('month') month: string,
    @Body() body: Readonly<Record<string, unknown>> | undefined,
  ) {
    readsTime(identity)

    await answered(() =>
      this.database.forTenant(identity, (tx) =>
        exportPayroll(tx, identity.tenantId, month, body?.version),
      ),
    )
  }

  @Delete('months/:month/export')
  @HttpCode(204)
  @RequiresPermission('absence.write')
  async withdraw(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('month') month: string,
    @Body() body: Readonly<Record<string, unknown>> | undefined,
  ) {
    readsTime(identity)

    await answered(() =>
      this.database.forTenant(identity, (tx) => withdrawPayroll(tx, month, body?.at)),
    )
  }

  @Get('months/:month/files/:name')
  @RequiresPermission('absence.write')
  async file(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('month') month: string,
    @Param('name') name: string,
    @Query('at') at: unknown,
    @Res() response: Response,
  ) {
    readsTime(identity)

    const file = await answered(() =>
      this.database.readingTenant(identity, (tx) =>
        payrollFileOf(tx, month, name, todayInGermany(), at),
      ),
    )

    if (file === null) {
      throw new NotFoundException('Diese Datei gibt es nicht.')
    }

    // The two umlauts in it are the same in Latin 1 and in the code page of Windows.
    const bytes =
      file.encoding === 'utf-8'
        ? Buffer.from(`\uFEFF${file.text}`, 'utf8')
        : Buffer.from(file.text, 'latin1')

    response
      .set('content-type', `text/plain; charset=${file.encoding}`)
      .set('content-disposition', `attachment; filename="${file.name}"`)
      .set('cache-control', 'private, no-store')
      .send(bytes)
  }
}
