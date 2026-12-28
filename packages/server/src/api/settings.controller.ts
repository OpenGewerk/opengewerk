import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Post,
  Query,
} from '@nestjs/common'
import {
  isCalendarDay,
  type IsoDate,
  type TenantId,
  type TenantParameterKey,
  tenantParameterKeys,
} from '@opengewerk/domain'
import {
  Database,
  ParameterChangedError,
  ParameterError,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'

import {
  lockParameters,
  parameterAt,
  parameterHistory,
  setParameter,
} from '../database/parameters.js'
import { SellingPrices } from '../pricing/selling-prices.js'
import { lockVatSettings, prepaymentSetOffAlready } from '../vat-return/vat-returns.js'
import {
  lockSurchargeDrafts,
  refreshSurchargeLines,
  tariffSettings,
} from '../service-calls/on-call.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/** The settings of the VAT return, which a filing reads under one lock. */
const ofVatReturn = tenantParameterKeys.filter((key) => key.startsWith('vat_return.'))

/** What is paid on top of the wage (#347), which is one form. */
const ofWages = tenantParameterKeys.filter((key) => key.startsWith('wage.'))

/** The surcharges of an emergency call (#293): of a flat amount and a percentage one is nothing. */
const ofEmergencies = tenantParameterKeys.filter((key) => key.startsWith('emergency.'))

/** What is set in one go, each of them by itself. */
const setTogether = [ofVatReturn, ofWages, ofEmergencies]

function asKey(value: unknown): TenantParameterKey {
  if (typeof value !== 'string' || !(tenantParameterKeys as readonly string[]).includes(value)) {
    throw new BadRequestException(
      typeof value === 'string'
        ? `Unbekannte Einstellung: ${value}`
        : 'Es fehlt, welche Einstellung gemeint ist.',
    )
  }

  return value as TenantParameterKey
}

function asDate(value: unknown, what: string): IsoDate {
  if (!isCalendarDay(value)) {
    throw new BadRequestException(`${what} muss ein Datum der Form 2026-01-01 sein.`)
  }

  return value
}

/** One setting as it was sent. */
interface Wanted {
  readonly key: TenantParameterKey
  readonly from: IsoDate
  readonly value: number
  readonly note: string | null
  /**
   * The newest period the form showed, null for none. Undefined from a page of
   * the version before, which says nothing about it and is not held up.
   */
  readonly over: string | null | undefined
}

function asWanted(body: unknown): Wanted {
  const fields = (body ?? {}) as Record<string, unknown>
  const key = asKey(fields['key'])
  const from = asDate(fields['from'], 'Der Beginn')
  const value = fields['value']
  const note = fields['note']
  const over = fields['over']

  if (!Number.isInteger(value)) {
    throw new BadRequestException('Der Wert muss eine ganze Zahl sein.')
  }

  if (over !== undefined && over !== null && typeof over !== 'string') {
    throw new BadRequestException('Der zuletzt gesehene Zeitraum ist eine Kennung oder leer.')
  }

  // What the value has to be for this setting is asked where it is stored
  // (`tenantParameterProblem` in `domain`): the payment term has the range a
  // document may state, a yes or no is a 1 or a 0. The refusal comes back
  // from there with its sentence.
  return { key, from, value: value as number, note: typeof note === 'string' ? note : null, over }
}

/** Stores one of the VAT return, under the lock its transaction took first. */
async function setOfVatReturn(tx: TenantTransaction, tenantId: TenantId, wanted: Wanted) {
  const setOff =
    wanted.key === 'vat_return.special_prepayment_cents'
      ? await prepaymentSetOffAlready(tx, wanted.from)
      : null

  if (setOff !== null) {
    throw new BadRequestException(setOff)
  }

  return setParameter(tx, tenantId, wanted)
}

/**
 * One change of what is paid on top of the wage after the other: two at once on the same
 * setting, one of them with others beside it, would wait for each other and break off.
 */
async function lockWageSettings(tx: TenantTransaction, tenantId: TenantId): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`wage-settings:${tenantId}`}, 0))`,
  )
}

/** A refusal of the store, said to whoever asked. */
function refused(error: unknown): unknown {
  if (error instanceof ParameterChangedError) {
    return new ConflictException(error.message)
  }

  return error instanceof ParameterError ? new BadRequestException(error.message) : error
}

/**
 * The settings a business makes about itself.
 *
 * Deliberately not a place where the legal parameters can be reached. Those
 * ship as data packages and are the same for everybody; what is here is the
 * handful of decisions a business makes about itself, its taxation and the
 * payment term it gives its customers, and each one carries the period it
 * applied to.
 */
@Controller('settings/parameters')
export class SettingsController {
  constructor(
    private readonly database: Database,
    private readonly sellingPrices: SellingPrices,
  ) {}

  /** Every period of every setting, so that old documents stay explainable. */
  @Get()
  @RequiresPermission('settings.read')
  history(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.forTenant(identity, (tx) => parameterHistory(tx))
  }

  /** What applied on a given day, which is the only useful way to ask. */
  @Get('on')
  @RequiresPermission('settings.read')
  async on(
    @CurrentIdentity() identity: RequestIdentity,
    @Query('key') key: string,
    @Query('date') date: string,
  ) {
    const wanted = asKey(key)
    const day = asDate(date, 'Der Stichtag')

    return {
      key: wanted,
      on: day,
      parameter: await this.database.forTenant(identity, (tx) => parameterAt(tx, wanted, day)),
    }
  }

  /**
   * Sets a parameter from a day onwards. Nothing is edited: the period that
   * was open is closed the day before, a new one begins, and what applied last
   * year keeps applying to last year.
   */
  @Post()
  @RequiresPermission('settings.write')
  async set(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const wanted = asWanted(body)
    const { key, from } = wanted

    // The markup on material (#463): the selling prices that follow the
    // purchase price are worked out anew from its day on, in the background.
    const markup = key === 'material.markup_basis_points'

    try {
      const set = await this.database.forTenant(identity, async (tx) => {
        // Before anything is written: a return handed in at the same moment reads them.
        if (ofVatReturn.includes(key)) {
          await lockVatSettings(tx, identity.tenantId)

          return await setOfVatReturn(tx, identity.tenantId, wanted)
        }

        if (ofWages.includes(key)) {
          await lockWageSettings(tx, identity.tenantId)
        }

        // First, before the setting is written and logged (`request`). What it
        // writes is logged itself, so the lock of the settings comes before it.
        if (markup) {
          await lockParameters(tx, identity.tenantId)
          await this.sellingPrices.request(tx, {
            tenantId: identity.tenantId,
            userId: identity.userId,
            supplierId: null,
            from,
          })
        }

        // The drafts of emergency calls follow a setting of their surcharge
        // (#1087), locked before the setting is written, as issuing locks first.
        const drafts = tariffSettings.has(key) ? await lockSurchargeDrafts(tx) : []

        const stored = await setParameter(tx, identity.tenantId, wanted)

        await refreshSurchargeLines(tx, drafts)

        return stored
      })

      if (markup) {
        this.sellingPrices.start(identity.tenantId)
      }

      return set
    } catch (error) {
      throw refused(error)
    }
  }

  /**
   * Sets several that belong together, all of them or none. Of the VAT return,
   * giving the extension up and correcting its special prepayment is one
   * answer: one after the other, a return handed in between the two would set
   * off the amount that is about to be corrected, and it could not be any more.
   * What is paid on top of the wage is one form (#347): kept by half, the rest
   * would begin on another day. A surcharge of an emergency call that changes
   * from a flat amount to a percentage would charge both (#1365).
   */
  @Post('together')
  @RequiresPermission('settings.write')
  async together(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const settings = ((body ?? {}) as Record<string, unknown>)['settings']

    if (!Array.isArray(settings) || settings.length === 0) {
      throw new BadRequestException('Es fehlt, was eingestellt werden soll.')
    }

    const first = asKey((settings[0] as { readonly key?: unknown } | null)?.key)
    const group = setTogether.find((keys) => keys.includes(first))

    if (group !== undefined && settings.length > group.length) {
      throw new BadRequestException(
        `Zusammen lassen sich höchstens ${String(group.length)} Einstellungen speichern.`,
      )
    }

    const wanted = settings.map(asWanted)

    // The others have locks and drafts of their own, which `set` sees to.
    if (group === undefined || wanted.some(({ key }) => !group.includes(key))) {
      throw new BadRequestException(
        'Zusammen lassen sich nur die Einstellungen der Voranmeldung, die Lohnzuschläge oder die Notdienstzuschläge speichern.',
      )
    }

    try {
      return await this.database.forTenant(identity, async (tx) => {
        // As in `set`, before anything is written.
        const drafts = group === ofEmergencies ? await lockSurchargeDrafts(tx) : []

        if (group === ofVatReturn) {
          await lockVatSettings(tx, identity.tenantId)
        } else if (group === ofWages) {
          await lockWageSettings(tx, identity.tenantId)
        }

        const stored = []

        for (const each of wanted) {
          stored.push(
            group === ofVatReturn
              ? await setOfVatReturn(tx, identity.tenantId, each)
              : await setParameter(tx, identity.tenantId, each),
          )
        }

        await refreshSurchargeLines(tx, drafts)

        return stored
      })
    } catch (error) {
      throw refused(error)
    }
  }
}
