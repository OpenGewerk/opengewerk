import { describe, expect, it } from 'vitest'
import { federalStates, RuleError } from './rule.js'
import {
  inForce,
  shippedStateLaw,
  type StateLawEducationLeave,
  type StateLawInspection,
  stateLawOf,
  stateLawPackages,
  type StateLawSmokeAlarms,
  type StateLawSolar,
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
    const states = new Set(shippedStateLaw.solar.map((entry) => entry.state))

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

  it('names leave for further education in every state with a law, and Bavaria and Saxony not yet', () => {
    const states = new Set(shippedStateLaw.educationLeave.map((entry) => entry.state))

    expect([...states].sort()).toEqual(
      federalStates.filter((state) => state !== 'DE-BY' && state !== 'DE-SN').sort(),
    )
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

  it('answers the Rhineland-Palatinate law of 2026 from 1 March 2026 and the old one until then', () => {
    expect(inForce(shippedStateLaw.educationLeave, 'DE-RP', '2026-02-28')[0]?.law).toMatch(/BFG/)
    expect(inForce(shippedStateLaw.educationLeave, 'DE-RP', '2026-03-01')[0]?.law).toMatch(/LBZG/)
  })

  it('answers the new Lower Saxon law from 2027 and the old one until then', () => {
    expect(inForce(shippedStateLaw.educationLeave, 'DE-NI', '2026-12-31')[0]?.noticeWeeks).toBe(4)
    expect(inForce(shippedStateLaw.educationLeave, 'DE-NI', '2027-01-01')[0]?.noticeWeeks).toBe(8)
  })

  it('marks only what someone who practises the law has checked as reviewed', () => {
    const reviewed = shippedStateLaw.inspections.filter((entry) => entry.reviewed)

    expect(reviewed.map((entry) => entry.state)).toEqual(['DE-BW', 'DE-BW', 'DE-BW'])
    expect(shippedStateLaw.solar.some((entry) => entry.reviewed)).toBe(false)
    expect(shippedStateLaw.educationLeave.some((entry) => entry.reviewed)).toBe(false)
    expect(shippedStateLaw.smokeAlarms.some((entry) => entry.reviewed)).toBe(false)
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

  it('refuses an inspection without an interval', () => {
    const [system] = inspection.systems

    expect(() =>
      stateLawOf(
        withEntries('inspections', [
          { ...inspection, systems: [{ ...system, intervalMonths: null }] },
        ]),
      ),
    ).toThrow(/Monaten/)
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
})
