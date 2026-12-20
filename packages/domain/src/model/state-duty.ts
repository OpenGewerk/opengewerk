import { addMonths, type FederalState, type IsoDate } from '@opengewerk/platform-domain'
import {
  federalStateOfPostalCode,
  inForce,
  type StateLawBuildingKind,
  stateLawBuildingKinds,
  type StateLawInspectedSystem,
  type StateLawInspection,
  type StateLawInspector,
  type StateLawInstallationKind,
} from '@opengewerk/platform-domain/state-law'

import type { InstallationId, SiteId, SiteStateDutyId } from './identifier.js'

/**
 * The kinds of building a site may name (#1293): those of the inspection rules
 * of the states, without `any`, which is no kind of building but a rule for
 * all of them.
 */
export const siteBuildingKinds = stateLawBuildingKinds.filter(
  (kind): kind is Exclude<StateLawBuildingKind, 'any'> => kind !== 'any',
)

export type SiteBuildingKind = (typeof siteBuildingKinds)[number]

/** What a site is, in the singular, as its page names it. */
export const siteBuildingKindLabels: Readonly<Record<SiteBuildingKind, string>> = {
  high_rise: 'Hochhaus',
  retail: 'Verkaufsstätte',
  assembly: 'Versammlungsstätte',
  hospital: 'Krankenhaus',
  care: 'Einrichtung zur Pflege, Betreuung oder Unterbringung',
  accommodation: 'Beherbergungsstätte',
  school: 'Schule',
  garage: 'Mittel- oder Großgarage',
  industrial_hall: 'Hallenbau für Gewerbe oder Industrie',
  exhibition: 'Messebau oder Abfertigungsgebäude',
  escape_stairway: 'Gebäude mit Sicherheitstreppenraum',
  special: 'Sonstiger Sonderbau, Prüfung angeordnet',
}

/**
 * The state a site lies in (#1293): the one the office chose, or else the one
 * its postal code says, and none for a site abroad or where the code says
 * nothing. Decided by Moritz on 15.12.2026: set from the postal code,
 * changed by the office.
 */
export function siteFederalState(site: {
  readonly federalState?: string | null
  readonly postalCode?: string | null
  readonly country?: string | null
}): { readonly state: FederalState; readonly fromPostalCode: boolean } | null {
  if ((site.country ?? 'DE') !== 'DE') {
    return null
  }

  if (site.federalState !== null && site.federalState !== undefined && site.federalState !== '') {
    return { state: site.federalState as FederalState, fromPostalCode: false }
  }

  const state = federalStateOfPostalCode(site.postalCode)

  return state === null ? null : { state, fromPostalCode: true }
}

/** The longest a duty's interval may be set by the office, in months: twenty years. */
export const stateDutyLongestInterval = 240

/**
 * An inspection a state's ordinance asks for that the office took over for a
 * site (#1293, Feature-Gliederung 3.2). It keeps what the ordinance said on
 * the day it was taken over, its source, inspector, interval and how long the
 * reports are kept, so that a later version of the package changes no duty
 * the office already keeps. A deadline of the deadline engine follows it.
 *
 * Kept at the desk: it goes to no device.
 */
export interface SiteStateDuty {
  readonly id: SiteStateDutyId
  readonly siteId: SiteId
  /** The installation of the site the inspection hangs on, where the office chose one. */
  readonly installationId: InstallationId | null
  readonly state: FederalState
  /** The key of the entry in the package, with the day its version holds from. */
  readonly ruleKey: string
  readonly ruleValidFrom: IsoDate
  /** The kind of building it was taken over for, `any` where it holds for every building. */
  readonly buildingKind: StateLawBuildingKind
  readonly systemKind: StateLawInstallationKind
  /** Months between two inspections; set by the office where the ordinance names none. */
  readonly intervalMonths: number
  /** False where the ordinance names no interval and the office set it. */
  readonly intervalFromOrdinance: boolean
  readonly inspector: StateLawInspector
  readonly recurringBySkilledPerson: boolean
  /**
   * What the ordinance adds about the installation or who may inspect it, in
   * the words of the package on the day (#1308); null where it adds nothing,
   * and for a duty taken over before this was kept.
   */
  readonly systemNote: string | null
  readonly retentionYears: number | null
  readonly source: string
  readonly law: string
  /** The day of the last inspection, as the office typed it; none where it does not know. */
  readonly lastInspectedOn: IsoDate | null
  /** The day it was taken over, in Germany: without a last inspection it is due then. */
  readonly takenOverOn: IsoDate
}

/**
 * When a duty is due: an interval after the last inspection, and without one
 * on the day it was taken over (decided by Moritz on 15.12.2026).
 */
export function stateDutyDueOn(
  duty: Pick<SiteStateDuty, 'intervalMonths' | 'lastInspectedOn' | 'takenOverOn'>,
): IsoDate {
  return duty.lastInspectedOn === null
    ? duty.takenOverOn
    : addMonths(duty.lastInspectedOn, duty.intervalMonths)
}

/** One inspection the ordinance of the site's state suggests, not taken over yet. */
export interface StateDutySuggestion {
  readonly entry: StateLawInspection
  readonly system: StateLawInspectedSystem
  /**
   * True where the entry holds for every building in which building law asks
   * for the installation (`any`), and not for the kind the site names: the
   * office answers whether it does, the screen never claims it.
   */
  readonly conditional: boolean
  /** The size below which the site's kind is left out, as the ordinance says it. */
  readonly threshold: string | null
}

/**
 * The inspections the ordinances of a state ask for at a site of a kind, on a
 * day (#1293): each kind of installation of each entry in force there that
 * names the kind, or `any`, and that the office has not taken over yet. A
 * site of no kind gets only those of `any`. Where an entry names the kind
 * itself, its rule is the one that holds, and the same installation under
 * `any` is not asked again; nor is one the site already has a duty for.
 */
export function stateDutySuggestions(
  entries: readonly StateLawInspection[],
  state: FederalState,
  buildingKind: SiteBuildingKind | null,
  on: IsoDate,
  taken: readonly Pick<SiteStateDuty, 'state' | 'ruleKey' | 'systemKind'>[],
): readonly StateDutySuggestion[] {
  // A duty taken over under another state, before the office corrected the
  // site's state, settles nothing here: the keys of two states can be alike.
  const ofState = taken.filter((duty) => duty.state === state)
  const takenKeys = new Set(ofState.map((duty) => `${duty.ruleKey}:${duty.systemKind}`))
  // What the site already has a duty for, or a rule for its kind names, is
  // not asked again under the rule for every building.
  const settled = new Set<string>(ofState.map((duty) => duty.systemKind))
  const direct: StateDutySuggestion[] = []
  const conditional: StateDutySuggestion[] = []

  for (const entry of inForce(entries, state, on)) {
    const named = buildingKind !== null && entry.buildingKinds.includes(buildingKind)

    if (!named && !entry.buildingKinds.includes('any')) {
      continue
    }

    for (const system of entry.systems) {
      if (named) {
        settled.add(system.kind)
      }

      if (takenKeys.has(`${entry.key}:${system.kind}`)) {
        continue
      }

      const suggestion: StateDutySuggestion = {
        entry,
        system,
        conditional: !named,
        threshold:
          named && buildingKind !== null ? (entry.thresholds?.[buildingKind] ?? null) : null,
      }

      ;(named ? direct : conditional).push(suggestion)
    }
  }

  return [...direct, ...conditional.filter((suggestion) => !settled.has(suggestion.system.kind))]
}

/**
 * A duty the site already has, taken over once more for a further
 * installation of the same kind (#1304): two ventilation systems that went
 * into operation at different times are inspected on different days. What the
 * ordinance in force on the day says counts, not what the duty kept; null
 * where it asks this no more, or the site lies in another state by now.
 */
export function stateDutyOnceMore(
  entries: readonly StateLawInspection[],
  state: FederalState,
  buildingKind: SiteBuildingKind | null,
  on: IsoDate,
  duty: Pick<SiteStateDuty, 'state' | 'ruleKey' | 'systemKind'>,
): StateDutySuggestion | null {
  if (duty.state !== state) {
    return null
  }

  return (
    stateDutySuggestions(entries, state, buildingKind, on, []).find(
      (one) => one.entry.key === duty.ruleKey && one.system.kind === duty.systemKind,
    ) ?? null
  )
}

/**
 * What the office sends to take a suggestion over, judged against the entry
 * in force on the day (#1293). Answers the duty to keep, or the sentence why
 * not: an entry the state does not have on that day, a kind of building the
 * entry does not name, an installation the entry does not list, an interval
 * the office has to set and did not, or one it may not change.
 */
export function stateDutyFrom(
  entries: readonly StateLawInspection[],
  request: {
    readonly state: FederalState
    readonly ruleKey: string
    readonly buildingKind: SiteBuildingKind | null
    readonly systemKind: string
    readonly intervalMonths: number | null
  },
  on: IsoDate,
):
  | {
      readonly duty: Omit<
        SiteStateDuty,
        'id' | 'siteId' | 'installationId' | 'lastInspectedOn' | 'takenOverOn'
      >
    }
  | { readonly problem: string } {
  const entry = inForce(entries, request.state, on).find(
    (candidate) => candidate.key === request.ruleKey,
  )

  if (entry === undefined) {
    return { problem: 'Diese Verordnung gilt in diesem Land heute nicht.' }
  }

  const named = request.buildingKind !== null && entry.buildingKinds.includes(request.buildingKind)

  if (!named && !entry.buildingKinds.includes('any')) {
    return { problem: 'Die Verordnung nennt diese Gebäudeart nicht.' }
  }

  const system = entry.systems.find((candidate) => candidate.kind === request.systemKind)

  if (system === undefined) {
    return { problem: 'Die Verordnung nennt diese Anlage nicht.' }
  }

  let intervalMonths: number

  if (system.intervalMonths === null) {
    const typed = request.intervalMonths

    if (
      typed === null ||
      !Number.isInteger(typed) ||
      typed < 1 ||
      typed > stateDutyLongestInterval
    ) {
      return {
        problem: `Die Verordnung nennt keine Frist. Gib sie in ganzen Monaten an, 1 bis ${stateDutyLongestInterval}.`,
      }
    }

    intervalMonths = typed
  } else {
    if (request.intervalMonths !== null && request.intervalMonths !== system.intervalMonths) {
      return { problem: 'Die Frist steht in der Verordnung und lässt sich nicht ändern.' }
    }

    intervalMonths = system.intervalMonths
  }

  return {
    duty: {
      state: entry.state,
      ruleKey: entry.key,
      ruleValidFrom: entry.validFrom,
      buildingKind: named && request.buildingKind !== null ? request.buildingKind : 'any',
      systemKind: system.kind,
      intervalMonths,
      intervalFromOrdinance: system.intervalMonths !== null,
      inspector: system.inspector,
      recurringBySkilledPerson: system.recurringBySkilledPerson === true,
      systemNote: system.note ?? null,
      retentionYears: entry.retentionYears,
      source: entry.source,
      law: entry.law,
    },
  }
}

/** The earliest last inspection the office may type in. */
const earliestInspection = '1950-01-01'

/**
 * What is wrong with the day of a last inspection the office typed in, or
 * null when nothing is: none is fine, a day has to be one the calendar has,
 * not after today and not before 1950.
 */
export function lastInspectionProblem(value: unknown, today: IsoDate): string | null {
  if (value === null) {
    return null
  }

  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return 'Die letzte Prüfung ist kein Datum.'
  }

  const at = new Date(`${value}T00:00:00Z`)

  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value) {
    return 'Die letzte Prüfung ist kein Datum.'
  }

  if (value > today) {
    return 'Die letzte Prüfung liegt in der Zukunft.'
  }

  return value < earliestInspection ? 'Die letzte Prüfung liegt vor 1950.' : null
}

/**
 * What is wrong with the day of an inspection just made, or null when nothing
 * is (#1307): a day the calendar has, not after today, and after the last one
 * known, since an older one is no news and moves nothing on.
 */
export function newInspectionProblem(
  value: unknown,
  last: IsoDate | null,
  today: IsoDate,
): string | null {
  if (value === null || value === undefined || value === '') {
    return 'Es fehlt der Tag der Prüfung.'
  }

  const problem = lastInspectionProblem(value, today)

  if (problem !== null) {
    return problem.replace('Die letzte Prüfung', 'Der Tag der Prüfung')
  }

  return last !== null && (value as string) <= last
    ? `Am Objekt steht schon eine Prüfung vom ${last.split('-').reverse().join('.')}. Eine neue liegt danach; die eingetragene änderst du am Objekt.`
    : null
}

/** How a span of months reads: "3 Jahre", "18 Monate", "1 Monat". */
export function monthsText(months: number): string {
  if (months % 12 === 0) {
    return months === 12 ? '1 Jahr' : `${months / 12} Jahre`
  }

  return months === 1 ? '1 Monat' : `${months} Monate`
}
