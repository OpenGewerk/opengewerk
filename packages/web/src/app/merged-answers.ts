import { fieldsOf } from '@opengewerk/domain'
import type {
  FieldValue,
  FormDefinition,
  FormField,
  FormValue,
  FormValues,
  GroupBlock,
} from '@opengewerk/domain'

/** An answer that was changed here and elsewhere, each time to something else. */
export interface Clash {
  /** The key of the group its block belongs to, null for an answer of the form itself. */
  readonly group: string | null
  /** The block of a group it stands in, null for an answer of the form itself. */
  readonly block: GroupBlock | null
  /**
   * Null where the form does not know the answer, whose key is then all there
   * is to say. The group itself with a block: what hangs on its circuit.
   */
  readonly field: FormField | null
  readonly key: string
  /** What stands there by now, saved elsewhere. */
  readonly theirs: FormValue | undefined
}

/** An answer as text, its keys in one order: emptied and typed anew, a key goes to the end. */
const asText = (value: unknown) =>
  JSON.stringify({ value }, (_, each: unknown) =>
    typeof each === 'object' && each !== null && !Array.isArray(each)
      ? Object.fromEntries(
          Object.entries(each).sort(([one], [other]) => (one < other ? -1 : one > other ? 1 : 0)),
        )
      : each,
  )

export const same = (one: unknown, other: unknown) => asText(one) === asText(other)

/**
 * Three versions of the same answers put together, key by key: what was
 * changed on one side only stands as it was changed there. `both` decides
 * where both sides changed one, each to something else. The keys keep the
 * order of `theirs`, so that nothing changed here is the same text again.
 */
function together<Value>(
  mine: Readonly<Record<string, Value>>,
  before: Readonly<Record<string, Value>>,
  theirs: Readonly<Record<string, Value>>,
  both: (key: string) => Value | undefined,
): Readonly<Record<string, Value>> {
  const keys = new Set([...Object.keys(theirs), ...Object.keys(mine)])

  return Object.fromEntries(
    [...keys].flatMap((key) => {
      const value =
        same(mine[key], before[key]) || same(mine[key], theirs[key])
          ? theirs[key]
          : same(theirs[key], before[key])
            ? mine[key]
            : both(key)

      return value === undefined ? [] : [[key, value]]
    }),
  )
}

const blocksIn = (value: FormValue | undefined): readonly GroupBlock[] =>
  Array.isArray(value) ? (value as readonly GroupBlock[]) : []

/**
 * What a protocol holds once the answers changed on this screen are saved over
 * a version that came in meanwhile (#1366): the answers of both sides, each
 * where it was changed. The values travel as one field, so the sync itself
 * sees one change after the other and the later one would take the earlier
 * away without a word.
 *
 * Where both sides changed the same answer, the one from here stands, or with
 * `standing` theirs or the one from before, and is named in `clashes`; whoever
 * saves decides about it.
 * A block is the same one where it is about the same circuit, and what hangs on
 * that circuit counts as one answer: the limits are worked out from it. Free
 * blocks have nothing to tell them by, and a group of them counts as one answer.
 */
export function mergedAnswers(
  definition: FormDefinition,
  mine: FormValues,
  before: FormValues,
  theirs: FormValues,
  standing: 'mine' | 'theirs' | 'before' = 'mine',
): { readonly values: FormValues; readonly clashes: readonly Clash[] } {
  const clashes: Clash[] = []
  const fields = fieldsOf(definition)

  const values = together<FormValue>(mine, before, theirs, (key) => {
    const field = fields.find((each) => each.key === key) ?? null
    const lists = [mine, theirs, before].map((each) => blocksIn(each[key]))

    if (
      field?.kind !== 'group' ||
      // Without the key as well, which the server takes for a free block.
      lists.some((blocks) => blocks.some((block) => typeof block.circuitId !== 'string'))
    ) {
      clashes.push({ group: null, block: null, field, key, theirs: theirs[key] })

      return { mine, theirs, before }[standing][key]
    }

    const circuits = new Set(
      [...blocksIn(theirs[key]), ...blocksIn(mine[key])].map((block) => block.circuitId),
    )

    return [...circuits].flatMap((circuit): readonly GroupBlock[] => {
      const [here, there, earlier] = lists.map((blocks) =>
        blocks.find((block) => block.circuitId === circuit),
      )

      if (here === undefined || there === undefined) {
        // Gone on one side with its circuit: it goes, unless the other side
        // entered something in it since, or took its circuit over anew.
        const left = here ?? there
        const untouched =
          earlier && same(left?.values, earlier.values) && same(left?.circuit, earlier.circuit)

        return left === undefined || untouched ? [] : [left]
      }

      // It comes from the chart, and both sides may have taken it over anew,
      // each while the chart said something else.
      const circuitOnBoth = () => {
        clashes.push({
          group: key,
          block: there,
          field,
          key: 'circuit',
          theirs: [{ ...there, values: {} }],
        })

        return {
          mine: here.circuit,
          theirs: there.circuit,
          before: earlier?.circuit ?? null,
        }[standing]
      }

      return [
        {
          ...there,
          circuit:
            same(here.circuit, earlier?.circuit) || same(here.circuit, there.circuit)
              ? there.circuit
              : same(there.circuit, earlier?.circuit)
                ? here.circuit
                : circuitOnBoth(),
          values: together<FieldValue>(
            here.values,
            earlier?.values ?? {},
            there.values,
            (nested) => {
              clashes.push({
                group: key,
                block: there,
                field: field.fields.find((each) => each.key === nested) ?? null,
                key: nested,
                theirs: there.values[nested],
              })

              return { mine: here, theirs: there, before: earlier }[standing]?.values[nested]
            },
          ),
        },
      ]
    })
  })

  return { values, clashes }
}
