import { describe, expect, it } from 'vitest'
import { type FederalState, federalStates, RuleError, type RuleScope } from './rule.js'
import {
  educationLeaveWithoutClaim,
  inForce,
  shippedStateLaw,
  solarAreaApplies,
  type StateLawEducationLeave,
  type StateLawEntry,
  type StateLawInspection,
  stateLawInstallationKindLabels,
  stateLawOf,
  stateLawPackages,
  type StateLawSmokeAlarms,
  type StateLawSolar,
  stateLawSystemName,
} from './state-law.js'

/** The shipped packages with one list replaced, for a test that breaks one entry. */
function withEntries(
  name: 'inspections' | 'smokeAlarms' | 'solar' | 'educationLeave',
  entries: readonly unknown[],
): Parameters<typeof stateLawOf>[0] {
  return {
    ...stateLawPackages,
    [name]: { ...stateLawPackages[name], entries },
  } as Parameters<typeof stateLawOf>[0]
}

function firstOf<Entry>(entries: readonly Entry[]): Entry {
  const [first] = entries

  if (first === undefined) {
    throw new Error('Das Paket ist leer.')
  }

  return first
}

const inspection: StateLawInspection = firstOf(stateLawPackages.inspections.entries)
const solar: StateLawSolar = firstOf(
  stateLawPackages.solar.entries.filter((entry) => entry.trigger === 'new_building'),
)
const parking: StateLawSolar = firstOf(
  stateLawPackages.solar.entries.filter((entry) => entry.trigger === 'new_parking'),
)
const leave: StateLawEducationLeave = firstOf(
  stateLawPackages.educationLeave.entries.filter((entry) => entry.deemedGranted !== 'never'),
)

const smokeAlarm: StateLawSmokeAlarms = firstOf(stateLawPackages.smokeAlarms.entries)

const today = '2026-12-15'

describe('the law of the states that ships with the foundation (ADR 0018)', () => {
  it('names the holidays of every state', () => {
    const states = new Set(shippedStateLaw.holidays.map((record) => record.scope))

    expect([...states].sort()).toEqual([...federalStates].sort())
  })

  it('names an inspection of technical systems for every state', () => {
    for (const state of federalStates) {
      expect(inForce(shippedStateLaw.inspections, state, today).length, state).toBeGreaterThan(0)
    }
  })

  it('names the smoke alarms of every state', () => {
    for (const state of federalStates) {
      expect(inForce(shippedStateLaw.smokeAlarms, state, today), state).toHaveLength(1)
    }
  })

  it('names a duty for solar panels in the states that have one and in no other', () => {
    const states = new Set(
      federalStates.filter((state) =>
        inForce(shippedStateLaw.solar, state, today).some((entry) => entry.binding),
      ),
    )

    expect([...states].sort()).toEqual(
      [
        'DE-BE',
        'DE-BW',
        'DE-BY',
        'DE-HB',
        'DE-HE',
        'DE-HH',
        'DE-NI',
        'DE-NW',
        'DE-RP',
        'DE-SH',
        'DE-SL',
      ].sort(),
    )
  })

  it('names leave for further education in every state with a law, which Bavaria has not', () => {
    const states = new Set(shippedStateLaw.educationLeave.map((entry) => entry.state))

    expect([...states].sort()).toEqual(federalStates.filter((state) => state !== 'DE-BY').sort())
  })

  it('answers with the version of the day: Lower Saxony changes who inspects on 1 September 2026', () => {
    const [before] = inForce(shippedStateLaw.inspections, 'DE-NI', '2026-08-31')
    const [after] = inForce(shippedStateLaw.inspections, 'DE-NI', '2026-09-01')

    expect(before?.systems.every((system) => system.inspector === 'recognised_expert')).toBe(true)
    expect(after?.systems.every((system) => system.inspector === 'certified_expert')).toBe(true)
  })

  it('answers nothing after a law ends: the Hessian ordinance with 2027, the Bavarian with 2028', () => {
    expect(inForce(shippedStateLaw.inspections, 'DE-HE', '2027-12-31')).toHaveLength(1)
    expect(inForce(shippedStateLaw.inspections, 'DE-HE', '2028-01-01')).toHaveLength(0)
    expect(inForce(shippedStateLaw.inspections, 'DE-BY', '2029-01-01')).toHaveLength(0)
  })

  it('answers the Brandenburg solar duty only for the time it was law', () => {
    const duties = (day: string) =>
      inForce(shippedStateLaw.solar, 'DE-BB', day).map((entry) => entry.key)

    expect(duties('2024-05-31')).toEqual([])
    expect(duties('2024-06-01')).toContain('new_commercial')
    expect(duties('2026-06-29')).toContain('new_commercial')
    expect(duties('2026-06-30')).toEqual([])
  })

  it('answers the parking duty of Schleswig-Holstein above 100 spaces until 28 March 2026 and above 70 from the next day', () => {
    const spaces = (day: string) =>
      inForce(shippedStateLaw.solar, 'DE-SH', day).find((entry) => entry.key === 'new_parking')
        ?.parkingSpacesOver

    expect(spaces('2026-03-28')).toBe(100)
    expect(spaces('2026-03-29')).toBe(70)
  })

  it('measures Berlin by the usable area and Lower Saxony by the roof', () => {
    const basis = (state: FederalState, key: string) =>
      inForce(shippedStateLaw.solar, state, today).find((entry) => entry.key === key)?.area?.basis

    expect(basis('DE-BE', 'new_building')).toBe('usable')
    expect(basis('DE-NI', 'new_building')).toBe('roof')
  })

  it('reads an area limit as the law says it, more than or at least', () => {
    const over = {
      ...solar,
      area: { squareMetres: 50, comparison: 'over' as const, basis: 'roof' as const },
    }
    const atLeast = {
      ...solar,
      area: { squareMetres: 50, comparison: 'at_least' as const, basis: 'roof' as const },
    }

    expect(solarAreaApplies(over, 50)).toBe(false)
    expect(solarAreaApplies(over, 50.5)).toBe(true)
    expect(solarAreaApplies(atLeast, 49.5)).toBe(false)
    expect(solarAreaApplies(atLeast, 50)).toBe(true)
    expect(solarAreaApplies({ ...solar, area: null }, 1)).toBe(true)
  })

  it('reads the size of a small employer as the law says it, fewer than or at most', () => {
    const [newer] = inForce(shippedStateLaw.educationLeave, 'DE-RP', '2026-03-01')
    const [older] = inForce(shippedStateLaw.educationLeave, 'DE-RP', '2026-02-28')
    const [thuringia] = inForce(shippedStateLaw.educationLeave, 'DE-TH', today)

    if (newer === undefined || older === undefined || thuringia === undefined) {
      throw new Error('Rhineland-Palatinate and Thuringia have leave for further education.')
    }

    expect(educationLeaveWithoutClaim(newer, 5)).toBe(true)
    expect(educationLeaveWithoutClaim(newer, 5.5)).toBe(false)
    expect(educationLeaveWithoutClaim(older, 5)).toBe(true)
    expect(educationLeaveWithoutClaim(older, 5.5)).toBe(false)
    expect(educationLeaveWithoutClaim(thuringia, 4.5)).toBe(true)
    expect(educationLeaveWithoutClaim(thuringia, 5)).toBe(false)
  })

  it('answers the Lower Saxon deemed grant two weeks before the course until 2026', () => {
    const [older] = inForce(shippedStateLaw.educationLeave, 'DE-NI', '2026-12-31')

    expect(older).toMatchObject({ deemedGranted: 'before_start', deemedGrantedWeeks: 2 })
  })

  it('answers the Hessian exception for rooms of a special kind only from 11 June 2020', () => {
    expect(inForce(shippedStateLaw.smokeAlarms, 'DE-HE', '2020-06-10')[0]?.note).not.toMatch(
      /besonderer Art/,
    )
    expect(inForce(shippedStateLaw.smokeAlarms, 'DE-HE', '2020-06-11')[0]?.note).toMatch(
      /besonderer Art/,
    )
  })

  it.each([
    ['DE-HH', '2025-12-31', '§ 45 Abs. 6 HBauO', '2010-12-31'],
    ['DE-HH', '2026-01-01', '§ 48 Abs. 5 HBauO', null],
    ['DE-NW', '2023-12-31', '§ 47 Abs. 3 BauO NRW 2018', null],
    ['DE-NW', '2024-01-01', '§ 47 Abs. 2 BauO NRW 2018', null],
  ] as const)(
    'names the paragraph for smoke alarms that held in %s on %s',
    (state, day, source, retrofitUntil) => {
      expect(inForce(shippedStateLaw.smokeAlarms, state, day)).toMatchObject([
        { source, retrofitUntil },
      ])
    },
  )

  it('has the smoke alarms of Mecklenburg-Western Pomerania in the wording of the day', () => {
    const [before] = inForce(shippedStateLaw.smokeAlarms, 'DE-MV', '2026-06-11')
    const [after] = inForce(shippedStateLaw.smokeAlarms, 'DE-MV', '2026-06-12')

    expect(before?.note).toMatch(/Flure, über die Rettungswege von Aufenthaltsräumen führen/)
    expect(after?.note).toMatch(/Flure, die zu Aufenthaltsräumen führen/)
  })

  it('calls the two duties for risers in Bavaria by names of their own, and one from before by its kind', () => {
    const name = (state: FederalState, key: string) =>
      stateLawSystemName(shippedStateLaw.inspections, state, key, 'manual_extinguishing')

    expect(name('DE-BY', 'wet_risers')).toBe(
      'Nichtselbsttätige Feuerlöschanlagen mit nassen Steigleitungen',
    )
    expect(name('DE-BY', 'dry_risers')).toBe(
      'Nichtselbsttätige Feuerlöschanlagen mit trockenen Steigleitungen',
    )
    // Taken over before the two were apart: nobody said which riser it has.
    expect(name('DE-BY', 'safety_installations')).toBe('Nichtselbsttätige Feuerlöschanlagen')
    expect(name('DE-TH', 'technical_installations')).toBe('Nichtselbsttätige Feuerlöschanlagen')
  })

  it('refuses two entries that call the same installation of the same building alike', () => {
    const [entry] = shippedStateLaw.inspections.filter((one) => one.key === 'dry_risers')
    const [main] = shippedStateLaw.inspections.filter((one) => one.key === 'wet_risers')

    if (entry === undefined || main === undefined) {
      throw new Error('Bavaria has both entries')
    }

    const unnamed = (one: typeof entry) => ({
      ...one,
      systems: one.systems.map(({ name: _name, ...system }) => system),
    })

    expect(() => stateLawOf(withEntries('inspections', [unnamed(main), unnamed(entry)]))).toThrow(
      /heißt in beiden gleich/,
    )
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          { ...unnamed(main), buildingKinds: ['any'], thresholds: undefined },
          { ...unnamed(entry), buildingKinds: ['retail'], thresholds: undefined },
        ]),
      ),
    ).toThrow(/heißt in beiden gleich/)
    // Other buildings, or a time after the first has ended, leave no mix-up.
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          { ...unnamed(main), buildingKinds: ['school'], thresholds: undefined },
          { ...unnamed(entry), buildingKinds: ['retail'], thresholds: undefined },
        ]),
      ),
    ).not.toThrow()
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          unnamed(main),
          { ...unnamed(entry), validFrom: '2029-01-01', validUntil: null },
        ]),
      ),
    ).not.toThrow()
  })

  it('says of each ordinance which extinguishing systems with a riser it leaves out, and that a pump counts', () => {
    const dry = 'ohne Anlagen mit trockenen Steigleitungen ohne Druckerhöhungsanlagen'
    // A pump is part of the installation there and no condition.
    const pumpIncluded =
      'nur Anlagen mit nassen Steigleitungen, einschließlich der Druckerhöhungsanlagen und des Anschlusses an die Wasserversorgung'
    const wet = 'nur Anlagen mit nassen Steigleitungen und Druckerhöhungsanlagen'
    // The dry risers of Bavaria are an entry of their own, see the next test.
    const said = Object.fromEntries(
      federalStates.flatMap((state) =>
        inForce(shippedStateLaw.inspections, state, today)
          .filter((entry) => entry.key !== 'dry_risers')
          .flatMap((entry) =>
            entry.systems
              .filter((system) => system.kind === 'manual_extinguishing' && system.note)
              .map((system) => [state, system.note]),
          ),
      ),
    )

    expect(said).toEqual({
      'DE-BB': dry,
      'DE-BE': dry,
      'DE-BW': pumpIncluded,
      'DE-BY': wet,
      'DE-HB': dry,
      'DE-HE': dry,
      'DE-HH': dry,
      'DE-MV': dry,
      'DE-NI': dry,
      'DE-RP': dry,
      'DE-SH': dry,
      'DE-SL': pumpIncluded,
      'DE-SN': dry,
      'DE-ST': dry,
      'DE-TH': wet,
    })
  })

  it('leaves the dry risers of Bavaria to a skilled person, without an interval of the ordinance', () => {
    const entries = inForce(shippedStateLaw.inspections, 'DE-BY', today)
    const dry = entries.filter((entry) => entry.key === 'dry_risers')
    const main = entries.find((entry) => entry.key === 'safety_installations')
    const wet = entries.find((entry) => entry.key === 'wet_risers')

    expect(dry).toMatchObject([
      {
        source: '§ 2 Abs. 4 SPrüfV',
        systems: [
          { kind: 'manual_extinguishing', intervalMonths: null, inspector: 'skilled_person' },
        ],
      },
    ])
    expect(dry[0]?.buildingKinds).toEqual(main?.buildingKinds)
    expect(wet).toMatchObject({
      buildingKinds: main?.buildingKinds,
      systems: [
        { kind: 'manual_extinguishing', intervalMonths: 36, inspector: 'certified_expert' },
      ],
    })
  })

  it('names the machines that keep escape routes free of smoke beside the smoke extraction', () => {
    const named = federalStates.flatMap((state) =>
      inForce(shippedStateLaw.inspections, state, today)
        .filter((entry) => entry.systems.some((system) => system.kind === 'pressurisation'))
        .map((entry) => [
          state,
          stateLawSystemName(shippedStateLaw.inspections, state, entry.key, 'pressurisation'),
        ]),
    )
    const theirs = 'Maschinelle Anlagen zur Rauchfreihaltung von Rettungswegen'

    expect(named.filter(([, name]) => name === theirs).map(([state]) => state)).toEqual(
      federalStates.filter((state) => ['DE-BW', 'DE-BY', 'DE-SL', 'DE-TH'].includes(state)),
    )
    // Schleswig-Holstein asks for them as well, in one number with the smoke
    // extraction and beside the pressurisation; every other ordinance speaks
    // of pressurisation and is not said to ask for more.
    expect(new Set(named.map(([, name]) => name))).toEqual(
      new Set([theirs, 'Druckbelüftungsanlagen']),
    )
  })

  it('has the safety lighting inspected with its power supply in Hamburg, also in a school', () => {
    const kinds = Object.fromEntries(
      inForce(shippedStateLaw.inspections, 'DE-HH', today).map((entry) => [
        entry.key,
        entry.systems.map((system) => system.kind),
      ]),
    )

    expect(kinds['technical_installations']).toContain('safety_lighting')
    expect(kinds['school_safety_power']).toEqual(['safety_power_supply', 'safety_lighting'])
  })

  it('leaves a natural smoke extraction in Saxony-Anhalt to a skilled person only without a detector', () => {
    const [entry] = inForce(shippedStateLaw.inspections, 'DE-ST', today)
    const natural = entry?.systems.find((system) => system.kind === 'natural_smoke_extraction')
    const byExpert = entry?.systems.find((system) => system.kind === 'smoke_extraction')

    expect(natural).toMatchObject({ inspector: 'skilled_person' })
    expect(natural?.note).toBe(
      'nur von Hand oder zusätzlich durch ein Schmelzlot ausgelöst (§ 2 Abs. 2 Nr. 2); löst ein Rauchmelder oder eine andere automatische Steuerung sie aus, prüft ein Prüfsachverständiger',
    )
    expect(byExpert).toMatchObject({ inspector: 'certified_expert' })
    expect(byExpert?.note).toMatch(/natürliche .*Rauchmelder/)
    expect(byExpert?.name).toBe('Maschinelle und automatisch ausgelöste Rauchabzugsanlagen')
  })

  it('calls smoke extraction mechanical only where the ordinance means nothing else', () => {
    const named = shippedStateLaw.inspections.flatMap((entry) =>
      entry.systems
        .filter((system) => system.kind === 'smoke_extraction')
        .map((system) => `${entry.state} ${entry.key}: ${system.name ?? 'by its kind'}`),
    )

    expect(new Set(named.filter((line) => !line.endsWith('by its kind')))).toEqual(
      new Set([
        'DE-BW garage: Maschinelle Rauchabzugsanlagen',
        'DE-NW technical_installations: Maschinelle Rauchabzugsanlagen',
        'DE-RP technical_installations: Maschinelle Rauchabzugsanlagen',
        'DE-SH technical_installations: Rauchabzugsanlagen und maschinelle Anlagen zur Rauchfreihaltung von Rettungswegen',
        'DE-ST technical_installations: Maschinelle und automatisch ausgelöste Rauchabzugsanlagen',
      ]),
    )
    // Everywhere else natural ones are asked for as well, in Bavaria in
    // industrial buildings above all.
    expect(stateLawInstallationKindLabels.smoke_extraction).toBe('Rauchabzugsanlagen')
  })

  it('answers the Rhineland-Palatinate law of 2026 from 1 March 2026 and the old one until then', () => {
    expect(inForce(shippedStateLaw.educationLeave, 'DE-RP', '2026-02-28')[0]?.law).toMatch(/BFG/)
    expect(inForce(shippedStateLaw.educationLeave, 'DE-RP', '2026-03-01')[0]?.law).toMatch(/LBZG/)
  })

  it('answers the new Lower Saxon law from 2027 and the old one until then', () => {
    expect(inForce(shippedStateLaw.educationLeave, 'DE-NI', '2026-12-31')[0]?.noticeWeeks).toBe(4)
    expect(inForce(shippedStateLaw.educationLeave, 'DE-NI', '2027-01-01')[0]?.noticeWeeks).toBe(8)
  })

  it('marks as reviewed what was checked a second time, and names what is still open (#1296)', () => {
    const open = (entries: readonly StateLawEntry<RuleScope>[]) =>
      entries
        .filter((entry) => !entry.reviewed)
        .map((entry) => `${entry.state} ${entry.key} ${entry.validFrom}`)

    expect(open(shippedStateLaw.inspections)).toEqual([])
    expect(open(shippedStateLaw.smokeAlarms)).toEqual([
      'DE-HH smoke_alarms 2025-01-15',
      'DE-MV smoke_alarms 2015-10-31',
    ])
    expect(open(shippedStateLaw.solar)).toEqual([
      'DE-BB roof_public 2024-06-01',
      'DE-BB roof_commercial 2024-06-01',
      'DE federal_existing_non_residential 2028-01-01',
    ])
    expect(open(shippedStateLaw.educationLeave)).toEqual([
      'DE-HB education_leave 2017-09-29',
      'DE-NI education_leave 1991-01-25',
      'DE-RP education_leave 1993-03-30',
      'DE-RP education_leave 2026-03-01',
      'DE-SN education_leave 2027-01-01',
    ])
  })

  it('holds the federal solar duty beside the law of the states, from 2027 on (#1474)', () => {
    const federal = (day: string) =>
      inForce(shippedStateLaw.solar, 'DE', day).map(
        (entry) => `${entry.trigger} ${entry.use} ${String(entry.area?.squareMetres ?? '')}`,
      )

    expect(federal('2026-12-31')).toEqual([])
    expect(federal('2027-01-01')).toEqual([
      'new_building public ',
      'new_building non_residential 250',
    ])
    expect(federal('2028-12-31')).toContain('existing_building public 2000')
    expect(federal('2029-01-01')).toContain('existing_building public 750')
    expect(federal('2031-01-01')).toContain('existing_building public 250')
    expect(federal('2029-12-31')).not.toContain('new_building residential ')
    expect(federal('2030-01-01')).toContain('new_building residential ')
  })

  it('names the duties for public roofs the states have beside the others (#1474)', () => {
    const uses = (state: FederalState, day: string) =>
      inForce(shippedStateLaw.solar, state, day)
        .filter((entry) => entry.use === 'public' || entry.use === 'state_owned')
        .map((entry) => entry.key)

    expect(uses('DE-BE', '2021-09-10')).toEqual([])
    expect(uses('DE-BE', '2021-09-11')).toEqual(['new_public', 'roof_public', 'existing_public'])
    expect(uses('DE-NW', '2026-01-01')).toContain('roof_municipal')
    expect(uses('DE-NW', '2026-01-02')).not.toContain('roof_municipal')
    expect(uses('DE-HE', '2024-11-28')).not.toContain('state_owned')
    expect(uses('DE-HE', '2024-11-29')).toContain('state_owned')
  })

  it('leaves out the small roofs in Bremen, and counts only new spaces in Hamburg (#1474)', () => {
    const [bremen] = inForce(shippedStateLaw.solar, 'DE-HB', today).filter(
      (entry) => entry.trigger === 'roof_renovation',
    )
    const [hamburg] = inForce(shippedStateLaw.solar, 'DE-HH', today).filter(
      (entry) => entry.trigger === 'parking_extension',
    )

    expect(bremen && solarAreaApplies(bremen, 49)).toBe(false)
    expect(bremen && solarAreaApplies(bremen, 50)).toBe(true)
    expect(hamburg?.parkingSpacesOver).toBe(35)
  })
})

describe('a package of state law is refused when an entry is wrong', () => {
  it('refuses a day the calendar does not have, and accepts a leap day', () => {
    expect(() =>
      stateLawOf(withEntries('inspections', [{ ...inspection, validUntil: '2027-02-29' }])),
    ).toThrow(/validUntil/)
    expect(() =>
      stateLawOf(withEntries('inspections', [{ ...inspection, validUntil: '2028-02-29' }])),
    ).not.toThrow()
    expect(() =>
      stateLawOf(withEntries('smokeAlarms', [{ ...smokeAlarm, retrofitUntil: '2023-02-30' }])),
    ).toThrow(/retrofitUntil/)
  })

  it('refuses a flag that is a string, since "false" would read as true', () => {
    expect(() =>
      stateLawOf(withEntries('inspections', [{ ...inspection, reviewed: 'false' }])),
    ).toThrow(/reviewed/)
    expect(() => stateLawOf(withEntries('solar', [{ ...solar, binding: 'true' }]))).toThrow(
      /binding/,
    )
    expect(() =>
      stateLawOf(withEntries('smokeAlarms', [{ ...smokeAlarm, beyondDwellings: 'false' }])),
    ).toThrow(/beyondDwellings/)
    const [system] = inspection.systems

    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          { ...inspection, systems: [{ ...system, recurringBySkilledPerson: 'yes' }] },
        ]),
      ),
    ).toThrow(/recurringBySkilledPerson/)
  })

  it('refuses a building kind named twice and a threshold that is not a text', () => {
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          {
            ...inspection,
            buildingKinds: [inspection.buildingKinds[0], inspection.buildingKinds[0]],
          },
        ]),
      ),
    ).toThrow(/zweimal/)
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          { ...inspection, thresholds: { [inspection.buildingKinds[0] as string]: 2000 } },
        ]),
      ),
    ).toThrow(/kein Text/)
  })

  it('refuses a holiday on a day the calendar does not have', () => {
    const holiday = firstOf(stateLawPackages.holidays.records)

    expect(() =>
      stateLawOf({
        ...stateLawPackages,
        holidays: {
          ...stateLawPackages.holidays,
          records: [{ ...holiday, validFrom: '2026-02-30' }],
        },
      }),
    ).toThrow(/Feiertag/)
  })

  it('refuses an inspection without an interval unless a skilled person does it', () => {
    const [system] = inspection.systems

    if (system === undefined) {
      throw new Error('The first inspection rule names a system.')
    }

    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          {
            ...inspection,
            systems: [{ ...system, intervalMonths: null, inspector: 'certified_expert' }],
          },
        ]),
      ),
    ).toThrow(/Monaten/)
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          {
            ...inspection,
            systems: [{ ...system, intervalMonths: null, inspector: 'skilled_person' }],
          },
        ]),
      ),
    ).not.toThrow()
  })

  it('names the Bavarian inspections by a skilled person that have no interval', () => {
    const [bavaria] = inForce(shippedStateLaw.inspections, 'DE-BY', today)
    const lightning = bavaria?.systems.find((system) => system.kind === 'lightning_protection')

    expect(lightning).toMatchObject({ intervalMonths: null, inspector: 'skilled_person' })
  })

  it('refuses an area or a count of employees compared in a way the package does not know', () => {
    expect(() =>
      stateLawOf(
        withEntries('solar', [
          { ...solar, area: { squareMetres: 50, comparison: 'about', basis: 'roof' } },
        ]),
      ),
    ).toThrow(/Vergleich/)
    expect(() =>
      stateLawOf(
        withEntries('solar', [
          { ...solar, area: { squareMetres: 50, comparison: 'over', basis: 'floor' } },
        ]),
      ),
    ).toThrow(/keine Fläche/)
    const [leave] = stateLawPackages.educationLeave.entries

    expect(() =>
      stateLawOf(
        withEntries('educationLeave', [
          { ...leave, noClaim: { employees: 5, comparison: 'roughly' } },
        ]),
      ),
    ).toThrow(/Vergleich/)
  })

  it('names who keeps alarms working outside dwellings exactly where a state reaches past them', () => {
    expect(() =>
      stateLawOf(
        withEntries('smokeAlarms', [
          { ...smokeAlarm, beyondDwellings: false, readinessBeyondDwellings: 'occupant' },
        ]),
      ),
    ).toThrow(/Wohnungen/)
    expect(() =>
      stateLawOf(
        withEntries('smokeAlarms', [
          { ...smokeAlarm, beyondDwellings: true, readinessBeyondDwellings: null },
        ]),
      ),
    ).toThrow(/Wohnungen/)
  })

  it('refuses a state that does not exist', () => {
    expect(() =>
      stateLawOf(withEntries('inspections', [{ ...inspection, state: 'DE-XX' }])),
    ).toThrow(RuleError)
  })

  it('refuses a key with a dot, which is how an application names a key of another package', () => {
    expect(() =>
      stateLawOf(withEntries('inspections', [{ ...inspection, key: 'state.inspection' }])),
    ).toThrow(/Punkt/)
  })

  it('refuses an end before the start', () => {
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          { ...inspection, validFrom: '2026-01-02', validUntil: '2026-01-01' },
        ]),
      ),
    ).toThrow(/validUntil/)
  })

  it('refuses an entry without its paragraph', () => {
    expect(() => stateLawOf(withEntries('inspections', [{ ...inspection, source: ' ' }]))).toThrow(
      /Fundstelle/,
    )
  })

  it('refuses two versions of a key that hold on the same day, and accepts them one after the other', () => {
    const earlier = { ...inspection, validFrom: '2020-01-01', validUntil: '2024-12-31' }

    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          earlier,
          { ...inspection, validFrom: '2024-12-31', validUntil: null },
        ]),
      ),
    ).toThrow(/gleichzeitig/)
    // The likeliest slip: a new version entered, and the old one left without its end.
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          { ...earlier, validUntil: null },
          { ...inspection, validFrom: '2025-01-01', validUntil: null },
        ]),
      ),
    ).toThrow(/gleichzeitig/)
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          earlier,
          { ...inspection, validFrom: '2025-01-01', validUntil: null },
        ]),
      ),
    ).not.toThrow()
  })

  it('refuses a kind of building or installation it does not know, and a threshold for a kind not named', () => {
    expect(() =>
      stateLawOf(withEntries('inspections', [{ ...inspection, buildingKinds: ['castle'] }])),
    ).toThrow(/Gebäudeart/)
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          {
            ...inspection,
            systems: [{ kind: 'moat', intervalMonths: 36, inspector: 'certified_expert' }],
          },
        ]),
      ),
    ).toThrow(/keine Anlage/)
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          { ...inspection, buildingKinds: ['retail'], thresholds: { school: 'x' } },
        ]),
      ),
    ).toThrow(/Schwelle/)
  })

  it('refuses an installation named twice and an interval that is no number of months', () => {
    const [system] = inspection.systems

    expect(() =>
      stateLawOf(withEntries('inspections', [{ ...inspection, systems: [system, system] }])),
    ).toThrow(/zweimal/)
    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          { ...inspection, systems: [{ ...system, intervalMonths: 0 }] },
        ]),
      ),
    ).toThrow(/Monaten/)
  })

  it('refuses a count of parking spaces on a duty for a building, and a parking duty without one', () => {
    expect(() => stateLawOf(withEntries('solar', [{ ...solar, parkingSpacesOver: 35 }]))).toThrow(
      /Stellplätze/,
    )
    expect(() =>
      stateLawOf(withEntries('solar', [{ ...parking, parkingSpacesOver: null }])),
    ).toThrow(/Stellplätze/)
  })

  it('refuses a share above all of the area', () => {
    expect(() => stateLawOf(withEntries('solar', [{ ...solar, shareBasisPoints: 10001 }]))).toThrow(
      /Prozent/,
    )
  })

  it('refuses weeks on a request that is never deemed granted, and a deemed grant without weeks', () => {
    expect(() =>
      stateLawOf(
        withEntries('educationLeave', [
          { ...leave, deemedGranted: 'never', deemedGrantedWeeks: 4 },
        ]),
      ),
    ).toThrow(/Fiktion/)
    expect(() =>
      stateLawOf(withEntries('educationLeave', [{ ...leave, deemedGrantedWeeks: null }])),
    ).toThrow(/Fiktion/)
  })

  it('refuses a period of two years that starts with the calendar year, and one of a year that does not', () => {
    expect(() => stateLawOf(withEntries('educationLeave', [{ ...leave, periodYears: 2 }]))).toThrow(
      /Zeitraum/,
    )
    expect(() =>
      stateLawOf(
        withEntries('educationLeave', [{ ...leave, periodYears: 1, periodStart: 'odd_year' }]),
      ),
    ).toThrow(/Zeitraum/)
  })

  it('refuses half a claim in a period that begins otherwise, and a way out of a grant nobody gets', () => {
    expect(() =>
      stateLawOf(
        withEntries('educationLeave', [
          { ...leave, periodYears: 1, periodStart: 'calendar_year', halfInSecondYear: true },
        ]),
      ),
    ).toThrow(/halben Anspruch/)
    expect(() =>
      stateLawOf(
        withEntries('educationLeave', [
          {
            ...leave,
            deemedGranted: 'never',
            deemedGrantedWeeks: null,
            deemedGrantedUnless: ['arbitration'],
          },
        ]),
      ),
    ).toThrow(/Ausnahme von der Fiktion/)
    expect(() =>
      stateLawOf(withEntries('educationLeave', [{ ...leave, deemedGrantedUnless: ['weather'] }])),
    ).toThrow(/weather ist keine Ausnahme/)
  })

  it('takes a duty for the whole country with solar panels alone, and there without parking spaces', () => {
    const uncounted = { ...parking, parkingSpacesOver: null }

    expect(() => stateLawOf(withEntries('solar', [{ ...uncounted, state: 'DE' }]))).not.toThrow()
    expect(() => stateLawOf(withEntries('solar', [uncounted]))).toThrow(/Stellplätze/)
    expect(() => stateLawOf(withEntries('educationLeave', [{ ...leave, state: 'DE' }]))).toThrow(
      /DE ist kein Land/,
    )
  })

  it('refuses words for a share nobody named, and for rooms a law does not reach', () => {
    expect(() =>
      stateLawOf(
        withEntries('solar', [{ ...solar, shareBasisPoints: null, shareOf: 'der Dachfläche' }]),
      ),
    ).toThrow(/Woran sich der Anteil misst/)
    expect(() =>
      stateLawOf(withEntries('solar', [{ ...solar, shareBasisPoints: 6000, roofOnly: true }])),
    ).toThrow(/nur das Dach vorzubereiten/)
    for (const dutySince of [solar.validFrom, 'gestern']) {
      expect(() => stateLawOf(withEntries('solar', [{ ...solar, dutySince }]))).toThrow(
        /beginnt nicht vor dieser Fassung/,
      )
    }
    expect(() =>
      stateLawOf(
        withEntries('smokeAlarms', [
          {
            ...smokeAlarm,
            beyondDwellings: false,
            readinessBeyondDwellings: null,
            beyondWhere: 'Gästezimmer',
          },
        ]),
      ),
    ).toThrow(/Welche Räume außerhalb/)
  })

  it('refuses a ground to turn leave down whose numbers mean nothing', () => {
    const ground = {
      effect: 'refusal',
      measure: 'people_share',
      comparison: 'exceeded',
      count: 25,
      per: 100,
      employersOver: null,
      employersUpTo: null,
      people: 'employed',
      countedOn: null,
      partTime: [],
      withoutApprentices: false,
      combinedUpToDays: null,
      notAgainst: [],
    }
    const withGround = (change: Record<string, unknown>) => () =>
      stateLawOf(
        withEntries('educationLeave', [{ ...leave, refusals: [{ ...ground, ...change }] }]),
      )

    expect(withGround({})).not.toThrow()
    expect(withGround({ measure: 'days', count: 5, per: 1, combinedUpToDays: 10 })).not.toThrow()

    for (const [change, said] of [
      [{ effect: 'maybe' }, /keine Folge/],
      [{ measure: 'mood' }, /nichts, was ein Grund zählt/],
      [{ comparison: 'around' }, /kein Vergleich eines Grundes/],
      [{ people: 'customers' }, /keine Personen/],
      [{ withoutApprentices: 'maybe' }, /Auszubildende/],
      [{ measure: 'days', count: 5, per: 1, combinedUpToDays: 2.5 }, /zusammengefasste Zeiten/],
      [{ combinedUpToDays: undefined }, /zusammengefasste Zeiten/],
      [{ combinedUpToDays: 10 }, /nur, wo Tage zählen/],
      [{ partTime: [{ upToHours: 30, counts: 0.75, below: 'no' }] }, /Teilzeit/],
      [{ notAgainst: ['trainers'] }, /keine Ausnahme von einem Grund/],
      [{ notAgainst: ['apprentices', 'apprentices'] }, /steht doppelt da/],
      [{ measure: 'claimed_share', count: 4, per: 3 }, /Anteil ist kleiner/],
      [{ count: 0 }, /Schwelle/],
      [{ per: 2.5 }, /Schwelle/],
      [{ count: 100 }, /Anteil ist kleiner/],
      [{ measure: 'days', count: 5, per: 2 }, /hat keinen Anteil/],
      [{ comparison: 'below' }, /zählt nach unten/],
      [{ measure: 'employees', comparison: 'reached', count: 10, per: 1 }, /zählt nach unten/],
      [{ employersOver: 50, employersUpTo: 20 }, /endet vor ihrem Anfang/],
      [{ employersUpTo: 2.5 }, /Größe des Arbeitgebers/],
      [{ countedOn: '30.04.' }, /kein Stichtag/],
      [{ countedOn: '13-01' }, /kein Stichtag/],
      [{ countedOn: '02-30' }, /kein Stichtag/],
      [{ partTime: [{ upToHours: 20, counts: 1.5 }] }, /Teilzeit/],
      [
        {
          partTime: [
            { upToHours: 30, counts: 0.75 },
            { upToHours: 20, counts: 0.5 },
          ],
        },
        /Teilzeit/,
      ],
    ] as const) {
      expect(withGround(change), JSON.stringify(change)).toThrow(said)
    }
  })
})
