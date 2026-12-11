/**
 * What a DATANORM delivery names, as the reader of the foundation hands it on
 * (opengewerk-haustechnik#652): the units it knows an article in, the four
 * steps of its price unit, and the metals with the copper figures of a
 * catalogue. Each application decides what it keeps of that: one stock counts
 * in fewer units, another application keeps the metals for a surcharge.
 */

/**
 * The units the reader recognises in the four characters DATANORM 4 gives an
 * article, "Stck" or "Psch", by key. An application that counts in fewer of
 * them says what it does with the rest.
 */
export const datanormUnits = [
  'piece',
  'hour',
  'day',
  'metre',
  'square_metre',
  'cubic_metre',
  'kilogram',
  'litre',
  'package',
  'flat_rate',
] as const

export type DatanormUnit = (typeof datanormUnits)[number]

/**
 * The four steps of DATANORM's price unit and nothing in between, so that
 * "je 100 Stk." is a figure a person reads without doing sums. In the
 * e-invoice it is the base quantity of the price (BT-149).
 */
export const priceBases = [1, 10, 100, 1000] as const

export type PriceBase = (typeof priceBases)[number]

/** The metals a catalogue states the weight of, for the surcharge of a wholesaler. */
export const metals = ['copper', 'aluminium', 'silver', 'brass'] as const

export type Metal = (typeof metals)[number]

/** A metal by its German name, as a page and a refusal say it. */
export const metalNames: Readonly<Record<Metal, string>> = {
  copper: 'Kupfer',
  aluminium: 'Aluminium',
  silver: 'Silber',
  brass: 'Messing',
}

/**
 * The metal an article holds as a catalogue states it: the base its price
 * already contains, in euros for 100 kg, and the weight in grams for 1000 of
 * the article's units.
 */
export interface Copper {
  readonly baseEuros: number
  readonly gramsPerThousand: number
}

/** The largest copper figures a catalogue writes, seven digits each. */
export const copperLimits = { baseEuros: 9_999_999, gramsPerThousand: 999_999_900 } as const
