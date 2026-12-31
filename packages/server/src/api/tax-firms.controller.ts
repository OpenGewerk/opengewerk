import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  ServiceUnavailableException,
} from '@nestjs/common'
import { taxFirmProblem, type TaxFirmScope } from '@opengewerk/domain'
import { Database, isUuid, TRUSTED_ORIGINS } from '@opengewerk/platform-server'

import { cutFirm, firmsOf, inviteFirm, setScopes } from '../tax-firm/connections.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/** The scopes of a body, checked together with a name. */
function checked(name: string, scopes: unknown): readonly TaxFirmScope[] {
  const wanted =
    Array.isArray(scopes) && scopes.every((each) => typeof each === 'string') ? scopes : []
  const problem = taxFirmProblem(name, wanted)

  if (problem !== null) {
    throw new BadRequestException(problem)
  }

  return wanted as readonly TaxFirmScope[]
}

function known(id: string): string {
  if (!isUuid(id)) {
    throw new NotFoundException('Diese Kanzlei gibt es nicht.')
  }

  return id
}

/**
 * The tax firms of a business (#351), for whoever may connect one: invited
 * with a code that is shown once, changed in what they may see, and cut.
 */
@Controller('tax-firms')
export class TaxFirmsController {
  constructor(
    private readonly database: Database,
    @Inject(TRUSTED_ORIGINS) private readonly origins: readonly string[],
  ) {}

  @Get()
  @RequiresPermission('tax_firm.manage')
  list(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.readingTenant(identity, (tx) => firmsOf(tx, new Date()))
  }

  @Post()
  @RequiresPermission('tax_firm.manage')
  async invite(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const { name, scopes } = (body ?? {}) as { readonly name?: unknown; readonly scopes?: unknown }
    const called = typeof name === 'string' ? name : ''
    const wanted = checked(called, scopes)
    const address = this.origins[0]

    if (address === undefined) {
      throw new ServiceUnavailableException(
        'Diese Instanz kennt ihre Adresse nicht, TRUSTED_ORIGINS ist leer. Ohne sie findet keine Kanzlei hierher.',
      )
    }

    const invited = await this.database.forTenant(identity, (tx) =>
      inviteFirm(tx, identity, { name: called, scopes: wanted }, new Date()),
    )

    return { ...invited, until: invited.until.toISOString(), address }
  }

  @Put(':id/scopes')
  @HttpCode(204)
  @RequiresPermission('tax_firm.manage')
  async scopes(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const wanted = checked('-', (body as { readonly scopes?: unknown } | null)?.scopes)

    if (!(await this.database.forTenant(identity, (tx) => setScopes(tx, known(id), wanted)))) {
      throw new NotFoundException('Diese Verbindung gibt es nicht mehr.')
    }
  }

  @Delete(':id')
  @HttpCode(204)
  @RequiresPermission('tax_firm.manage')
  async cut(@CurrentIdentity() identity: RequestIdentity, @Param('id') id: string): Promise<void> {
    const gone = await this.database.forTenant(identity, (tx) =>
      cutFirm(tx, known(id), 'cut', new Date()),
    )

    if (!gone) {
      throw new NotFoundException('Diese Verbindung gibt es nicht mehr.')
    }
  }
}
