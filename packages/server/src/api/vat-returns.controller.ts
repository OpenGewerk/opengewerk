import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common'
import { vatPeriodFrom, type VatReturnPeriod } from '@opengewerk/domain'
import { Database, pick } from '@opengewerk/platform-server'

import { todayInGermany } from '../today.js'
import {
  fileVatReturn,
  proposedPrepayment,
  VatReturnChanged,
  vatReturnOn,
  VatReturnRefused,
  vatReturnsOf,
} from '../vat-return/vat-returns.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'
import { readsToo } from './reads-journal.js'

/**
 * The years the books can have something in: from the first the charts answer
 * for, to the last the list asks for. Beyond, days run out of the calendar.
 */
const years = { first: 2024, last: 2099 }

function yearFrom(value: string | undefined, today: string): number {
  const year = value ?? today.slice(0, 4)

  if (!/^20\d{2}$/.test(year) || Number(year) < years.first) {
    throw new BadRequestException('Das ist kein Jahr für eine Voranmeldung.')
  }

  return Number(year)
}

function periodFrom(key: string): VatReturnPeriod {
  const period = vatPeriodFrom(key)

  if (period === null || period.year < years.first || period.year > years.last) {
    throw new NotFoundException('Diesen Zeitraum gibt es nicht.')
  }

  return period
}

/**
 * The VAT returns of a business (#342): read by whoever reads the journal, and
 * handed in by whoever may close its months, which is what that does.
 */
@Controller('vat-returns')
export class VatReturnsController {
  constructor(private readonly database: Database) {}

  @Get()
  @RequiresPermission('journal.read')
  list(@CurrentIdentity() identity: RequestIdentity, @Query('year') year?: string) {
    const today = todayInGermany()
    const of = yearFrom(year, today)

    return this.database.readingTenant(identity, (tx) => vatReturnsOf(tx, of, today))
  }

  /** What the special prepayment of a year comes to by the returns of the year before. */
  @Get('special-prepayment')
  @RequiresPermission('journal.read')
  async prepayment(@CurrentIdentity() identity: RequestIdentity, @Query('year') year?: string) {
    const of = yearFrom(year, todayInGermany())

    return {
      year: of,
      proposed: await this.database.readingTenant(identity, (tx) => proposedPrepayment(tx, of)),
    }
  }

  @Get(':period')
  @RequiresPermission('journal.read')
  one(@CurrentIdentity() identity: RequestIdentity, @Param('period') key: string) {
    const period = periodFrom(key)

    return this.database.readingTenant(identity, (tx) => vatReturnOn(tx, period, todayInGermany()))
  }

  @Post(':period/filing')
  @RequiresPermission('journal.write')
  async file(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('period') key: string,
    @Body() body: unknown,
  ) {
    readsToo(identity)

    const period = periodFrom(key)
    const today = todayInGermany()

    try {
      return await this.database.forTenant(identity, async (tx) => {
        await fileVatReturn(
          tx,
          identity.tenantId,
          period,
          pick(body, ['filedOn', 'figures']),
          today,
        )

        return vatReturnOn(tx, period, today)
      })
    } catch (error) {
      if (error instanceof VatReturnChanged) {
        throw new ConflictException(error.message)
      }

      if (error instanceof VatReturnRefused) {
        throw new UnprocessableEntityException(error.message)
      }

      throw error
    }
  }
}
