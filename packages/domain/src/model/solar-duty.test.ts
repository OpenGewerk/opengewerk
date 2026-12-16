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

describe('solarDutiesOf', () => {
  it('names the duties of the state alone', () => {
    const duties = solarDutiesOf('DE-BW', '2026-12-16')

    expect(duties.length).toBeGreaterThan(0)
    expect(duties.every((duty) => duty.state === 'DE-BW')).toBe(true)
  })

  it('leaves out a duty that ended before the day', () => {
    expect(solarDutiesOf('DE-BB', '2026-06-29').length).toBeGreaterThan(0)
    expect(solarDutiesOf('DE-BB', '2026-06-30')).toEqual([])
    expect(solarDutiesOf('DE-BB', '2026-12-16')).toEqual([])
  })

  it('keeps the duty that replaced an ended one, and not the ended one', () => {
    const parking = solarDutiesFor(solarDutiesOf('DE-SH', '2026-12-16'), 'new_parking')

    expect(parking.map((duty) => duty.parkingSpacesOver)).toEqual([70])
  })

  it('keeps a duty that holds from a later day, as the building comes after the quote', () => {
    const before = solarDutiesFor(solarDutiesOf('DE-SH', '2026-01-01'), 'new_building')

    expect(before.map((duty) => duty.use)).toContain('residential')
  })

  it('knows none for a state without a solar duty', () => {
    expect(solarDutiesOf('DE-TH', '2026-12-16')).toEqual([])
  })
})

describe('solarOccasions and solarDutiesFor', () => {
  it('offers each occasion the state knows, once, in the order of the law', () => {
    expect(solarOccasions(solarDutiesOf('DE-BW', '2026-12-16'))).toEqual([
      'new_building',
      'roof_renovation',
      'new_parking',
    ])
  })

  it('names for an occasion only its own duties', () => {
    const roof = solarDutiesFor(solarDutiesOf('DE-BW', '2026-12-16'), 'roof_renovation')

    expect(roof).toHaveLength(1)
    expect(roof[0]?.source).toBe('§§ 23 und 35 Abs. 1 KlimaG BW')
  })
})

describe('solarDutyFacts', () => {
  it('names the proof where the law asks for one', () => {
    const [roof] = solarDutiesFor(solarDutiesOf('DE-BW', '2026-12-16'), 'roof_renovation')

    expect(roof && solarDutyFacts(roof)).toEqual([
      'Nachweis spätestens 12 Monate nach Fertigstellung.',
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
