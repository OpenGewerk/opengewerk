import type { StateLawSolar } from '@opengewerk/platform-domain/state-law'
import { describe, expect, it } from 'vitest'
import {
  quoteIsForPv,
  solarDutiesFor,
  solarDutiesOf,
  solarDutyFacts,
  solarOccasions,
  solarUseLabel,
} from '../state-duty.js'

/**
 * The hint at the solar duty in a quote for a PV system (#1295): which quote
 * gets it, which duties of a state it names, and what it says about each.
 */

describe('quoteIsForPv', () => {
  it('is a quote whose installation is a PV system', () => {
    expect(quoteIsForPv('quote', 'pv_system', [])).toBe(true)
  })

  it('is a quote without an installation that has a line at the zero rate', () => {
    expect(quoteIsForPv('quote', null, ['standard', 'zero'])).toBe(true)
  })

  it('is not a quote without an installation and without a line at the zero rate', () => {
    expect(quoteIsForPv('quote', null, ['standard', 'reduced'])).toBe(false)
  })

  it('is not a quote for a storage, though its lines are at the zero rate', () => {
    expect(quoteIsForPv('quote', 'battery', ['zero'])).toBe(false)
  })

  it('is no other kind of document, not even an order confirmation for a PV system', () => {
    expect(quoteIsForPv('order_confirmation', 'pv_system', ['zero'])).toBe(false)
    expect(quoteIsForPv('final_invoice', null, ['zero'])).toBe(false)
  })
})

const own = (duties: readonly StateLawSolar[]) => duties.filter((duty) => duty.state !== 'DE')

describe('solarDutiesOf', () => {
  it('names the duties of the state and after them the federal ones, of no other state', () => {
    const states = solarDutiesOf('DE-BW', '2026-12-16').map((duty) => duty.state)

    expect([...new Set(states)]).toEqual(['DE-BW', 'DE'])
    expect(states).toEqual([...states].sort().reverse())
  })

  it('leaves out a duty that ended before the day', () => {
    expect(own(solarDutiesOf('DE-BB', '2026-06-29')).length).toBeGreaterThan(0)
    expect(own(solarDutiesOf('DE-BB', '2026-06-30'))).toEqual([])
    expect(own(solarDutiesOf('DE-BB', '2026-12-16'))).toEqual([])
  })

  it('keeps the duty that replaced an ended one, and not the ended one', () => {
    const parking = solarDutiesFor(own(solarDutiesOf('DE-SH', '2026-12-16')), 'new_parking')

    expect(parking.map((duty) => duty.parkingSpacesOver)).toEqual([70])
  })

  it('keeps a duty that holds from a later day, as the building comes after the quote', () => {
    const before = solarDutiesFor(solarDutiesOf('DE-SH', '2026-01-01'), 'new_building')

    expect(before.map((duty) => duty.use)).toContain('residential')
  })

  it('knows only the federal ones for a state without a solar duty (#1474)', () => {
    const duties = solarDutiesOf('DE-TH', '2026-12-16')

    expect(own(duties)).toEqual([])
    expect(
      solarDutiesFor(duties, 'new_building').map((duty) => [duty.use, duty.validFrom]),
    ).toEqual([
      ['public', '2027-01-01'],
      ['non_residential', '2027-01-01'],
      ['residential', '2030-01-01'],
    ])
    // The steps for public buildings that stand follow each other, and one that is over goes.
    expect(
      solarDutiesFor(solarDutiesOf('DE-TH', '2029-01-01'), 'existing_building')
        .filter((duty) => duty.use === 'public')
        .map((duty) => duty.area?.squareMetres),
    ).toEqual([750, 250])
  })
})

describe('solarOccasions and solarDutiesFor', () => {
  it('offers each occasion the state knows, once, in the order of the law', () => {
    expect(solarOccasions(solarDutiesOf('DE-BW', '2026-12-16'))).toEqual([
      'new_building',
      'roof_renovation',
      'new_parking',
      'existing_building',
    ])
  })

  it('names for an occasion only its own duties', () => {
    const roof = solarDutiesFor(solarDutiesOf('DE-BW', '2026-12-16'), 'roof_renovation')

    expect(roof).toHaveLength(1)
    expect(roof[0]?.source).toBe('§§ 23 und 35 Abs. 1 KlimaG BW, §§ 4 und 6 PVPf-VO')
  })
})

describe('solarDutyFacts', () => {
  it('names the share with what it is measured by, and the proof where the law asks for one', () => {
    const [roof] = solarDutiesFor(solarDutiesOf('DE-BW', '2026-12-16'), 'roof_renovation')

    expect(roof && solarDutyFacts(roof)).toEqual([
      'Ab 50 m² Nutzfläche.',
      'Mindestanteil: 60 % der geeigneten Dachflächen.',
      'Nachweis spätestens 12 Monate nach Fertigstellung.',
    ])
  })

  it('leaves no state without an occasion, since the federal duties hold in all of them', () => {
    for (const state of ['DE-TH', 'DE-MV', 'DE-SN', 'DE-ST', 'DE-BB'] as const) {
      expect(solarOccasions(solarDutiesOf(state, '2026-12-30')), state).not.toEqual([])
    }
  })

  it('keeps the day a duty began where a version only changed its extent, and not where a step brings more buildings in', () => {
    const since = (state: 'DE-BW' | 'DE-NW', key: string, day: string) => {
      const duty = solarDutiesOf(state, day).find((each) => each.key === key)

      expect(duty, key).toBeDefined()

      return duty?.dutySince
    }

    expect(since('DE-NW', 'new_parking', '2026-12-16')).toBe('2024-01-01')
    expect(since('DE-NW', 'new_non_residential', '2026-12-16')).toBe('2024-01-02')
    expect(since('DE-BW', 'federal_existing_public', '2031-01-01')).toBeUndefined()
  })

  it('says of a renovated public roof in Berlin that it is only to be made fit', () => {
    const roof = solarDutiesFor(solarDutiesOf('DE-BE', '2026-12-16'), 'roof_renovation').find(
      ({ key }) => key === 'roof_public',
    )

    expect(roof && solarDutyFacts(roof)).toEqual([
      'Das Dach ist dabei statisch und technisch für Solaranlagen vorzubereiten, mehr verlangt dieser Eintrag nicht.',
    ])
  })

  it('says of the federal duty for car parks that only roofed ones are meant', () => {
    const federal = solarDutiesFor(solarDutiesOf('DE-TH', '2030-01-01'), 'new_parking')

    expect(federal.map(solarDutyFacts)).toEqual([
      ['Nur überdachte Parkplätze, die an ein Gebäude angrenzen.', 'Bei mehr als 2 Stellplätzen.'],
    ])
  })

  it('names area, share and proof of a duty in Rhineland-Palatinate', () => {
    const [commercial] = solarDutiesFor(solarDutiesOf('DE-RP', '2026-12-16'), 'new_building')

    expect(commercial && solarDutyFacts(commercial)).toEqual([
      'Bei mehr als 100 m² Nutzfläche.',
      'Mindestanteil der Fläche: 60 %.',
      'Nachweis spätestens 3 Monate nach Fertigstellung.',
    ])
  })

  it('names the parking spaces from which a car park duty holds', () => {
    const [extension] = solarDutiesFor(solarDutiesOf('DE-SH', '2026-12-16'), 'parking_extension')

    expect(extension && solarDutyFacts(extension)).toEqual(['Bei mehr als 69 neuen Stellplätzen.'])
  })
})

describe('solarUseLabel', () => {
  it('speaks of buildings or of car parks, after the occasion', () => {
    expect(solarUseLabel('roof_renovation', 'any')).toBe('Alle Gebäude')
    expect(solarUseLabel('new_parking', 'any')).toBe('Alle Parkplätze')
  })
})
