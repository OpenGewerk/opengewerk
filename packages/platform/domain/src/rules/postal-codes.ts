import { type FederalState, federalStates, RuleError } from './rule.js'
import postalCodes from './state-law/postal-codes.json' with { type: 'json' }

/**
 * In which state a German postal code lies, as far as the code says it.
 *
 * Most three digit areas lie in one state, and for them the area answers. An
 * area that reaches over a border is listed code by code, each code that lies
 * in one state with that state; a code that lies in two (31 of them, such as
 * the ones a village on the border shares with its neighbour) is in neither
 * list and gets no answer. Neither does a code that is not five digits. Who
 * keeps the address then chooses the state, and the choice stands over the
 * code.
 *
 * Derived from the postal codes of GeoNames (geonames.org), CC BY 4.0.
 */
interface PostalCodeFile {
  readonly package: string
  readonly note: string
  readonly researched: string
  readonly prefixes: Readonly<Record<string, string>>
  readonly codes: Readonly<Record<string, string>>
}

function checkedTable(
  table: Readonly<Record<string, string>>,
  digits: number,
  where: string,
): ReadonlyMap<string, FederalState> {
  const checked = new Map<string, FederalState>()
  const shape = new RegExp(`^\\d{${digits}}$`)

  for (const [key, state] of Object.entries(table)) {
    if (!shape.test(key)) {
      throw new RuleError(`${where}: ${key} hat nicht ${digits} Ziffern.`)
    }

    if (!(federalStates as readonly string[]).includes(state)) {
      throw new RuleError(`${where}: ${state} bei ${key} ist kein Land.`)
    }

    checked.set(key, state as FederalState)
  }

  return checked
}

/**
 * The two tables, checked the way the rule packages are: a key that is no
 * area or code, or a state that is none, stops the start. A code that sits in
 * an area of one state would give two answers for one address and stops it
 * as well.
 */
export function postalCodeTablesOf(file: PostalCodeFile): {
  readonly prefixes: ReadonlyMap<string, FederalState>
  readonly codes: ReadonlyMap<string, FederalState>
} {
  const prefixes = checkedTable(file.prefixes, 3, 'Postleitzahlen, Bereiche')
  const codes = checkedTable(file.codes, 5, 'Postleitzahlen, Codes')

  for (const code of codes.keys()) {
    if (prefixes.has(code.slice(0, 3))) {
      throw new RuleError(
        `Postleitzahlen: ${code} steht einzeln, obwohl sein Bereich ganz in einem Land liegt.`,
      )
    }
  }

  return { prefixes, codes }
}

const tables = /* @__PURE__ */ postalCodeTablesOf(postalCodes)

/**
 * The state a German postal code lies in, or none where the code does not
 * say: not five digits, or a code that lies in two states. Spaces around it
 * do not count.
 */
export function federalStateOfPostalCode(
  postalCode: string | null | undefined,
): FederalState | null {
  const code = (postalCode ?? '').trim()

  if (!/^\d{5}$/.test(code)) {
    return null
  }

  return tables.codes.get(code) ?? tables.prefixes.get(code.slice(0, 3)) ?? null
}
