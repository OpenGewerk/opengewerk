import type { IsoDate } from '@opengewerk/platform-domain'
import { shippedStateLaw, type StateLawInspection } from '@opengewerk/platform-domain/state-law'
import { describe, expect, it } from 'vitest'

import {
  lastInspectionProblem,
  monthsText,
  siteBuildingKinds,
  siteFederalState,
  stateDutyDueOn,
  stateDutyFrom,
  newInspectionProblem,
  stateDutyOnceMore,
  stateDutySuggestions,
} from './state-duty.js'

const day = '2026-12-15' as IsoDate
const entries = shippedStateLaw.inspections

/** A small package of its own, so that a test does not hang on what the shipped one says. */
const own: readonly StateLawInspection[] = [
  {
    key: 'sonderbau',
    state: 'DE-NW',
    validFrom: '2020-01-01' as IsoDate,
    validUntil: null,
    source: '§ 1 Test',
    law: 'Testverordnung',
    reviewed: false,
    buildingKinds: ['retail', 'garage'],
    thresholds: { retail: 'über 2000 m²' },
    systems: [
      { kind: 'fire_alarm', intervalMonths: 36, inspector: 'certified_expert' },
      { kind: 'electrical_installation', intervalMonths: 72, inspector: 'certified_expert' },
    ],
    retentionYears: 6,
  },
  {
    key: 'alle',
    state: 'DE-NW',
    validFrom: '2020-01-01' as IsoDate,
    validUntil: null,
    source: '§ 2 Test',
    law: 'Testverordnung',
    reviewed: false,
    buildingKinds: ['any'],
    systems: [
      { kind: 'fire_alarm', intervalMonths: 36, inspector: 'certified_expert' },
      { kind: 'ventilation', intervalMonths: 36, inspector: 'certified_expert' },
    ],
    retentionYears: null,
  },
  {
    key: 'ohne_frist',
    state: 'DE-BY',
    validFrom: '2020-01-01' as IsoDate,
    validUntil: '2026-12-31' as IsoDate,
    source: '§ 3 Test',
    law: 'Testverordnung',
    reviewed: false,
    buildingKinds: ['school'],
    systems: [{ kind: 'lightning_protection', intervalMonths: null, inspector: 'skilled_person' }],
    retentionYears: 5,
  },
]

describe('the state of a site (#1293)', () => {
  it('reads it from the postal code until the office chooses one', () => {
    expect(siteFederalState({ postalCode: '50931', country: 'DE', federalState: null })).toEqual({
      state: 'DE-NW',
      fromPostalCode: true,
    })
    expect(siteFederalState({ postalCode: '50931', country: 'DE', federalState: 'DE-RP' })).toEqual(
      { state: 'DE-RP', fromPostalCode: false },
    )
  })

  it('has none abroad, and none where the code says nothing and nobody chose', () => {
    expect(
      siteFederalState({ postalCode: '50931', country: 'AT', federalState: 'DE-NW' }),
    ).toBeNull()
    expect(siteFederalState({ postalCode: null, country: 'DE', federalState: null })).toBeNull()
    expect(siteFederalState({ postalCode: '123', country: 'DE', federalState: '' })).toBeNull()
  })

  it('offers every kind of building but the rule for all of them', () => {
    expect([...siteBuildingKinds]).toEqual([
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
    ])
  })
})

describe('the inspections a state suggests at a site (#1293)', () => {
  it('suggests what the ordinance names for the kind, with its threshold, before what holds for all', () => {
    const suggested = stateDutySuggestions(own, 'DE-NW', 'retail', day, [])

    expect(suggested.map((one) => [one.entry.key, one.system.kind, one.conditional])).toEqual([
      ['sonderbau', 'fire_alarm', false],
      ['sonderbau', 'electrical_installation', false],
      ['alle', 'ventilation', true],
    ])
    expect(suggested[0]?.threshold).toBe('über 2000 m²')
    expect(suggested[2]?.threshold).toBeNull()
  })

  it('asks only what holds for every building where the site names no kind', () => {
    const suggested = stateDutySuggestions(own, 'DE-NW', null, day, [])

    expect(suggested.map((one) => [one.system.kind, one.conditional])).toEqual([
      ['fire_alarm', true],
      ['ventilation', true],
    ])
  })

  it('leaves out what is taken over, and nothing else', () => {
    const suggested = stateDutySuggestions(own, 'DE-NW', 'garage', day, [
      { state: 'DE-NW', ruleKey: 'sonderbau', systemKind: 'fire_alarm' },
    ])

    expect(suggested.map((one) => one.system.kind)).toEqual([
      'electrical_installation',
      'ventilation',
    ])
  })

  it('is taken over once more for a further installation, as the entry in force says (#1304)', () => {
    const taken = { state: 'DE-NW', ruleKey: 'sonderbau', systemKind: 'fire_alarm' } as const

    // Beside it the suggestions leave it out, and once more it is there.
    expect(stateDutyOnceMore(own, 'DE-NW', 'garage', day, taken)).toMatchObject({
      entry: { key: 'sonderbau' },
      system: { kind: 'fire_alarm', intervalMonths: 36 },
      conditional: false,
    })
    // Not for a kind of building the entry does not name, nor where the duty was
    // taken over before the state of the site was corrected.
    expect(stateDutyOnceMore(own, 'DE-NW', 'school', day, taken)).toBeNull()
    expect(stateDutyOnceMore(own, 'DE-NW', 'garage', day, { ...taken, state: 'DE-HH' })).toBeNull()
  })

  it('counts nothing taken over under another state', () => {
    const before = stateDutySuggestions(own, 'DE-NW', 'garage', day, [])
    const suggested = stateDutySuggestions(own, 'DE-NW', 'garage', day, [
      { state: 'DE-HH', ruleKey: 'sonderbau', systemKind: 'fire_alarm' },
    ])

    expect(suggested).toEqual(before)
    expect(suggested.map((one) => one.system.kind)).toContain('fire_alarm')
  })

  it('does not ask under the rule for all buildings what the site already has a duty for', () => {
    const suggested = stateDutySuggestions(own, 'DE-NW', null, day, [
      { state: 'DE-NW', ruleKey: 'sonderbau', systemKind: 'fire_alarm' },
    ])

    expect(suggested.map((one) => one.system.kind)).toEqual(['ventilation'])
  })

  it('suggests nothing of another state or of an ordinance no longer in force', () => {
    expect(stateDutySuggestions(own, 'DE-HE', 'retail', day, [])).toEqual([])
    expect(stateDutySuggestions(own, 'DE-BY', 'school', '2027-01-01' as IsoDate, [])).toEqual([])
    expect(stateDutySuggestions(own, 'DE-BY', 'school', day, [])).toHaveLength(1)
  })

  it('suggests the electrical installation of a retail store in North Rhine-Westphalia every six years', () => {
    const electrical = stateDutySuggestions(entries, 'DE-NW', 'retail', day, []).find(
      (one) => one.system.kind === 'electrical_installation',
    )

    expect(electrical?.system.intervalMonths).toBe(72)
    expect(electrical?.conditional).toBe(false)
  })

  it('asks in Berlin, where every building counts, rather than claiming a duty', () => {
    const suggested = stateDutySuggestions(entries, 'DE-BE', null, day, [])

    expect(suggested.length).toBeGreaterThan(0)
    expect(suggested.every((one) => one.conditional)).toBe(true)
  })
})

describe('taking a suggestion over (#1293)', () => {
  it('keeps what the ordinance says on the day', () => {
    const taken = stateDutyFrom(
      own,
      {
        state: 'DE-NW',
        ruleKey: 'sonderbau',
        buildingKind: 'retail',
        systemKind: 'electrical_installation',
        intervalMonths: null,
      },
      day,
    )

    expect(taken).toEqual({
      duty: {
        state: 'DE-NW',
        ruleKey: 'sonderbau',
        ruleValidFrom: '2020-01-01',
        buildingKind: 'retail',
        systemKind: 'electrical_installation',
        intervalMonths: 72,
        intervalFromOrdinance: true,
        inspector: 'certified_expert',
        recurringBySkilledPerson: false,
        systemNote: null,
        retentionYears: 6,
        source: '§ 1 Test',
        law: 'Testverordnung',
      },
    })
  })

  it('keeps what the ordinance adds about the installation (#1308)', () => {
    const request = {
      state: 'DE-NW',
      ruleKey: 'sonderbau',
      buildingKind: 'retail',
      systemKind: 'electrical_installation',
      intervalMonths: null,
    } as const
    const noted = own.map((entry) => ({
      ...entry,
      systems: entry.systems.map((system) => ({ ...system, note: `zu ${system.kind}` })),
    }))

    expect(stateDutyFrom(noted, request, day)).toMatchObject({
      duty: { systemNote: 'zu electrical_installation' },
    })
  })

  it('takes what holds for every building over as such', () => {
    const taken = stateDutyFrom(
      own,
      {
        state: 'DE-NW',
        ruleKey: 'alle',
        buildingKind: null,
        systemKind: 'ventilation',
        intervalMonths: null,
      },
      day,
    )

    expect('duty' in taken && taken.duty.buildingKind).toBe('any')
  })

  it('refuses an ordinance the state does not have that day, and a kind or installation it does not name', () => {
    const base = {
      state: 'DE-NW' as const,
      ruleKey: 'sonderbau',
      buildingKind: 'retail' as const,
      systemKind: 'fire_alarm',
      intervalMonths: null,
    }

    expect(stateDutyFrom(own, { ...base, state: 'DE-HE' }, day)).toHaveProperty('problem')
    expect(stateDutyFrom(own, base, '2019-12-31' as IsoDate)).toHaveProperty('problem')
    expect(stateDutyFrom(own, { ...base, buildingKind: 'school' }, day)).toHaveProperty('problem')
    expect(stateDutyFrom(own, { ...base, buildingKind: null }, day)).toHaveProperty('problem')
    expect(stateDutyFrom(own, { ...base, systemKind: 'ventilation' }, day)).toHaveProperty(
      'problem',
    )
    expect(stateDutyFrom(own, base, day)).toHaveProperty('duty')
  })

  it('wants the interval from the office where the ordinance names none, in whole months up to twenty years', () => {
    const base = {
      state: 'DE-BY' as const,
      ruleKey: 'ohne_frist',
      buildingKind: 'school' as const,
      systemKind: 'lightning_protection',
    }

    expect(stateDutyFrom(own, { ...base, intervalMonths: null }, day)).toHaveProperty('problem')
    expect(stateDutyFrom(own, { ...base, intervalMonths: 0 }, day)).toHaveProperty('problem')
    expect(stateDutyFrom(own, { ...base, intervalMonths: 241 }, day)).toHaveProperty('problem')
    expect(stateDutyFrom(own, { ...base, intervalMonths: 12.5 }, day)).toHaveProperty('problem')

    const taken = stateDutyFrom(own, { ...base, intervalMonths: 240 }, day)

    expect(
      'duty' in taken && [taken.duty.intervalMonths, taken.duty.intervalFromOrdinance],
    ).toEqual([240, false])
  })

  it('refuses another interval than the ordinance names, and accepts the same', () => {
    const base = {
      state: 'DE-NW' as const,
      ruleKey: 'sonderbau',
      buildingKind: 'retail' as const,
      systemKind: 'fire_alarm',
    }

    expect(stateDutyFrom(own, { ...base, intervalMonths: 12 }, day)).toHaveProperty('problem')
    expect(stateDutyFrom(own, { ...base, intervalMonths: 36 }, day)).toHaveProperty('duty')
  })
})

describe('when a duty is due (#1293)', () => {
  it('is due an interval after the last inspection', () => {
    expect(
      stateDutyDueOn({
        intervalMonths: 36,
        lastInspectedOn: '2024-06-18' as IsoDate,
        takenOverOn: day,
      }),
    ).toBe('2027-06-18')
  })

  it('is due on the day it was taken over without a last inspection', () => {
    expect(stateDutyDueOn({ intervalMonths: 36, lastInspectedOn: null, takenOverOn: day })).toBe(
      day,
    )
  })

  it('takes a last inspection up to today, and none at all', () => {
    expect(lastInspectionProblem(null, day)).toBeNull()
    expect(lastInspectionProblem(day, day)).toBeNull()
    expect(lastInspectionProblem('1950-01-01', day)).toBeNull()
    expect(lastInspectionProblem('2026-12-16', day)).not.toBeNull()
    expect(lastInspectionProblem('1949-12-31', day)).not.toBeNull()
    expect(lastInspectionProblem('2026-02-30', day)).not.toBeNull()
    expect(lastInspectionProblem('15.12.2026', day)).not.toBeNull()
    expect(lastInspectionProblem(20261215, day)).not.toBeNull()
  })

  it('reads its interval in years where it is whole years', () => {
    expect([monthsText(72), monthsText(12), monthsText(18), monthsText(1)]).toEqual([
      '6 Jahre',
      '1 Jahr',
      '18 Monate',
      '1 Monat',
    ])
  })
})

describe('the day of an inspection just made (#1307)', () => {
  const today = '2026-12-15' as IsoDate
  const last = '2024-06-18' as IsoDate

  it('is one after the last known, up to today', () => {
    expect(newInspectionProblem('2026-12-15', last, today)).toBeNull()
    expect(newInspectionProblem('2024-06-19', last, today)).toBeNull()
    expect(newInspectionProblem('2020-01-01', null, today)).toBeNull()
  })

  it('is refused missing, as no day, ahead of today, and not after the last known', () => {
    for (const none of [undefined, null, '']) {
      expect(newInspectionProblem(none, last, today)).toBe('Es fehlt der Tag der Prüfung.')
    }

    expect(newInspectionProblem('2026-02-30', last, today)).toBe(
      'Der Tag der Prüfung ist kein Datum.',
    )
    expect(newInspectionProblem('2026-12-16', last, today)).toBe(
      'Der Tag der Prüfung liegt in der Zukunft.',
    )
    expect(newInspectionProblem('2024-06-18', last, today)).toContain(
      'schon eine Prüfung vom 18.06.2024',
    )
    expect(newInspectionProblem('2023-01-02', last, today)).toContain(
      'schon eine Prüfung vom 18.06.2024',
    )
  })
})
