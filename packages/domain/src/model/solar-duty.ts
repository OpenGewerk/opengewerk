import { type FederalState, type IsoDate, nationwide } from '@opengewerk/platform-domain'
import {
  shippedStateLaw,
  type SolarTrigger,
  solarTriggers,
  type SolarUse,
  type StateLawSolar,
} from '@opengewerk/platform-domain/state-law'
import type { VatRate } from '../rules/tax.js'
import type { DocumentKind } from './document.js'

/**
 * The solar duty of a state in a quote for a PV system (#1295, section 5.1
 * of the feature outline): information for the talk with the customer. Whether the
 * duty holds for the building, the business decides; the hint only says what
 * the law of the state and of the federation ask for each occasion.
 */

/**
 * Whether a quote is about a PV system. The installation says it where the
 * quote has one: a PV system is, a storage or a wallbox is not, even with
 * lines at the zero rate, which a storage also takes. Without an installation
 * a line at the zero rate stands for the plant, as section 12 (3) UStG gives
 * that rate to nothing but PV systems and their storage.
 */
export function quoteIsForPv(
  kind: DocumentKind,
  installationKind: string | null,
  rates: readonly VatRate[],
): boolean {
  if (kind !== 'quote') {
    return false
  }

  return installationKind === null ? rates.includes('zero') : installationKind === 'pv_system'
}

/**
 * The duties that a building in a state, planned on a day, can fall under, the
 * state's own and after them the federal ones: those in force, and those that
 * hold from a later day, since a quote is written before the building
 * application and the work. One that ended before the day is left out. The
 * federal ones have no end, so no state is without any.
 */
export function solarDutiesOf(state: FederalState, on: IsoDate): readonly StateLawSolar[] {
  const open = shippedStateLaw.solar.filter(
    (entry) => entry.validUntil === null || on <= entry.validUntil,
  )

  return [
    ...open.filter((entry) => entry.state === state),
    ...open.filter((entry) => entry.state === nationwide),
  ]
}

/** The occasions the duties know, in the order of the law's list. */
export function solarOccasions(duties: readonly StateLawSolar[]): readonly SolarTrigger[] {
  return solarTriggers.filter((trigger) => duties.some((duty) => duty.trigger === trigger))
}

/** The duties for one occasion. */
export function solarDutiesFor(
  duties: readonly StateLawSolar[],
  trigger: SolarTrigger,
): readonly StateLawSolar[] {
  return duties.filter((duty) => duty.trigger === trigger)
}

export const solarTriggerLabels: Readonly<Record<SolarTrigger, string>> = {
  new_building: 'Neubau',
  roof_renovation: 'Dachsanierung',
  new_parking: 'Neuer Parkplatz',
  parking_renovation: 'Sanierung eines Parkplatzes',
  parking_extension: 'Erweiterung eines Parkplatzes',
  solar_ready: 'Neubau, für Photovoltaik vorbereitet',
  existing_building: 'Bestehendes Gebäude',
}

const parkingTriggers: readonly SolarTrigger[] = [
  'new_parking',
  'parking_renovation',
  'parking_extension',
]

const buildingUseLabels: Readonly<Record<SolarUse, string>> = {
  any: 'Alle Gebäude',
  residential: 'Wohngebäude',
  non_residential: 'Nichtwohngebäude',
  commercial: 'Gewerblich genutzte Gebäude',
  public: 'Öffentliche Gebäude',
  non_public: 'Nicht öffentliche Gebäude',
  state_owned: 'Gebäude des Landes',
}

const parkingUseLabels: Readonly<Record<SolarUse, string>> = {
  any: 'Alle Parkplätze',
  residential: 'Parkplätze an Wohngebäuden',
  non_residential: 'Parkplätze an Nichtwohngebäuden',
  commercial: 'Gewerblich genutzte Parkplätze',
  public: 'Öffentliche Parkplätze',
  non_public: 'Nicht öffentliche Parkplätze',
  state_owned: 'Parkplätze des Landes',
}

/** Whom a duty is for, in the words of its occasion: buildings or car parks. */
export function solarUseLabel(trigger: SolarTrigger, use: SolarUse): string {
  return (parkingTriggers.includes(trigger) ? parkingUseLabels : buildingUseLabels)[use]
}

function percent(basisPoints: number): string {
  return `${(basisPoints / 100).toLocaleString('de-DE', { maximumFractionDigits: 2 })} %`
}

/**
 * The limits and the share of a duty as sentences, each only where the law
 * names it: the area or the parking spaces from which it holds, the least
 * share of the area, and the proof with its months.
 */
export function solarDutyFacts(duty: StateLawSolar): readonly string[] {
  const facts: string[] = []

  if (duty.roofOnly === true) {
    facts.push(
      'Das Dach ist dabei statisch und technisch für Solaranlagen vorzubereiten, mehr verlangt dieser Eintrag nicht.',
    )
  }

  if (duty.area !== null) {
    const basis = duty.area.basis === 'roof' ? 'Dachfläche' : 'Nutzfläche'
    facts.push(
      duty.area.comparison === 'over'
        ? `Bei mehr als ${String(duty.area.squareMetres)} m² ${basis}.`
        : `Ab ${String(duty.area.squareMetres)} m² ${basis}.`,
    )
  }

  if (duty.coveredOnly === true) {
    facts.push('Nur überdachte Parkplätze, die an ein Gebäude angrenzen.')
  }

  if (duty.parkingSpacesOver !== null) {
    facts.push(
      duty.trigger === 'parking_extension'
        ? `Bei mehr als ${String(duty.parkingSpacesOver)} neuen Stellplätzen.`
        : `Bei mehr als ${String(duty.parkingSpacesOver)} Stellplätzen.`,
    )
  }

  if (duty.shareBasisPoints !== null) {
    facts.push(
      duty.shareOf === undefined
        ? `Mindestanteil der Fläche: ${percent(duty.shareBasisPoints)}.`
        : `Mindestanteil: ${percent(duty.shareBasisPoints)} ${duty.shareOf}.`,
    )
  }

  if (duty.proofMonths !== null) {
    facts.push(
      `Nachweis spätestens ${String(duty.proofMonths)} ${duty.proofMonths === 1 ? 'Monat' : 'Monate'} nach Fertigstellung.`,
    )
  }

  return facts
}
