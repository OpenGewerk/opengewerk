import type { IsoDate } from '../model/identifier.js'
import { isCalendarDay } from './calendar-day.js'
import { type FederalState, federalStates, nationwide, RuleError, type RuleScope } from './rule.js'
import educationLeave from './state-law/education-leave.json' with { type: 'json' }
import inspections from './state-law/inspections.json' with { type: 'json' }
import smokeAlarms from './state-law/smoke-alarms.json' with { type: 'json' }
import solar from './state-law/solar.json' with { type: 'json' }
import { checkedHolidays, type StateHolidayPackage, stateHolidays } from './state-holidays.js'
import type { RuleRecord } from './rule.js'

/**
 * The law of the federal states that more than one application reads (ADR
 * 0018): the public holidays, the inspections building law prescribes for
 * technical installations, the smoke alarms in the building codes, the duty
 * to put solar panels on a roof and the paid leave for further education.
 *
 * Every entry names the state it holds in, the day it holds from and, where
 * the law ends, the last day it holds; and the paragraph it comes from. What
 * an application makes of it is the application's business: which records it
 * hangs an inspection on, whom it reminds and how it counts a day of leave.
 * Nothing here knows a record of an application, and no sentence in the data
 * names one.
 *
 * An entry whose check is still open says so (`reviewed: false`): it was read
 * at its official source, and a question in its note or an older text nobody
 * could read stands in the way. `reviewed: true` means that the entry was held
 * against the source a second time and released; the note of the package says
 * when, and it is no legal advice.
 */

/** One state's package, as it sits in the repository. */
interface StateLawFile<Entry> {
  readonly package: string
  readonly note: string
  /** The day the entries were read at their official sources. */
  readonly researched: IsoDate
  readonly entries: readonly Entry[]
}

/** What every entry carries, whatever it is about. */
export interface StateLawEntry<Scope extends RuleScope = FederalState> {
  readonly key: string
  /** The state it holds in, or the whole country where a package knows such an entry. */
  readonly state: Scope
  readonly validFrom: IsoDate
  /** Inclusive, the way a law reads; empty while it is in force. */
  readonly validUntil: IsoDate | null
  /** The paragraphs, the way a person looks them up. */
  readonly source: string
  /** The law with its date and where it was announced. */
  readonly law: string
  /** False until the reading has been checked a second time at its source and released. */
  readonly reviewed: boolean
  /** German, because whoever reads it is deciding whether it is right. */
  readonly note?: string
}

// --- Inspections of technical installations --------------------------------

/**
 * The kinds of building a state's inspection rules name. They follow the
 * special buildings of the model building code; a state that does not limit
 * its rules to special buildings names `any`. `special` are the special
 * buildings without a name of their own; when the rules reach them is in
 * `thresholds`, since every state says it differently.
 */
export const stateLawBuildingKinds = [
  'high_rise',
  'retail',
  'assembly',
  'hospital',
  'care',
  'accommodation',
  'school',
  'garage',
  'industrial_hall',
  'exhibition',
  'escape_stairway',
  'special',
  'any',
] as const

export type StateLawBuildingKind = (typeof stateLawBuildingKinds)[number]

export const stateLawBuildingKindLabels: Readonly<Record<StateLawBuildingKind, string>> = {
  high_rise: 'Hochhäuser',
  retail: 'Verkaufsstätten',
  assembly: 'Versammlungsstätten',
  hospital: 'Krankenhäuser',
  care: 'Einrichtungen zur Pflege, Betreuung oder Unterbringung',
  accommodation: 'Beherbergungsstätten',
  school: 'Schulen',
  garage: 'Mittel- und Großgaragen',
  industrial_hall: 'Hallenbauten für Gewerbe und Industrie',
  exhibition: 'Messebauten und Abfertigungsgebäude',
  escape_stairway: 'Gebäude mit Sicherheitstreppenräumen',
  special: 'Sonstige Sonderbauten',
  any: 'Alle Gebäude, wenn die Anlage bauordnungsrechtlich gefordert ist',
}

/** The kinds of technical installation the inspection rules name. */
export const stateLawInstallationKinds = [
  'ventilation',
  'garage_ventilation',
  'co_warning',
  'smoke_extraction',
  'natural_smoke_extraction',
  'pressurisation',
  'automatic_extinguishing',
  'manual_extinguishing',
  'fire_alarm',
  'manual_fire_alarm',
  'alarm',
  'manual_alarm',
  'safety_power_supply',
  'safety_lighting',
  'electrical_installation',
  'lightning_protection',
  'hold_open_device',
  'door_locking',
  'sliding_door',
  'smoke_curtain',
  'fire_door',
  'fire_damper',
  'portable_extinguisher',
] as const

export type StateLawInstallationKind = (typeof stateLawInstallationKinds)[number]

export const stateLawInstallationKindLabels: Readonly<Record<StateLawInstallationKind, string>> = {
  ventilation: 'Lüftungsanlagen',
  garage_ventilation: 'Maschinelle Lüftung geschlossener Garagen',
  co_warning: 'CO-Warnanlagen',
  smoke_extraction: 'Rauchabzugsanlagen',
  natural_smoke_extraction: 'Natürliche Rauchabzugsanlagen',
  pressurisation: 'Druckbelüftungsanlagen',
  automatic_extinguishing: 'Selbsttätige Feuerlöschanlagen',
  manual_extinguishing: 'Nichtselbsttätige Feuerlöschanlagen',
  fire_alarm: 'Brandmeldeanlagen',
  manual_fire_alarm: 'Brandmeldeanlagen mit nichtautomatischen Meldern',
  alarm: 'Alarmierungsanlagen',
  manual_alarm: 'Nichtautomatische Alarmierungseinrichtungen',
  safety_power_supply: 'Sicherheitsstromversorgung',
  safety_lighting: 'Sicherheitsbeleuchtung',
  electrical_installation: 'Elektrische Anlagen',
  lightning_protection: 'Blitzschutzanlagen',
  hold_open_device: 'Feststellanlagen von Feuer- und Rauchschutztüren',
  door_locking: 'Elektrische Verriegelungen von Türen in Rettungswegen',
  sliding_door: 'Automatische Schiebetüren in Rettungswegen',
  smoke_curtain: 'Schutzvorhänge',
  fire_door: 'Feuerschutzabschlüsse',
  fire_damper: 'Brandschutzklappen in Lüftungsanlagen',
  portable_extinguisher: 'Tragbare Feuerlöscher',
}

/**
 * Who may inspect: a certified expert recognised by building law
 * (Prüfsachverständiger), an expert recognised under an older ordinance
 * (anerkannter Sachverständiger), or a skilled person (Sachkundiger), which in
 * some states includes a craftsman with years of practice.
 */
export const stateLawInspectors = [
  'certified_expert',
  'recognised_expert',
  'skilled_person',
] as const

export type StateLawInspector = (typeof stateLawInspectors)[number]

export const stateLawInspectorLabels: Readonly<Record<StateLawInspector, string>> = {
  certified_expert: 'Prüfsachverständige für technische Anlagen',
  recognised_expert: 'Anerkannte Sachverständige',
  skilled_person: 'Sachkundige',
}

/** One kind of installation in an inspection rule, with its own interval and inspector. */
export interface StateLawInspectedSystem {
  readonly kind: StateLawInstallationKind
  /**
   * What it is called in place of its kind, where another entry of the state
   * asks for the same kind in the same buildings, or where the state means only
   * a part of the kind: `stateLawSystemName`.
   */
  readonly name?: string
  /**
   * The longest time between two recurring inspections. None where the law
   * asks for recurring inspections by a skilled person without naming a time.
   */
  readonly intervalMonths: number | null
  readonly inspector: StateLawInspector
  /** Whether a skilled person may do the recurring inspection instead. */
  readonly recurringBySkilledPerson?: boolean
  readonly note?: string
}

/**
 * An inspection rule of a state: which installations in which buildings are
 * inspected before they are first used, after an essential change and again
 * within an interval, and how long the reports of the recurring inspections
 * are kept.
 */
export interface StateLawInspection extends StateLawEntry {
  readonly buildingKinds: readonly StateLawBuildingKind[]
  /** Thresholds below which a kind of building is left out, by kind. */
  readonly thresholds?: Readonly<Partial<Record<StateLawBuildingKind, string>>>
  readonly systems: readonly StateLawInspectedSystem[]
  /** Years the reports of the recurring inspections are kept, none where the law names none. */
  readonly retentionYears: number | null
}

// --- Smoke alarms ----------------------------------------------------------

/**
 * Which rooms a building code wants a smoke alarm in: in dwellings the
 * bedrooms, children's rooms and the hallways that lead to rooms people stay
 * in; in dwellings every room people stay in but the kitchen; or every room
 * in any building in which people sleep as intended.
 */
export const smokeAlarmRooms = [
  'dwelling_sleeping',
  'dwelling_all_but_kitchen',
  'sleeping_anywhere',
] as const

export type SmokeAlarmRooms = (typeof smokeAlarmRooms)[number]

/**
 * Who keeps the alarms working: whoever lives there, whoever lives there
 * unless the owner takes it on, whoever runs the unit unless the owner takes
 * it on, or the law does not say.
 */
export const smokeAlarmReadiness = [
  'occupant',
  'occupant_unless_owner',
  'operator_unless_owner',
  'unregulated',
] as const

export type SmokeAlarmReadiness = (typeof smokeAlarmReadiness)[number]

export interface StateLawSmokeAlarms extends StateLawEntry {
  readonly rooms: SmokeAlarmRooms
  /** Rooms people sleep in outside dwellings, where a state reaches past them. */
  readonly beyondDwellings: boolean
  /** Which rooms those are, where they are not simply all of them. */
  readonly beyondWhere?: string
  /** Who keeps the alarms working in dwellings, or everywhere where a state does not tell them apart. */
  readonly readiness: SmokeAlarmReadiness
  /** Who keeps them working outside dwellings, where a state reaches past them; none otherwise. */
  readonly readinessBeyondDwellings: SmokeAlarmReadiness | null
  /** The last day existing dwellings had to be equipped, where the text still names it. */
  readonly retrofitUntil: IsoDate | null
}

// --- Solar panels ----------------------------------------------------------

/**
 * What sets off a duty to put solar panels up; `existing_building` is a duty
 * without any building work, such as the one a state lays on its own roofs.
 */
export const solarTriggers = [
  'new_building',
  'roof_renovation',
  'new_parking',
  'parking_renovation',
  'parking_extension',
  'solar_ready',
  'existing_building',
] as const

export type SolarTrigger = (typeof solarTriggers)[number]

/** Which buildings a duty is for; `state_owned` are those the state itself owns. */
export const solarUses = [
  'any',
  'residential',
  'non_residential',
  'commercial',
  'public',
  'non_public',
  'state_owned',
] as const

export type SolarUse = (typeof solarUses)[number]

/** Whether a limit counts the value itself: more than it, or at least it. */
export const solarAreaComparisons = ['over', 'at_least'] as const

export type SolarAreaComparison = (typeof solarAreaComparisons)[number]

/** Which area the limit measures: the roof, or the usable floor area of the building. */
export const solarAreaBases = ['roof', 'usable'] as const

export type SolarAreaBasis = (typeof solarAreaBases)[number]

export interface SolarArea {
  readonly squareMetres: number
  readonly comparison: SolarAreaComparison
  readonly basis: SolarAreaBasis
}

/**
 * A duty of a state, or of the federation for every state (`DE`): federal law
 * holds beside the law of the states since 2027 (section 106 GModG).
 */
export interface StateLawSolar extends StateLawEntry<RuleScope> {
  readonly trigger: SolarTrigger
  readonly use: SolarUse
  /** A duty, or what the law only says should happen. */
  readonly binding: boolean
  /**
   * The day the duty itself began, where this version only changed what it asks
   * for and an earlier one has the duty already.
   */
  readonly dutySince?: IsoDate
  /** The least share of the area to cover, in basis points, where the law names one. */
  readonly shareBasisPoints: number | null
  /** What the share is measured by, as the rest of "60 % …", where the entry says it. */
  readonly shareOf?: string
  /** That the roof is only to be made fit for panels, and none have to go up with it. */
  readonly roofOnly?: true
  /**
   * The parking spaces a parking duty holds above (more than this many); for
   * an extension the spaces it adds, otherwise the spaces of the car park.
   */
  readonly parkingSpacesOver: number | null
  /** That only a roofed car park counts which adjoins a building. */
  readonly coveredOnly?: true
  /** The roof or usable area from which a building duty holds, where the law names one. */
  readonly area: SolarArea | null
  /** Months after completion by which the panels are to be proven, where the law asks for it. */
  readonly proofMonths: number | null
}

// --- Leave for further education -------------------------------------------

/**
 * Where a period of leave starts: every calendar year, two years from an odd
 * year, two years from the year of the first leave, two years from the year
 * someone first works in the state, or two years from the year after someone
 * was taken on.
 */
export const educationLeavePeriodStarts = [
  'calendar_year',
  'odd_year',
  'first_leave',
  'first_employment',
  'year_after_entry',
] as const

export type EducationLeavePeriodStart = (typeof educationLeavePeriodStarts)[number]

/**
 * When a request counts as granted because the employer did not answer in
 * time: a number of weeks after the request, a number of weeks before the
 * course begins, or never.
 */
export const educationLeaveDeemedGranted = ['after_request', 'before_start', 'never'] as const

export type EducationLeaveDeemedGranted = (typeof educationLeaveDeemedGranted)[number]

export interface StateLawEducationLeave extends StateLawEntry {
  /** Working days in a period, for someone who works five days a week. */
  readonly days: number
  readonly periodYears: 1 | 2
  readonly periodStart: EducationLeavePeriodStart
  /** Months of employment before the first leave. */
  readonly waitingMonths: number
  /** Weeks before the course by which the employer is told at the latest. */
  readonly noticeWeeks: number
  readonly deemedGranted: EducationLeaveDeemedGranted
  /** The weeks of `deemedGranted`, none for `never`. */
  readonly deemedGrantedWeeks: number | null
  /** What keeps a request from counting as granted although nobody answered. */
  readonly deemedGrantedUnless: readonly EducationLeaveDeemedGrantedUnless[]
  /** Whether someone taken on in the second year of a period of two has half of it. */
  readonly halfInSecondYear: boolean
  /** Where the law says so, the size of an employer at which there is no claim. */
  readonly noClaim: EducationLeaveNoClaim | null
  /** The grounds with a number the law names for turning a request down. */
  readonly refusals: readonly EducationLeaveRefusal[]
}

/** That the arbitration board the law sets up was called. */
export const educationLeaveDeemedGrantedUnless = ['arbitration'] as const

export type EducationLeaveDeemedGrantedUnless = (typeof educationLeaveDeemedGrantedUnless)[number]

/**
 * How the law counts a small employer: fewer people than the number, or at
 * most that many. Part-timers count in part, so the count need not be whole.
 */
export const educationLeaveNoClaimComparisons = ['below', 'at_most'] as const

export type EducationLeaveNoClaimComparison = (typeof educationLeaveNoClaimComparisons)[number]

export interface EducationLeaveNoClaim {
  readonly employees: number
  readonly comparison: EducationLeaveNoClaimComparison
}

/**
 * What a law counts for a ground to turn a request down (#1314):
 * the people employed; the share of the leave everybody is entitled to in the
 * year that is taken or granted; the share of the people who took leave in
 * the year, or who claimed it, taken yet or not; the days of leave in the
 * year for each person; or those days altogether.
 */
export const educationLeaveRefusalMeasures = [
  'employees',
  'entitlement_share',
  'people_share',
  'claimed_share',
  'days_per_person',
  'days',
] as const

export type EducationLeaveRefusalMeasure = (typeof educationLeaveRefusalMeasures)[number]

/** Whether the ground holds below the threshold, from it on, or only above it. */
export const educationLeaveRefusalComparisons = ['below', 'reached', 'exceeded'] as const

export type EducationLeaveRefusalComparison = (typeof educationLeaveRefusalComparisons)[number]

/**
 * A ground to turn a request down, or to owe none, with the number the law
 * names. What a law calls an urgent operational ground without a number is in
 * the note and not here: nothing can be counted from it.
 */
export interface EducationLeaveRefusal {
  /** Whether the employer may refuse, or there is no claim then. */
  readonly effect: 'refusal' | 'no_claim'
  readonly measure: EducationLeaveRefusalMeasure
  readonly comparison: EducationLeaveRefusalComparison
  /** So many, for each `per`: 10 of 100 in a share, 5 days for 2 people. */
  readonly count: number
  readonly per: number
  /** Only for an employer with more people than this, where the law says so. */
  readonly employersOver: number | null
  /** Only for an employer with at most this many. */
  readonly employersUpTo: number | null
  /** The people the law counts: all employed, or those entitled to leave. */
  readonly people: 'employed' | 'entitled'
  /** The day of the year they are counted on, as month and day, where it names one. */
  readonly countedOn: string | null
  /** How part-timers count, by the hours of their week, where it says so. */
  readonly partTime: readonly {
    readonly upToHours: number
    /** Where the hours themselves count in full: "less than 30" and not "up to 30". */
    readonly below?: boolean
    readonly counts: number
  }[]
  /** Whether apprentices are left out of the count. */
  readonly withoutApprentices: boolean
  /**
   * Where the law lets a person take the leave of several years together and
   * counts it with at most so many days: 10 in Brandenburg and Berlin. Nothing where the
   * law names no such limit.
   */
  readonly combinedUpToDays: number | null
  /** Whose request may not be turned down on this ground. */
  readonly notAgainst: readonly EducationLeaveExempt[]
}

/** Who a law exempts from a ground: apprentices, and people in a dual course of study. */
export const educationLeaveExempt = ['apprentices', 'dual_students'] as const

export type EducationLeaveExempt = (typeof educationLeaveExempt)[number]

// --- Loading and checking --------------------------------------------------

export interface StateLaw {
  readonly holidays: readonly RuleRecord[]
  readonly inspections: readonly StateLawInspection[]
  readonly smokeAlarms: readonly StateLawSmokeAlarms[]
  readonly solar: readonly StateLawSolar[]
  readonly educationLeave: readonly StateLawEducationLeave[]
}

const isDay = isCalendarDay

/** Whether a value read from JSON is a boolean, which a string "false" is not. */
function isBoolean(value: unknown): boolean {
  return value === true || value === false
}

function check(condition: boolean, message: string): void {
  if (!condition) {
    throw new RuleError(message)
  }
}

function checkEntry(entry: StateLawEntry<RuleScope>, where: string, federal = false): void {
  const name = `${where} ${entry.key} (${entry.state})`

  check(
    entry.key.length > 0 && !entry.key.includes('.'),
    `${name}: Der Schlüssel ist leer oder hat einen Punkt.`,
  )
  check(
    (federalStates as readonly string[]).includes(entry.state) ||
      (federal && entry.state === nationwide),
    `${name}: ${entry.state} ist kein Land.`,
  )
  check(isDay(entry.validFrom), `${name}: validFrom ist kein Tag.`)
  check(
    entry.validUntil === null || (isDay(entry.validUntil) && entry.validFrom <= entry.validUntil),
    `${name}: validUntil ist kein Tag oder liegt vor validFrom.`,
  )
  check(entry.source.trim().length > 0, `${name}: Die Fundstelle fehlt.`)
  check(entry.law.trim().length > 0, `${name}: Das Gesetz fehlt.`)
  check(isBoolean(entry.reviewed), `${name}: reviewed ist weder true noch false.`)
}

function overlapping<Entry extends StateLawEntry<RuleScope>>(
  entries: readonly Entry[],
  where: string,
): void {
  const byKey = new Map<string, Entry[]>()

  for (const entry of entries) {
    byKey.set(`${entry.state}:${entry.key}`, [
      ...(byKey.get(`${entry.state}:${entry.key}`) ?? []),
      entry,
    ])
  }

  for (const [key, sharing] of byKey) {
    const ordered = [...sharing].sort((left, right) => (left.validFrom < right.validFrom ? -1 : 1))

    for (let index = 1; index < ordered.length; index += 1) {
      const earlier = ordered[index - 1]
      const later = ordered[index]

      check(
        !earlier || !later || (earlier.validUntil !== null && earlier.validUntil < later.validFrom),
        `${where} ${key}: Zwei Fassungen gelten gleichzeitig.`,
      )
    }
  }
}

function oneOf<Value extends string>(
  value: string,
  values: readonly Value[],
  message: string,
): void {
  check((values as readonly string[]).includes(value), message)
}

function wholeOrNull(value: number | null, message: string): void {
  check(value === null || (Number.isInteger(value) && value > 0), message)
}

/**
 * Refuses two entries of a state that ask for the same kind of installation
 * in the same kind of building at the same time under one name: both duties
 * at a site would read the same, and an inspection is soon recorded at the
 * wrong one. An entry for any building meets every other one.
 */
function checkNamesApart(entries: readonly StateLawInspection[]): void {
  entries.forEach((entry, index) => {
    for (const other of entries.slice(index + 1)) {
      const meet =
        entry.state === other.state &&
        entry.key !== other.key &&
        (entry.validUntil === null || other.validFrom <= entry.validUntil) &&
        (other.validUntil === null || entry.validFrom <= other.validUntil) &&
        (entry.buildingKinds.includes('any') ||
          other.buildingKinds.includes('any') ||
          entry.buildingKinds.some((kind) => other.buildingKinds.includes(kind)))

      for (const { kind } of meet ? entry.systems : []) {
        check(
          !other.systems.some((system) => system.kind === kind) ||
            stateLawSystemName(entries, entry.state, entry.key, kind) !==
              stateLawSystemName(entries, other.state, other.key, kind),
          `Prüfpflichten ${entry.key} und ${other.key} (${entry.state}): ${kind} heißt in beiden gleich.`,
        )
      }
    }
  })
}

/**
 * The law of the states as shipped, checked. A mistake in a package stops
 * whoever loads it at once, with the entry and what is wrong, instead of
 * answering a question with it later.
 */
export function stateLawOf(files: {
  readonly holidays: StateHolidayPackage
  readonly inspections: StateLawFile<StateLawInspection>
  readonly smokeAlarms: StateLawFile<StateLawSmokeAlarms>
  readonly solar: StateLawFile<StateLawSolar>
  readonly educationLeave: StateLawFile<StateLawEducationLeave>
}): StateLaw {
  for (const entry of files.inspections.entries) {
    checkEntry(entry, 'Prüfpflicht')
    check(
      entry.buildingKinds.length > 0,
      `Prüfpflicht ${entry.key} (${entry.state}): Keine Gebäudeart.`,
    )
    check(entry.systems.length > 0, `Prüfpflicht ${entry.key} (${entry.state}): Keine Anlage.`)

    for (const kind of entry.buildingKinds) {
      oneOf(
        kind,
        stateLawBuildingKinds,
        `Prüfpflicht ${entry.key} (${entry.state}): ${kind} ist keine Gebäudeart.`,
      )
    }

    check(
      new Set(entry.buildingKinds).size === entry.buildingKinds.length,
      `Prüfpflicht ${entry.key} (${entry.state}): Eine Gebäudeart steht zweimal.`,
    )

    for (const [kind, threshold] of Object.entries(entry.thresholds ?? {})) {
      check(
        (entry.buildingKinds as readonly string[]).includes(kind),
        `Prüfpflicht ${entry.key} (${entry.state}): Die Schwelle für ${kind} gehört zu keiner ihrer Gebäudearten.`,
      )
      check(
        typeof threshold === 'string' && threshold.trim().length > 0,
        `Prüfpflicht ${entry.key} (${entry.state}): Die Schwelle für ${kind} ist kein Text.`,
      )
    }

    const kinds = entry.systems.map((system) => system.kind)

    check(
      new Set(kinds).size === kinds.length,
      `Prüfpflicht ${entry.key} (${entry.state}): Eine Anlage steht zweimal.`,
    )

    for (const installation of entry.systems) {
      oneOf(
        installation.kind,
        stateLawInstallationKinds,
        `Prüfpflicht ${entry.key} (${entry.state}): ${installation.kind} ist keine Anlage.`,
      )
      oneOf(
        installation.inspector,
        stateLawInspectors,
        `Prüfpflicht ${entry.key} (${entry.state}): ${installation.inspector} prüft nicht.`,
      )
      check(
        installation.intervalMonths === null
          ? installation.inspector === 'skilled_person'
          : Number.isInteger(installation.intervalMonths) && installation.intervalMonths > 0,
        `Prüfpflicht ${entry.key} (${entry.state}): Die Frist von ${installation.kind} ist keine Zahl von Monaten, und ohne Frist prüfen nur Sachkundige.`,
      )
      check(
        installation.name === undefined ||
          (typeof installation.name === 'string' && installation.name.trim().length > 0),
        `Prüfpflicht ${entry.key} (${entry.state}): Der Name von ${installation.kind} ist kein Text.`,
      )
      check(
        installation.recurringBySkilledPerson === undefined ||
          isBoolean(installation.recurringBySkilledPerson),
        `Prüfpflicht ${entry.key} (${entry.state}): recurringBySkilledPerson von ${installation.kind} ist weder true noch false.`,
      )
    }

    wholeOrNull(
      entry.retentionYears,
      `Prüfpflicht ${entry.key} (${entry.state}): Die Aufbewahrung ist keine Zahl von Jahren.`,
    )
  }

  checkNamesApart(files.inspections.entries)

  for (const entry of files.smokeAlarms.entries) {
    checkEntry(entry, 'Rauchwarnmelder')
    oneOf(
      entry.rooms,
      smokeAlarmRooms,
      `Rauchwarnmelder ${entry.key} (${entry.state}): ${entry.rooms} sind keine Räume.`,
    )
    oneOf(
      entry.readiness,
      smokeAlarmReadiness,
      `Rauchwarnmelder ${entry.key} (${entry.state}): ${entry.readiness} ist keine Zuständigkeit.`,
    )
    check(
      entry.retrofitUntil === null || isDay(entry.retrofitUntil),
      `Rauchwarnmelder ${entry.key} (${entry.state}): retrofitUntil ist kein Tag.`,
    )
    check(
      isBoolean(entry.beyondDwellings),
      `Rauchwarnmelder ${entry.key} (${entry.state}): beyondDwellings ist weder true noch false.`,
    )
    check(
      entry.beyondDwellings === (entry.readinessBeyondDwellings !== null),
      `Rauchwarnmelder ${entry.key} (${entry.state}): Nur wer über Wohnungen hinausreicht, nennt, wer dort zuständig ist, und jeder solche nennt es.`,
    )
    check(
      entry.beyondWhere === undefined ||
        (entry.beyondDwellings &&
          typeof entry.beyondWhere === 'string' &&
          entry.beyondWhere.trim().length > 0),
      `Rauchwarnmelder ${entry.key} (${entry.state}): Welche Räume außerhalb von Wohnungen gemeint sind, sagt nur ein Eintrag, der über sie hinausreicht, und als Text.`,
    )
    if (entry.readinessBeyondDwellings !== null) {
      oneOf(
        entry.readinessBeyondDwellings,
        smokeAlarmReadiness,
        `Rauchwarnmelder ${entry.key} (${entry.state}): ${entry.readinessBeyondDwellings} ist keine Zuständigkeit.`,
      )
    }
  }

  for (const entry of files.solar.entries) {
    checkEntry(entry, 'Solarpflicht', true)
    check(
      isBoolean(entry.binding),
      `Solarpflicht ${entry.key} (${entry.state}): binding ist weder true noch false.`,
    )
    oneOf(
      entry.trigger,
      solarTriggers,
      `Solarpflicht ${entry.key} (${entry.state}): ${entry.trigger} ist kein Anlass.`,
    )
    oneOf(
      entry.use,
      solarUses,
      `Solarpflicht ${entry.key} (${entry.state}): ${entry.use} ist keine Nutzung.`,
    )
    check(
      entry.shareBasisPoints === null ||
        (Number.isInteger(entry.shareBasisPoints) &&
          entry.shareBasisPoints > 0 &&
          entry.shareBasisPoints <= 10000),
      `Solarpflicht ${entry.key} (${entry.state}): Der Anteil liegt nicht zwischen 0 und 100 Prozent.`,
    )
    check(
      entry.shareOf === undefined ||
        (entry.shareBasisPoints !== null &&
          typeof entry.shareOf === 'string' &&
          entry.shareOf.trim().length > 0),
      `Solarpflicht ${entry.key} (${entry.state}): Woran sich der Anteil misst, sagt nur ein Eintrag mit einem Anteil, und als Text.`,
    )
    check(
      entry.dutySince === undefined ||
        (isDay(entry.dutySince) && entry.dutySince < entry.validFrom),
      `Solarpflicht ${entry.key} (${entry.state}): Die Pflicht beginnt nicht vor dieser Fassung.`,
    )
    check(
      entry.roofOnly === undefined ||
        ((entry.roofOnly as unknown) === true && entry.shareBasisPoints === null),
      `Solarpflicht ${entry.key} (${entry.state}): Wo nur das Dach vorzubereiten ist, gibt es keinen Anteil.`,
    )
    wholeOrNull(
      entry.parkingSpacesOver,
      `Solarpflicht ${entry.key} (${entry.state}): Die Zahl der Stellplätze ist keine Zahl.`,
    )
    if (entry.area !== null) {
      check(
        Number.isInteger(entry.area.squareMetres) && entry.area.squareMetres > 0,
        `Solarpflicht ${entry.key} (${entry.state}): Die Fläche ist keine Zahl.`,
      )
      oneOf(
        entry.area.comparison,
        solarAreaComparisons,
        `Solarpflicht ${entry.key} (${entry.state}): ${entry.area.comparison} ist kein Vergleich.`,
      )
      oneOf(
        entry.area.basis,
        solarAreaBases,
        `Solarpflicht ${entry.key} (${entry.state}): ${entry.area.basis} ist keine Fläche.`,
      )
    }
    wholeOrNull(
      entry.proofMonths,
      `Solarpflicht ${entry.key} (${entry.state}): Die Frist des Nachweises ist keine Zahl von Monaten.`,
    )
    check(
      (entry.trigger === 'new_parking' ||
        entry.trigger === 'parking_renovation' ||
        entry.trigger === 'parking_extension') ===
        (entry.parkingSpacesOver !== null),
      `Solarpflicht ${entry.key} (${entry.state}): Nur eine Pflicht für Stellplätze nennt eine Zahl von Stellplätzen, und jede nennt eine.`,
    )
    check(
      entry.coveredOnly === undefined ||
        ((entry.coveredOnly as unknown) === true && entry.parkingSpacesOver !== null),
      `Solarpflicht ${entry.key} (${entry.state}): Überdacht ist nur ein Parkplatz.`,
    )
  }

  for (const entry of files.educationLeave.entries) {
    checkEntry(entry, 'Bildungsurlaub')
    check(
      Number.isInteger(entry.days) && entry.days > 0,
      `Bildungsurlaub ${entry.key} (${entry.state}): Die Tage sind keine Zahl.`,
    )
    check(
      entry.periodYears === 1 || entry.periodYears === 2,
      `Bildungsurlaub ${entry.key} (${entry.state}): Der Zeitraum ist nicht ein oder zwei Jahre.`,
    )
    oneOf(
      entry.periodStart,
      educationLeavePeriodStarts,
      `Bildungsurlaub ${entry.key} (${entry.state}): ${entry.periodStart} ist kein Beginn.`,
    )
    check(
      (entry.periodYears === 1) === (entry.periodStart === 'calendar_year'),
      `Bildungsurlaub ${entry.key} (${entry.state}): Ein Zeitraum von einem Jahr ist das Kalenderjahr, einer von zwei Jahren beginnt anders.`,
    )
    check(
      Number.isInteger(entry.waitingMonths) && entry.waitingMonths >= 0,
      `Bildungsurlaub ${entry.key} (${entry.state}): Die Wartezeit ist keine Zahl.`,
    )
    check(
      Number.isInteger(entry.noticeWeeks) && entry.noticeWeeks > 0,
      `Bildungsurlaub ${entry.key} (${entry.state}): Die Frist der Ankündigung ist keine Zahl.`,
    )
    oneOf(
      entry.deemedGranted,
      educationLeaveDeemedGranted,
      `Bildungsurlaub ${entry.key} (${entry.state}): ${entry.deemedGranted} ist keine Fiktion.`,
    )
    check(
      (entry.deemedGranted === 'never') === (entry.deemedGrantedWeeks === null),
      `Bildungsurlaub ${entry.key} (${entry.state}): Nur eine Fiktion nennt Wochen, und jede nennt welche.`,
    )
    wholeOrNull(
      entry.deemedGrantedWeeks,
      `Bildungsurlaub ${entry.key} (${entry.state}): Die Wochen der Fiktion sind keine Zahl.`,
    )
    if (entry.noClaim !== null) {
      check(
        Number.isInteger(entry.noClaim.employees) && entry.noClaim.employees > 0,
        `Bildungsurlaub ${entry.key} (${entry.state}): Die Zahl der Beschäftigten ist keine Zahl.`,
      )
      oneOf(
        entry.noClaim.comparison,
        educationLeaveNoClaimComparisons,
        `Bildungsurlaub ${entry.key} (${entry.state}): ${entry.noClaim.comparison} ist kein Vergleich.`,
      )
    }
    for (const unless of entry.deemedGrantedUnless) {
      oneOf(
        unless,
        educationLeaveDeemedGrantedUnless,
        `Bildungsurlaub ${entry.key} (${entry.state}): ${unless} ist keine Ausnahme von der Fiktion.`,
      )
    }
    check(
      entry.deemedGranted !== 'never' || entry.deemedGrantedUnless.length === 0,
      `Bildungsurlaub ${entry.key} (${entry.state}): Eine Ausnahme von der Fiktion gibt es nur mit einer Fiktion.`,
    )
    check(
      typeof entry.halfInSecondYear === 'boolean' &&
        (!entry.halfInSecondYear || entry.periodStart === 'odd_year'),
      `Bildungsurlaub ${entry.key} (${entry.state}): Den halben Anspruch im zweiten Jahr gibt es nur im Zeitraum ab einem ungeraden Jahr.`,
    )
    for (const refusal of entry.refusals) {
      checkRefusal(refusal, `Bildungsurlaub ${entry.key} (${entry.state})`)
    }
  }

  overlapping(files.inspections.entries, 'Prüfpflicht')
  overlapping(files.smokeAlarms.entries, 'Rauchwarnmelder')
  overlapping(files.solar.entries, 'Solarpflicht')
  overlapping(files.educationLeave.entries, 'Bildungsurlaub')

  return {
    holidays: checkedHolidays(files.holidays).records,
    inspections: files.inspections.entries,
    smokeAlarms: files.smokeAlarms.entries,
    solar: files.solar.entries,
    educationLeave: files.educationLeave.entries,
  }
}

/** A ground to turn leave down, held against what its numbers can mean. */
function checkRefusal(refusal: EducationLeaveRefusal, where: string): void {
  oneOf(
    refusal.effect,
    ['refusal', 'no_claim'],
    `${where}: ${refusal.effect} ist keine Folge eines Grundes.`,
  )
  oneOf(
    refusal.measure,
    educationLeaveRefusalMeasures,
    `${where}: ${refusal.measure} ist nichts, was ein Grund zählt.`,
  )
  oneOf(
    refusal.comparison,
    educationLeaveRefusalComparisons,
    `${where}: ${refusal.comparison} ist kein Vergleich eines Grundes.`,
  )
  oneOf(
    refusal.people,
    ['employed', 'entitled'],
    `${where}: ${refusal.people} sind keine Personen, die ein Grund zählt.`,
  )
  check(
    typeof refusal.withoutApprentices === 'boolean',
    `${where}: Ob Auszubildende zählen, ist nicht gesagt.`,
  )

  wholeOrNull(
    refusal.combinedUpToDays,
    `${where}: Die Grenze für zusammengefasste Zeiten ist keine Zahl.`,
  )
  check(
    refusal.combinedUpToDays === null ||
      refusal.measure === 'entitlement_share' ||
      refusal.measure === 'days_per_person' ||
      refusal.measure === 'days',
    `${where}: Eine Grenze für zusammengefasste Zeiten gibt es nur, wo Tage zählen.`,
  )

  for (const exempt of refusal.notAgainst) {
    oneOf(exempt, educationLeaveExempt, `${where}: ${exempt} ist keine Ausnahme von einem Grund.`)
  }

  check(
    new Set(refusal.notAgainst).size === refusal.notAgainst.length,
    `${where}: Eine Ausnahme von einem Grund steht doppelt da.`,
  )

  check(
    Number.isInteger(refusal.count) &&
      refusal.count > 0 &&
      Number.isInteger(refusal.per) &&
      refusal.per > 0,
    `${where}: Die Schwelle eines Grundes ist keine Zahl.`,
  )
  // A number of people or of days stands for itself; a share is at most all.
  check(
    (refusal.measure !== 'employees' && refusal.measure !== 'days') || refusal.per === 1,
    `${where}: Eine Zahl von Personen oder Tagen hat keinen Anteil.`,
  )
  check(
    (refusal.measure !== 'entitlement_share' &&
      refusal.measure !== 'people_share' &&
      refusal.measure !== 'claimed_share') ||
      refusal.count < refusal.per,
    `${where}: Ein Anteil ist kleiner als das Ganze.`,
  )
  check(
    (refusal.measure === 'employees') === (refusal.comparison === 'below'),
    `${where}: Nur die Zahl der Beschäftigten zählt nach unten.`,
  )
  wholeOrNull(refusal.employersOver, `${where}: Die Größe des Arbeitgebers ist keine Zahl.`)
  wholeOrNull(refusal.employersUpTo, `${where}: Die Größe des Arbeitgebers ist keine Zahl.`)
  check(
    refusal.employersOver === null ||
      refusal.employersUpTo === null ||
      refusal.employersOver < refusal.employersUpTo,
    `${where}: Die Größe des Arbeitgebers endet vor ihrem Anfang.`,
  )
  check(
    // In a year of 366 days, so that the 29th of February is one as well.
    refusal.countedOn === null || isDay(`2024-${refusal.countedOn}`),
    `${where}: ${String(refusal.countedOn)} ist kein Stichtag.`,
  )
  check(
    refusal.partTime.every(
      (part, index) =>
        part.upToHours > (refusal.partTime[index - 1]?.upToHours ?? 0) &&
        (part.below === undefined || isBoolean(part.below)) &&
        part.counts > 0 &&
        part.counts < 1,
    ),
    `${where}: Die Teilzeit zählt nicht als Anteil, aufsteigend nach Stunden.`,
  )
}

/**
 * Whether a building of this area falls under a solar duty, as far as the
 * area goes: "more than 50 m²" leaves out 50, "at least 50 m²" takes it. The
 * area is the one `basis` names, the roof or the usable floor area.
 */
export function solarAreaApplies(entry: StateLawSolar, squareMetres: number): boolean {
  if (entry.area === null) {
    return true
  }

  return entry.area.comparison === 'over'
    ? squareMetres > entry.area.squareMetres
    : squareMetres >= entry.area.squareMetres
}

/**
 * Whether an employer of this size owes no leave under the entry. The count
 * may be a fraction, since part-timers count in part.
 */
export function educationLeaveWithoutClaim(
  entry: StateLawEducationLeave,
  employees: number,
): boolean {
  if (entry.noClaim === null) {
    return false
  }

  return entry.noClaim.comparison === 'below'
    ? employees < entry.noClaim.employees
    : employees <= entry.noClaim.employees
}

/** The packages as they ship, for an application that loads them the way it loads its own. */
export const stateLawPackages = {
  holidays: stateHolidays,
  inspections: inspections as StateLawFile<StateLawInspection>,
  smokeAlarms: smokeAlarms as StateLawFile<StateLawSmokeAlarms>,
  solar: solar as StateLawFile<StateLawSolar>,
  educationLeave: educationLeave as StateLawFile<StateLawEducationLeave>,
} as const

/**
 * The law of the states that shipped, checked once when the module loads. The
 * call is marked pure so that a bundle that never reads the law of the states
 * leaves it out, a page of an application that only counts holidays among
 * them; the tests check the shipped packages on every run either way.
 */
export const shippedStateLaw: StateLaw = /* @__PURE__ */ stateLawOf(stateLawPackages)

/**
 * What an installation is called where a duty of an entry is shown: the name
 * the entry gives it, or its kind. Read from any version of the entry, since
 * a duty outlives the version it was taken over from.
 */
export function stateLawSystemName(
  entries: readonly StateLawInspection[],
  state: FederalState,
  key: string,
  kind: StateLawInstallationKind,
): string {
  const named = entries
    .filter((entry) => entry.state === state && entry.key === key)
    .flatMap((entry) => entry.systems)
    .find((system) => system.kind === kind && system.name !== undefined)

  return named?.name ?? stateLawInstallationKindLabels[kind]
}

/**
 * The entries in force in a state on a day.
 *
 * An entry holds from the version that was read, which is often later than
 * the day the duty began; its note says so. Nothing for a day before an
 * entry starts therefore means the older version is not in the package, not
 * that the state had no such rule.
 */
export function inForce<Entry extends StateLawEntry<RuleScope>>(
  entries: readonly Entry[],
  state: Entry['state'],
  on: IsoDate,
): readonly Entry[] {
  return entries.filter(
    (entry) =>
      entry.state === state &&
      entry.validFrom <= on &&
      (entry.validUntil === null || on <= entry.validUntil),
  )
}

export { federalStateOfPostalCode, postalCodeTablesOf } from './postal-codes.js'
