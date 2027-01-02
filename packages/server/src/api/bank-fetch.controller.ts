import { BadRequestException, Body, Controller, HttpCode, Post } from '@nestjs/common'
import { isCalendarDay } from '@opengewerk/domain'

import { BankFetches } from '../bank/fetching/fetch.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/**
 * Fetches the transactions of the business from its bank (#1461), where the
 * module was handed what that takes; otherwise there is no such route. Behind
 * the right that reads a statement in by hand. The answer says that it began:
 * how it goes and what it brought is in `GET /bank`.
 */
@Controller('bank')
export class BankFetchController {
  constructor(private readonly fetches: BankFetches) {}

  @Post('fetch')
  @HttpCode(202)
  @RequiresPermission('journal.write')
  async start(@CurrentIdentity() identity: RequestIdentity): Promise<void> {
    await this.fetches.start(identity)
  }

  /** Says that the days are read in which the bank did not give any more, as the page named them. */
  @Post('missing-days/read-in')
  @HttpCode(204)
  @RequiresPermission('journal.write')
  async readIn(
    @CurrentIdentity() identity: RequestIdentity,
    @Body() body: Readonly<Record<string, unknown>> | undefined,
  ): Promise<void> {
    const [from, until] = [body?.['from'], body?.['until']]

    if (!isCalendarDay(from) || !isCalendarDay(until)) {
      throw new BadRequestException('Es fehlt, von wann bis wann die Tage eingelesen sind.')
    }

    await this.fetches.missingReadIn(identity, { from, until })
  }
}
