import { fieldsOf, formValuesText, readFormValues } from '@opengewerk/domain'
import type {
  BlockField,
  FieldValue,
  FormDefinition,
  FormField,
  FormValue,
  FormValues,
  GroupBlock,
  RecordState,
  SignatureValue,
  SyncConflict,
} from '@opengewerk/domain'
import type { TakeApart } from '@opengewerk/platform-web'
import { moment } from '@opengewerk/platform-web/format'
import { maybeText } from '@opengewerk/platform-web/sync'
import type { SyncClient } from '@opengewerk/platform-web/sync'

import { mergedAnswers, same } from './merged-answers.js'
import { fieldLabel } from './naming.js'
import { blockHeading, blocksOf, circuitProtection, definitionOf, shownValue } from './protocols.js'
import { reportDefinitionFor, reportDefinitionsIn } from './report-fields.js'

/**
 * The answers of a protocol, and the fields of a report, on the card of a
 * conflict (#1367). They travel as one text, and beside another text nobody
 * finds the one answer that was changed: the card shows every answer the
 * version of the device would change, under the name it has in the form.
 *
 * Loaded with the first conflict about one, because it needs the forms.
 */

type Shown = (field: BlockField, value: FieldValue | undefined) => string

/** An answer beside the others, as somebody reads it. */
type Answer = NonNullable<ReturnType<TakeApart>>['answers'][number]

// Asked of whatever the text held: nobody checked what a conflict keeps.
const isSignature = (value: unknown): value is SignatureValue =>
  typeof value === 'object' &&
  value !== null &&
  'signedAt' in value &&
  typeof value.signedAt === 'string' &&
  !Number.isNaN(Date.parse(value.signedAt))
const isBlock = (value: unknown): value is GroupBlock =>
  typeof value === 'object' &&
  value !== null &&
  'values' in value &&
  typeof value.values === 'object' &&
  value.values !== null

/** The answers in such a text, or null where its blocks are none: the card then shows it as it is. */
function answersOf(text: unknown): FormValues | null {
  const values = readFormValues(text)

  return values !== null &&
    Object.values(values).every((value: unknown) => !Array.isArray(value) || value.every(isBlock))
    ? values
    : null
}

const counted = (many: number) => (many === 1 ? '1 Angabe' : `${String(many)} Angaben`)

/** An answer of the form itself, or one its definition does not know. */
function answerText(field: FormField | null, value: FormValue | undefined, shown: Shown): string {
  if (isSignature(value)) {
    return `${value.name}, ${moment(value.signedAt)}`
  }

  if (value === undefined || field?.kind === 'signature') {
    return 'nicht angegeben'
  }

  return field === null || field.kind === 'group'
    ? typeof value === 'object'
      ? 'eingetragen'
      : String(value)
    : shown(field, value as FieldValue)
}

/** Without the key as well, which the server takes for a free block. */
const isFree = (block: GroupBlock): boolean => typeof block.circuitId !== 'string'

/** The same block in another version: its circuit tells it, and a free one its place. */
const inPlaceOf = (
  blocks: readonly GroupBlock[],
  block: GroupBlock,
  index: number,
): GroupBlock | undefined =>
  isFree(block)
    ? [blocks[index]].find((each) => each !== undefined && isFree(each))
    : blocks.find((each) => each.circuitId === block.circuitId)

/** What a block took over from the circuit chart, in one line. */
const circuitText = (block: GroupBlock | undefined): string =>
  block?.circuit
    ? [blockHeading(block, 0), circuitProtection(block.circuit)].filter(Boolean).join(', ')
    : 'nicht angegeben'

/** What the blocks of a group hold differently, answer by answer. */
function blockAnswers(
  field: Extract<FormField, { readonly kind: 'group' }>,
  [taken, theirs, seen]: readonly [
    readonly GroupBlock[],
    readonly GroupBlock[],
    readonly GroupBlock[],
  ],
  shown: Shown,
): readonly Answer[] {
  const added = taken.filter((block, index) => inPlaceOf(theirs, block, index) === undefined)
  const either = [...theirs, ...added]

  return either.flatMap((block): readonly Answer[] => {
    const index = theirs.includes(block) ? theirs.indexOf(block) : taken.indexOf(block)
    const mine = inPlaceOf(taken, block, index)
    const other = inPlaceOf(theirs, block, index)
    const before = inPlaceOf(seen, block, index)
    const key = `${field.key} ${block.circuitId ?? String(index)}`
    const heading = blockHeading(block, index)

    // A whole block more or less is one answer: its fields one by one would
    // hide that it is the block itself that comes or goes.
    if (mine === undefined || other === undefined) {
      const present = (each: GroupBlock | undefined) =>
        each === undefined
          ? 'nicht im Protokoll'
          : `im Protokoll, ${counted(Object.keys(each.values).length)}`

      return [
        {
          key,
          label: heading,
          wanted: present(mine),
          seen: present(before),
          found: present(other),
        },
      ]
    }

    const nested = [
      ...field.fields.map((each) => each.key),
      ...Object.keys({ ...other.values, ...mine.values }).filter(
        (each) => !field.fields.some((known) => known.key === each),
      ),
    ]

    return [
      ...(same(mine.circuit, other.circuit)
        ? []
        : [
            {
              key: `${key} circuit`,
              label: `${heading}, Stromkreis`,
              wanted: circuitText(mine),
              seen: circuitText(before),
              found: circuitText(other),
            },
          ]),
      ...nested
        .filter((each) => !same(mine.values[each], other.values[each]))
        .map((each) => {
          const known = field.fields.find((candidate) => candidate.key === each) ?? null
          const read = (from: GroupBlock | undefined) =>
            answerText(known, from?.values[each], shown)

          return {
            key: `${key} ${each}`,
            label: `${heading}, ${known?.label ?? each}`,
            wanted: read(mine),
            seen: read(before),
            found: read(other),
          }
        }),
    ]
  })
}

/** A picture under the name it has among the files, where this device knows it. */
function shownWith(client: SyncClient): Shown {
  return (field, value) => {
    const title =
      field.kind === 'photo' && typeof value === 'string'
        ? maybeText(client.get('attachments', value), 'title')
        : null

    return shownValue(field, value, title ? [{ value: String(value), label: title }] : [])
  }
}

/** A form of a version this build does not know: its answers go together by their keys alone. */
const unknownForm = { sections: [] } as unknown as FormDefinition

/** Whether the version of the device goes in whole, or with what was entered elsewhere since. */
type InWhole = (wanted: SyncConflict['wanted'], record: RecordState) => boolean

/** What takes the answers of one kind of form apart, by the field that holds them. */
function answersIn(
  name: string,
  definitionFor: (
    client: SyncClient,
    record: RecordState,
    wanted: SyncConflict['wanted'],
  ) => FormDefinition | null,
  inWhole: InWhole,
): TakeApart {
  return (client, conflict, record, found) => {
    const wanted = answersOf(conflict.wanted[name])

    if (wanted === null) {
      return null
    }

    const definition = definitionFor(client, record, conflict.wanted)
    const seen = answersOf(conflict.seen[name]) ?? {}
    const theirs = answersOf(found) ?? {}
    const taken = inWhole(conflict.wanted, record)
      ? wanted
      : mergedAnswers(definition ?? unknownForm, wanted, seen, theirs).values
    const text = formValuesText(taken)

    if (definition === null) {
      const many = (values: FormValues) => counted(Object.keys(values).length)

      return {
        answers: same(taken, theirs)
          ? []
          : [
              {
                key: name,
                label: fieldLabel(name),
                wanted: many(taken),
                seen: many(seen),
                found: many(theirs),
              },
            ],
        taken: text,
      }
    }

    const shown = shownWith(client)
    const fields = fieldsOf(definition)
    const keys = [
      ...fields.map((field) => field.key),
      ...Object.keys({ ...theirs, ...taken }).filter(
        (key) => !fields.some((field) => field.key === key),
      ),
    ]

    return {
      answers: keys
        .filter((key) => !same(taken[key], theirs[key]))
        .flatMap((key): readonly Answer[] => {
          const field = fields.find((each) => each.key === key) ?? null

          return field?.kind === 'group'
            ? blockAnswers(
                field,
                [blocksOf(taken[key]), blocksOf(theirs[key]), blocksOf(seen[key])],
                shown,
              )
            : [
                {
                  key,
                  label: field?.label ?? key,
                  wanted: answerText(field, taken[key], shown),
                  seen: answerText(field, seen[key], shown),
                  found: answerText(field, theirs[key], shown),
                },
              ]
        }),
      taken: text,
    }
  }
}

/**
 * The answers of a protocol. Signed are those that stood under the signature:
 * one of somebody else among them nobody has signed, so they go in as they are.
 */
export const protocolAnswers = answersIn(
  'values',
  (_client, record) => definitionOf(record),
  (wanted) => wanted['status'] === 'signed',
)

/**
 * The fields a business gave its reports. Filled in on both sides in two
 * versions of them, the answers do not go together, and those of the device
 * stand with its version.
 */
export const reportAnswers = answersIn(
  'fieldValues',
  (client, record, wanted) =>
    reportDefinitionFor(
      { ...record, ...(wanted['fieldsVersion'] && { fieldsVersion: wanted['fieldsVersion'] }) },
      reportDefinitionsIn(client.list('form_definitions')),
    ),
  (wanted, record) =>
    typeof wanted['fieldsVersion'] === 'number' &&
    typeof record['fieldsVersion'] === 'number' &&
    wanted['fieldsVersion'] !== record['fieldsVersion'],
)
