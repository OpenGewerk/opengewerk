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
  newInspectionProblem,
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
import { lockInspectionDeadline, moveInspectionDeadline } from '../deadlines/state-inspection.js'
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
const takenForInstallation = 'Für diese Anlage ist die Prüfpflicht schon übernommen.'
const takenWithoutInstallation =
  'Ohne bestimmte Anlage ist die Prüfpflicht am Objekt schon übernommen. Wähle eine Anlage.'
const inspectedSince =
  'An dieser Prüfpflicht hat sich seitdem etwas geändert. Lade die Seite neu und sieh sie dir noch einmal an.'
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

/** The refusal of a second duty for the same installation, or for none; any other error as it came. */
function alreadyTaken(error: unknown): unknown {
  if (isUniqueViolation(error, 'site_state_duties_one_installation')) {
    return new ConflictException(takenForInstallation)
  }

  return isUniqueViolation(error, 'site_state_duties_one_without_installation')
    ? new ConflictException(takenWithoutInstallation)
    : error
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
 * against any change (`no key update`): its state and kind decide the duty,
 * and a change of either in the meantime waits until the duty is written; so
 * does another taking over at the site, which has to see this one (#1304).
 */
async function livingSite(
  tx: TenantTransaction,
  siteId: string,
  hold: 'key share' | 'no key update' = 'key share',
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
        const site = await livingSite(tx, siteId, 'no key update')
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

        // The note too: it says which installations are meant, and the package
        // may say so more closely without the law having another version. One
        // that names none showed none, as every dialog from before this did.
        if (
          shown.some((field) => sent[field] !== judged.duty[field]) ||
          (sent['systemNote'] ?? null) !== judged.duty.systemNote
        ) {
          throw new ConflictException(changedSince)
        }

        // A suggestion is taken over once. What the site has already comes
        // once more only where the office asked for a further installation
        // (#1304), and not because two of them had the suggestion open.
        if (sent['further'] !== true) {
          const [kept] = await tx
            .select({ id: siteStateDuties.id })
            .from(siteStateDuties)
            .where(
              and(
                eq(siteStateDuties.siteId, site.id),
                eq(siteStateDuties.state, judged.duty.state),
                eq(siteStateDuties.ruleKey, judged.duty.ruleKey),
                eq(siteStateDuties.systemKind, judged.duty.systemKind),
                isNull(siteStateDuties.deletedAt),
              ),
            )
            .limit(1)

          if (kept) {
            throw new ConflictException(taken)
          }
        }

        const installation = await installationOf(tx, site.id, sent['installationId'])

        if (sent['further'] === true && installation === null) {
          throw new UnprocessableEntityException(
            'Wähle die weitere Anlage, für die du die Prüfpflicht übernimmst.',
          )
        }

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
      throw alreadyTaken(error)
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
    const changed = this.database.forTenant(identity, async (tx) => {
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

    return changed.catch((error: unknown) => {
      throw alreadyTaken(error)
    })
  }

  /**
   * An inspection made (#1307): its day becomes the last one of the duty, and
   * the deadline moves to the next right away instead of with the next pass of
   * the engine, so that the list it was typed into shows it. The request names
   * the day that was due, as the dialog showed it: of two people who record
   * the same inspection, the second is told.
   */
  @Post(':id/inspections')
  @RequiresPermission('site.write')
  async inspected(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<SiteStateDutyEntry> {
    const sent = object(body)
    const today = todayInGermany()

    if (typeof sent['dueOn'] !== 'string') {
      throw new UnprocessableEntityException(
        'Für welche Fälligkeit die Prüfung ist, kam nicht mit. Lade die Seite neu und versuche es noch einmal.',
      )
    }

    return this.database.forTenant(identity, async (tx) => {
      const site = await livingSite(tx, siteId)
      const duty = await livingDuty(tx, site.id, id)

      if (entry(duty, null).dueOn !== sent['dueOn']) {
        throw new ConflictException(inspectedSince)
      }

      const day = sent['inspectedOn']
      const problem = newInspectionProblem(day, duty.lastInspectedOn as IsoDate | null, today)

      if (problem !== null) {
        throw new UnprocessableEntityException(problem)
      }

      const deadline = await lockInspectionDeadline(tx, duty.id)
      const [updated] = await tx
        .update(siteStateDuties)
        .set({ lastInspectedOn: day as IsoDate })
        .where(eq(siteStateDuties.id, duty.id))
        .returning()

      if (!updated) {
        throw new NotFoundException()
      }

      const answer = entry(updated, await hungOn(tx, updated))

      await moveInspectionDeadline(tx, deadline, day as IsoDate, answer.dueOn)

      return answer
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
