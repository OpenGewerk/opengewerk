import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common'
import {
  accountKindLabels,
  bwaPositionLabels,
  type Chart,
  chartData,
  chartLabels,
  charts,
  euerPositionLabels,
  type IsoDate,
  type OwnAccountId,
  ownAccountProblem,
  placementOf,
  vatPositionLabels,
} from '@opengewerk/domain'
import { Database, isUniqueViolation, type TenantTransaction } from '@opengewerk/platform-server'
import { and, asc, eq, ne } from 'drizzle-orm'

import { chartChoices, ownAccounts } from '../database/schema/index.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/** Where an account goes in the reports, in the words of the screen. */
function placementWords(chart: Chart, number: string, day: IsoDate) {
  const placement = placementOf(chart, number, day)

  return {
    kind: accountKindLabels[placement.kind],
    euer: placement.euer === null ? null : euerPositionLabels[placement.euer],
    bwa: placement.bwa === null ? null : bwaPositionLabels[placement.bwa],
    vat: placement.vat === null ? null : vatPositionLabels[placement.vat],
  }
}

function chartFrom(body: unknown): Chart {
  const value = (body as Record<string, unknown> | null)?.['chart']

  if (typeof value !== 'string' || !(charts as readonly string[]).includes(value)) {
    throw new BadRequestException('Gewählt wird SKR03 oder SKR04.')
  }

  return value as Chart
}

function textFrom(body: unknown, key: string, label: string): string {
  const value = (body as Record<string, unknown> | null)?.[key]

  if (typeof value !== 'string') {
    throw new BadRequestException(`„${label}“ muss ein Text sein.`)
  }

  return value.trim()
}

async function chosenChart(tx: TenantTransaction): Promise<Chart | null> {
  const [row] = await tx.select({ chart: chartChoices.chart }).from(chartChoices)

  return (row?.chart as Chart | undefined) ?? null
}

/**
 * What an own account that is not there is answered with: removed meanwhile,
 * in another tab perhaps. The same for an account of another business, so it
 * tells nothing of one.
 */
const goneSentence = 'Dieses eigene Konto gibt es nicht mehr.'

/**
 * Whether the database refused a write because the chart and the own
 * accounts no longer fit: a change of the chart and a new own account met,
 * each having read the state before the other. The route's own checks cannot
 * see that, only the key between the two tables. Drizzle keeps the driver's
 * error as the cause.
 */
function chartMovedUnder(error: unknown): boolean {
  return [error, (error as { cause?: unknown } | undefined)?.cause].some((candidate) => {
    const found = candidate as { code?: unknown; constraint?: unknown } | undefined

    return found?.code === '23503' && found.constraint === 'own_accounts_in_chart_of_tenant'
  })
}

/**
 * The chart of accounts of the business and its own accounts (#320).
 *
 * Under the settings rights, like the taxes: the office reads which chart the
 * business keeps its books in, and whoever answers for the business chooses
 * it and keeps its own accounts.
 */
@Controller('settings/chart')
export class ChartController {
  constructor(private readonly database: Database) {}

  /**
   * The chart, the accounts OpenGewerk books in it today and the business's
   * own, each with its place in the reports. Without a chart only the choice:
   * which accounts there are depends on it.
   */
  private async view(tx: TenantTransaction) {
    const chart = await chosenChart(tx)

    if (chart === null) {
      return { chart: null, accounts: [], own: [] }
    }

    const today = todayInGermany()
    const accounts = chartData(chart)
      .accounts.filter(
        (account) =>
          account.validFrom <= today &&
          (account.validUntil === null || today <= account.validUntil),
      )
      .map((account) => ({
        number: account.number,
        name: account.name,
        ...placementWords(chart, account.number, today),
      }))
      .sort((left, right) => left.number.localeCompare(right.number))
    const own = await tx
      .select({ id: ownAccounts.id, number: ownAccounts.number, name: ownAccounts.name })
      .from(ownAccounts)
      .where(eq(ownAccounts.chart, chart))
      .orderBy(asc(ownAccounts.number))

    return {
      chart,
      accounts,
      own: own.map((account) => ({ ...account, ...placementWords(chart, account.number, today) })),
    }
  }

  @Get()
  @RequiresPermission('settings.read')
  read(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.forTenant(identity, (tx) => this.view(tx))
  }

  /**
   * Chooses the chart, or changes it while the business keeps no own
   * accounts in the one it has. The key from the own accounts to the choice
   * holds the same in the database; the sentence here is for the office.
   *
   * Nothing is booked yet. The journal comes with #321, and with it the rule
   * that a chart changes only while nothing is booked in it.
   */
  @Put()
  @RequiresPermission('settings.write')
  async choose(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const chart = chartFrom(body)

    return this.database.forTenant(identity, async (tx) => {
      const [kept] = await tx
        .select({ chart: ownAccounts.chart })
        .from(ownAccounts)
        .where(ne(ownAccounts.chart, chart))
        .limit(1)

      if (kept) {
        throw new ConflictException(
          `Der Betrieb führt eigene Konten im ${chartLabels[kept.chart as Chart]}. ` +
            'Solange es sie gibt, bleibt der Kontenrahmen; zum Wechseln sind sie zuerst zu entfernen.',
        )
      }

      try {
        // A first choice, and nothing on a conflict with either key of the
        // table: an upsert names one of them, and two first choices at the
        // same time could meet at the other and refuse the later. Any change
        // of a chart there is already comes after, by itself.
        await tx
          .insert(chartChoices)
          .values({ tenantId: identity.tenantId, chart })
          .onConflictDoNothing()
        await tx
          .update(chartChoices)
          .set({ chart, updatedAt: new Date() })
          .where(and(eq(chartChoices.tenantId, identity.tenantId), ne(chartChoices.chart, chart)))
      } catch (error) {
        throw chartMovedUnder(error)
          ? new ConflictException(
              'Gerade ist ein eigenes Konto entstanden. Solange es eigene Konten gibt, bleibt der ' +
                'Kontenrahmen; zum Wechseln sind sie zuerst zu entfernen.',
            )
          : error
      }

      return this.view(tx)
    })
  }

  @Post('accounts')
  @RequiresPermission('settings.write')
  async create(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    // The chart the screen showed: the same number means another account in
    // the other chart, so a request from a tab that missed a change is refused.
    const expected = chartFrom(body)
    const number = textFrom(body, 'number', 'Kontonummer')
    const name = textFrom(body, 'name', 'Bezeichnung')

    return this.database.forTenant(identity, async (tx) => {
      const chart = await chosenChart(tx)

      if (chart === null) {
        throw new ConflictException(
          'Zuerst wird der Kontenrahmen gewählt, dann ein eigenes Konto angelegt.',
        )
      }

      if (chart !== expected) {
        throw new ConflictException(
          `Gewählt ist inzwischen der ${chartLabels[chart]}. Nach dem Neuladen der Seite lässt sich das Konto dort anlegen.`,
        )
      }

      const problem = ownAccountProblem(chart, number, name)

      if (problem !== null) {
        throw new BadRequestException(problem)
      }

      try {
        await tx.insert(ownAccounts).values({ tenantId: identity.tenantId, chart, number, name })
      } catch (error) {
        if (isUniqueViolation(error, 'own_accounts_number')) {
          throw new ConflictException(`Das Konto ${number} gibt es schon.`)
        }

        throw chartMovedUnder(error)
          ? new ConflictException(
              'Der Kontenrahmen hat sich gerade geändert. Nach dem Neuladen der Seite lässt sich das Konto noch einmal anlegen.',
            )
          : error
      }

      return this.view(tx)
    })
  }

  /** A new name; the number stays, because it says where the account goes. */
  @Patch('accounts/:id')
  @RequiresPermission('settings.write')
  async rename(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const name = textFrom(body, 'name', 'Bezeichnung')

    return this.database.forTenant(identity, async (tx) => {
      // Held until the new name is written: removed meanwhile in another tab,
      // the account is gone here as well, and not renamed into nothing.
      const [existing] = await tx
        .select({ chart: ownAccounts.chart, number: ownAccounts.number })
        .from(ownAccounts)
        .where(eq(ownAccounts.id, id as OwnAccountId))
        .for('update')

      if (!existing) {
        throw new NotFoundException(goneSentence)
      }

      const problem = ownAccountProblem(existing.chart as Chart, existing.number, name)

      if (problem !== null) {
        throw new BadRequestException(problem)
      }

      await tx
        .update(ownAccounts)
        .set({ name, updatedAt: new Date() })
        .where(and(eq(ownAccounts.id, id as OwnAccountId), ne(ownAccounts.name, name)))

      return this.view(tx)
    })
  }

  /** Gone at once. Nothing books on an own account before the journal of #321. */
  @Delete('accounts/:id')
  @RequiresPermission('settings.write')
  async remove(@CurrentIdentity() identity: RequestIdentity, @Param('id') id: string) {
    return this.database.forTenant(identity, async (tx) => {
      const [removed] = await tx
        .delete(ownAccounts)
        .where(eq(ownAccounts.id, id as OwnAccountId))
        .returning({ id: ownAccounts.id })

      if (!removed) {
        throw new NotFoundException(goneSentence)
      }

      return this.view(tx)
    })
  }
}
