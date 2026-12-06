/** A signature given in a form: the path drawn, the name typed beside it, the moment. */
export interface SignatureValue {
  readonly name: string
  readonly path: string
  readonly signedAt: string
}

/** The answers a check point takes, in the order a form offers them. */
export const checkPointResults = ['ok', 'not_ok', 'not_applicable', 'not_possible'] as const

export type CheckPointResult = (typeof checkPointResults)[number]

/** The answers of a check point as a person reads them, on screen and on paper. */
export const checkPointResultLabel: Readonly<Record<CheckPointResult, string>> = {
  ok: 'in Ordnung',
  not_ok: 'nicht in Ordnung',
  not_applicable: 'entfällt',
  not_possible: 'nicht möglich',
}

/**
 * The answer to a check point: its result, the remark that says what was
 * found or why it was not checked, and a photo where somebody took one, the
 * id of a file like the value of a photo field.
 */
export interface CheckPointValue {
  readonly result: CheckPointResult
  readonly remark?: string
  readonly photo?: string
}

/**
 * The value of one field as a filled form holds it. Numbers, measured values
 * and readings are whole thousandths of their unit, like every figure in the
 * applications of the organisation: 0,85 Ω is 850. A photo is the id of a
 * file of what the form hangs on. Nothing filled in is the key left out, not
 * an empty value.
 */
export type FieldValue = string | number | boolean | SignatureValue | CheckPointValue

/**
 * One block of a repeating group: its own values, and, for a group over a
 * list of the application, the item it is about. Under which keys a block
 * keeps the item and its id the application says (`blockKeys` of the
 * engine), because what is stored stays readable as it was written.
 */
export interface GroupBlock {
  readonly values: Readonly<Record<string, FieldValue>>
}

export type FormValue = FieldValue | readonly GroupBlock[]

/** A filled form: its values by key. */
export type FormValues = Readonly<Record<string, FormValue>>

/** Long enough for a list of findings, short enough for one transmission. */
export const longestFormText = 4000

/**
 * The longest the values of one form may be as text. Far above any form a
 * person fills in, a hundred blocks with a remark on every one included, and
 * still a size one transmission carries twice, as `from` and `to`. A table
 * that keeps filled forms holds the same length in a check.
 */
export const longestFormValues = 1_000_000

/**
 * The values of a filled form as a record carries them: JSON text. The sync
 * carries plain values and compares a field by what a device saw in it, so
 * the text a device wrote is the text it gets back, character for character.
 */
export function formValuesText(values: FormValues): string {
  return JSON.stringify(values)
}

/**
 * How deep the values of a filled form may nest: the values, a group, its
 * block, the values of the block and a signature or a check point in them are
 * five. Deeper values are no form, and text nested deep enough stops
 * PostgreSQL from reading it as JSON at all.
 */
export const deepestFormValues = 8

/** How deep the objects and lists of a JSON text nest, the brackets inside its strings not counted. */
function nestingOf(text: string): number {
  let depth = 0
  let deepest = 0
  let inString = false

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]

    if (inString) {
      if (character === '\\') {
        index += 1
      } else if (character === '"') {
        inString = false
      }
    } else if (character === '"') {
      inString = true
    } else if (character === '{' || character === '[') {
      depth += 1
      deepest = Math.max(deepest, depth)
    } else if (character === '}' || character === ']') {
      depth -= 1
    }
  }

  return deepest
}

/**
 * The values of a filled form read from the text a record carries, or null
 * when it is not the text of an object or nests deeper than any form
 * (`deepestFormValues`). Whether the values fit their definition is
 * `valuesProblem` of the engine, asked after this.
 */
export function readFormValues<Values extends FormValues = FormValues>(
  text: unknown,
): Values | null {
  if (typeof text !== 'string' || nestingOf(text) > deepestFormValues) {
    return null
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }

  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Values)
    : null
}

/** The states a filled form goes through: written while a draft, fixed once signed. */
export const formRecordStatuses = ['draft', 'signed'] as const

export type FormRecordStatus = (typeof formRecordStatuses)[number]
