import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UnprocessableEntityException,
} from '@nestjs/common'
import type { InstallationId, IsoDate, SiteId, SiteStateDutyId } from '@opengewerk/domain'
import {
  lastInspectionProblem,
  type SiteBuildingKind,
  siteFederalState,
  stateDutyDueOn,
  stateDutyFrom,
  stateDutyLongestInterval,
  shippedStateLaw,
} from '@opengewerk/domain/state-duty'
import {
  Database,
  isUuid,
  isUniqueViolation,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { and, asc, eq, isNull } from 'drizzle-orm'

import { installations, sites, siteStateDuties } from '../database/schema/index.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

type DutyRow = typeof siteStateDuties.$inferSelect

/** A duty as the page of its site shows it: with its next day and the installation it hangs on. */
export interface SiteStateDutyEntry extends Omit<DutyRow, 'tenantId' | 'deletedAt'> {
  readonly dueOn: IsoDate
  readonly installation: string | null
}

const taken = 'Diese Prüfpflicht ist am Objekt schon übernommen.'
const unshown =
  'Die Übernahme nennt nicht, für welches Bundesland, welche Fassung und welche Gebäudeart der Vorschlag angezeigt wurde.'
const changedSince =
  'Am Objekt hat sich Bundesland oder Gebäudeart geändert, oder das Landesrecht hat eine neue Fassung, seit der Vorschlag angezeigt wurde. Lade die Seite neu und sieh ihn dir noch einmal an.'

/**
 * The installation a duty hangs on counts while it lives and stands at the
 * duty's site. Deleted, or moved to another site (its site can change, on a
 * device too), the duty stays at its own site without it and goes on
 * reminding, here and as a deadline.
 */
interface HungOn {
  readonly id: InstallationId
  readonly designation: string
}

function entry(row: DutyRow, installation: HungOn | null): SiteStateDutyEntry {
  const { tenantId: _tenant, deletedAt: _deleted, ...rest } = row

  return {
    ...rest,
    installationId: installation?.id ?? null,
    installation: installation?.designation ?? null,
    dueOn: stateDutyDueOn({
      intervalMonths: row.intervalMonths,
      lastInspectedOn: row.lastInspectedOn as IsoDate | null,
      takenOverOn: row.takenOverOn as IsoDate,
    }),
  }
}

function object(body: unknown): Readonly<Record<string, unknown>> {
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {}
}

/** A last inspection as sent: absent stays absent, an empty text is none. */
function lastInspection(value: unknown, today: IsoDate): IsoDate | null {
  const day = value === '' || value === undefined ? null : value
  const problem = lastInspectionProblem(day, today)

  if (problem !== null) {
    throw new UnprocessableEntityException(problem)
  }

  return day as IsoDate | null
}

/** An interval as sent: absent or empty is none, anything else a whole number of months. */
function interval(value: unknown): number | null {
  if (value === undefined || value === null || value === '') {
    return null
  }

  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new UnprocessableEntityException(
      `Die Frist ist in ganzen Monaten anzugeben, 1 bis ${stateDutyLongestInterval}.`,
    )
  }

  return value
}

/**
 * The site of the address, held against its deletion. A taking over holds it
 * against any change (`share`): its state and kind decide the duty, and a
 * change of either in the meantime waits until the duty is written.
 */
async function livingSite(
  tx: TenantTransaction,
  siteId: string,
  hold: 'key share' | 'share' = 'key share',
) {
  if (!isUuid(siteId)) {
    throw new NotFoundException()
  }

  const [site] = await tx
    .select()
    .from(sites)
    .where(and(eq(sites.id, siteId as SiteId), isNull(sites.deletedAt)))
    .for(hold)

  if (!site) {
    throw new NotFoundException()
  }

  return site
}

/** The installation a duty is to hang on: none, or a living one of the same site. */
async function installationOf(
  tx: TenantTransaction,
  siteId: SiteId,
  value: unknown,
): Promise<{ readonly id: InstallationId; readonly designation: string } | null> {
  if (value === undefined || value === null || value === '') {
    return null
  }

  const [found] =
    typeof value === 'string' && isUuid(value)
      ? await tx
          .select({ id: installations.id, designation: installations.designation })
          .from(installations)
          .where(
            and(
              eq(installations.id, value as InstallationId),
              eq(installations.siteId, siteId),
              isNull(installations.deletedAt),
            ),
          )
          .for('key share')
      : []

  if (!found) {
    throw new UnprocessableEntityException('Diese Anlage gibt es an diesem Objekt nicht.')
  }

  return found
}

async function livingDuty(tx: TenantTransaction, siteId: SiteId, id: string): Promise<DutyRow> {
  const [row] = isUuid(id)
    ? await tx
        .select()
        .from(siteStateDuties)
        .where(
          and(
            eq(siteStateDuties.id, id as SiteStateDutyId),
            eq(siteStateDuties.siteId, siteId),
            isNull(siteStateDuties.deletedAt),
          ),
        )
        .for('no key update')
    : []

  if (!row) {
    throw new NotFoundException()
  }

  return row
}

async function hungOn(tx: TenantTransaction, duty: DutyRow): Promise<HungOn | null> {
  if (duty.installationId === null) {
    return null
  }

  const [row] = await tx
    .select({ id: installations.id, designation: installations.designation })
    .from(installations)
    .where(
      and(
        eq(installations.id, duty.installationId as InstallationId),
        eq(installations.siteId, duty.siteId),
        isNull(installations.deletedAt),
      ),
    )

  return row ?? null
}

/**
 * The inspections of a state's ordinance taken over at a site (#1293): read
 * by whoever may see the site, kept by whoever may change it, which is the
 * owner and the office. The suggestions themselves need no route, they come
 * from the package every page carries; what is taken over is judged here
 * again against the package of the day, the state and the kind of the site.
 */
@Controller('sites/:siteId/state-duties')
export class SiteStateDutiesController {
  constructor(private readonly database: Database) {}

  @Get()
  @RequiresPermission('site.read')
  async list(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('siteId') siteId: string,
  ): Promise<readonly SiteStateDutyEntry[]> {
    return this.database.forTenant(identity, async (tx) => {
      const site = await livingSite(tx, siteId)
      const rows = await tx
        .select({
          duty: siteStateDuties,
          installation: { id: installations.id, designation: installations.designation },
        })
        .from(siteStateDuties)
        .leftJoin(
          installations,
          and(
            eq(installations.id, siteStateDuties.installationId),
            eq(installations.siteId, siteStateDuties.siteId),
            isNull(installations.deletedAt),
          ),
        )
        .where(and(eq(siteStateDuties.siteId, site.id), isNull(siteStateDuties.deletedAt)))
        .orderBy(asc(siteStateDuties.createdAt), asc(siteStateDuties.id))

      return rows.map((row) => entry(row.duty, row.installation))
    })
  }

  @Post()
  @RequiresPermission('site.write')
  async create(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('siteId') siteId: string,
    @Body() body: unknown,
  ): Promise<SiteStateDutyEntry> {
    const sent = object(body)
    const today = todayInGermany()

    try {
      return await this.database.forTenant(identity, async (tx) => {
        const site = await livingSite(tx, siteId, 'share')
        const state = siteFederalState(site)

        if (state === null) {
          throw new UnprocessableEntityException(
            'Das Objekt nennt kein Bundesland. Wähle es beim Objekt, dann lassen sich seine Prüfpflichten übernehmen.',
          )
        }

        // What the dialog showed, which every taking over names: a state or a
        // kind changed at the site in the meantime, or another version of the
        // package, makes it another duty than the one the office looked at. A
        // changed state or kind says so before the package is asked, which
        // might know no such entry there any more.
        const shown = ['state', 'ruleValidFrom', 'buildingKind'] as const

        if (shown.some((field) => typeof sent[field] !== 'string')) {
          throw new UnprocessableEntityException(unshown)
        }

        if (
          sent['state'] !== state.state ||
          (sent['buildingKind'] !== 'any' && sent['buildingKind'] !== site.buildingKind)
        ) {
          throw new ConflictException(changedSince)
        }

        const judged = stateDutyFrom(
          shippedStateLaw.inspections,
          {
            state: state.state,
            ruleKey: typeof sent['ruleKey'] === 'string' ? sent['ruleKey'] : '',
            buildingKind: site.buildingKind as SiteBuildingKind | null,
            systemKind: typeof sent['systemKind'] === 'string' ? sent['systemKind'] : '',
            intervalMonths: interval(sent['intervalMonths']),
          },
          today,
        )

        if ('problem' in judged) {
          throw new UnprocessableEntityException(judged.problem)
        }

        if (shown.some((field) => sent[field] !== judged.duty[field])) {
          throw new ConflictException(changedSince)
        }

        const installation = await installationOf(tx, site.id, sent['installationId'])
        const [created] = await tx
          .insert(siteStateDuties)
          .values({
            ...judged.duty,
            tenantId: identity.tenantId,
            siteId: site.id,
            installationId: installation?.id ?? null,
            lastInspectedOn: lastInspection(sent['lastInspectedOn'], today),
            takenOverOn: today,
          })
          .returning()

        if (!created) {
          throw new NotFoundException()
        }

        return entry(created, installation ?? null)
      })
    } catch (error) {
      throw isUniqueViolation(error, 'site_state_duties_one_living')
        ? new ConflictException(taken)
        : error
    }
  }

  /**
   * The last inspection, the installation it hangs on, and the interval where
   * the ordinance names none. What the ordinance said stays as it was taken
   * over: a duty of another version is removed and taken over anew.
   */
  @Patch(':id')
  @RequiresPermission('site.write')
  async update(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<SiteStateDutyEntry> {
    const sent = object(body)
    const today = todayInGermany()

    return this.database.forTenant(identity, async (tx) => {
      const site = await livingSite(tx, siteId)
      const duty = await livingDuty(tx, site.id, id)
      const changes: Partial<typeof siteStateDuties.$inferInsert> = {}

      if ('lastInspectedOn' in sent) {
        changes.lastInspectedOn = lastInspection(sent['lastInspectedOn'], today)
      }

      // None chosen is none, also of an installation that went away. Another
      // one is judged only where it changes: a duty whose installation went
      // away is saved with its other fields as it is, sent back as stored.
      if ('installationId' in sent) {
        const now = (await hungOn(tx, duty))?.id ?? null
        const wanted = sent['installationId'] === '' ? null : sent['installationId']

        if (wanted === null) {
          changes.installationId = null
        } else if (wanted !== now && wanted !== duty.installationId) {
          changes.installationId = (await installationOf(tx, site.id, wanted))?.id ?? null
        }
      }

      if ('intervalMonths' in sent) {
        const months = interval(sent['intervalMonths'])

        if (duty.intervalFromOrdinance) {
          if (months !== duty.intervalMonths) {
            throw new UnprocessableEntityException(
              'Die Frist steht in der Verordnung und lässt sich nicht ändern.',
            )
          }
        } else if (months === null || months < 1 || months > stateDutyLongestInterval) {
          throw new UnprocessableEntityException(
            `Die Frist ist in ganzen Monaten anzugeben, 1 bis ${stateDutyLongestInterval}.`,
          )
        } else {
          changes.intervalMonths = months
        }
      }

      if (Object.keys(changes).length === 0) {
        return entry(duty, await hungOn(tx, duty))
      }

      const [updated] = await tx
        .update(siteStateDuties)
        .set(changes)
        .where(eq(siteStateDuties.id, duty.id))
        .returning()

      if (!updated) {
        throw new NotFoundException()
      }

      return entry(updated, await hungOn(tx, updated))
    })
  }

  /** Removed by marking: its deadline drops, and the change stays in the history of the site. */
  @Delete(':id')
  @RequiresPermission('site.write')
  async remove(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('siteId') siteId: string,
    @Param('id') id: string,
  ): Promise<{ readonly id: string }> {
    return this.database.forTenant(identity, async (tx) => {
      const site = await livingSite(tx, siteId)
      const duty = await livingDuty(tx, site.id, id)

      await tx
        .update(siteStateDuties)
        .set({ deletedAt: new Date() })
        .where(eq(siteStateDuties.id, duty.id))

      return { id: duty.id }
    })
  }
}
