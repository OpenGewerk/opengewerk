import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Put,
  UnprocessableEntityException,
} from '@nestjs/common'
import { Database } from '@opengewerk/platform-server'

import { todayInGermany } from '../today.js'
import { setNightAway, wageMonth, WagesRefused } from '../wages/wages.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

async function answered<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof WagesRefused) {
      throw new UnprocessableEntityException(error.message)
    }

    throw error
  }
}

/**
 * The wages of a month as far as they come from the recorded time (#347): for
 * whoever may read the time of others. The nights away are entered by whoever
 * keeps absences, as another thing the office knows of a person's days.
 */
@Controller('wages')
export class WagesController {
  constructor(private readonly database: Database) {}

  @Get(':month')
  @RequiresPermission('time.read')
  month(@CurrentIdentity() identity: RequestIdentity, @Param('month') month: string) {
    return answered(() => this.database.readingTenant(identity, (tx) => wageMonth(tx, month)))
  }

  @Put('people/:personId/nights/:nightOf')
  @HttpCode(204)
  @RequiresPermission('absence.write')
  async enter(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('personId') personId: string,
    @Param('nightOf') nightOf: string,
  ) {
    await answered(() =>
      this.database.forTenant(identity, (tx) =>
        setNightAway(tx, identity.tenantId, personId, nightOf, true, todayInGermany()),
      ),
    )
  }

  @Delete('people/:personId/nights/:nightOf')
  @HttpCode(204)
  @RequiresPermission('absence.write')
  async takeOut(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('personId') personId: string,
    @Param('nightOf') nightOf: string,
  ) {
    await answered(() =>
      this.database.forTenant(identity, (tx) =>
        setNightAway(tx, identity.tenantId, personId, nightOf, false, todayInGermany()),
      ),
    )
  }
}
