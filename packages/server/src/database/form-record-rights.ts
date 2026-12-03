import { isAllowed } from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { and, isNotNull, not, or, type SQL, sql } from 'drizzle-orm'

import { tradeFormDefinitions } from '../forms/registry.js'
import { formRecords } from './schema/index.js'

/**
 * The forms that take the customer of the site into a field, with those
 * fields: the operator of a commissioning, the client of an acceptance, each
 * with name and address (`fromStructure` with `operator`). Their signature,
 * `<field>_signature`, carries the name the screen starts from the same
 * customer.
 */
const customerFields = fieldsTaking(['operator'])

/**
 * The most brackets that open an object or a list in values the rules read.
 * PostgreSQL parses JSON on its stack and breaks off the whole statement
 * where it is nested deeper than the stack reaches, ten thousand deep or so
 * with the stack it has by default,
 * `pg_input_is_valid` included; a protocol like that broke every pull it lay
 * in. Counting the brackets parses nothing, and their number bounds the
 * depth; a bracket in a text counts as well and only makes the rule
 * stricter. Values with more are taken to name the customer.
 */
const mostBrackets = 5000

/**
 * The forms that take something of the job into a field, with those fields:
 * the work of an acceptance with the designation and number of the job, its
 * building and whether VOB was agreed.
 */
const jobFields = fieldsTaking(['job_work', 'job_building', 'job_vob'])

/** The forms with fields the structure fills from one of these figures, with those fields. */
function fieldsTaking(figures: readonly string[]) {
  return tradeFormDefinitions.flatMap((definition) => {
    const fields = Object.entries(definition.fromStructure ?? {})
      .filter(([, figure]) => figures.includes(figure))
      .map(([key]) => key)

    return fields.length === 0 ? [] : [{ key: definition.key, version: definition.version, fields }]
  })
}

/**
 * Whether a protocol names the customer: one of those forms with the field
 * filled in or its signature there, never unknown (`coalesce`), since a
 * narrowing that is null keeps the row from everybody. Values of such a form
 * that are no JSON object are taken to name them, so that nothing goes out
 * that nobody could look into, and so are values that write a key of their
 * top level twice: the rule reads the last of them, a device gets the text
 * with both.
 */
function namesTheCustomer(): SQL {
  const values = sql`${formRecords.values}::jsonb`
  const forms = customerFields.map(
    ({ key, version, fields }) =>
      sql`(${formRecords.definitionKey} = ${key} and ${formRecords.definitionVersion} = ${version} and (case when length(${formRecords.values}) - length(translate(${formRecords.values}, '[{', '')) > ${mostBrackets} then true when not pg_input_is_valid(${formRecords.values}, 'jsonb') then true when jsonb_typeof(${values}) <> 'object' then true when (select count(*) from json_object_keys(${formRecords.values}::json)) <> (select count(*) from jsonb_object_keys(${values})) then true else (${sql.join(
        fields.map(
          (field) =>
            sql`coalesce(${values} ->> ${field}, '') <> '' or coalesce(jsonb_typeof(${values} -> ${`${field}_signature`}), '') = 'object'`,
        ),
        sql` or `,
      )}) end))`,
  )

  return forms.length === 0 ? sql`false` : sql`(${sql.join(forms, sql` or `)})`
}

/**
 * A text JSON read, gone through as it is written, without recursion: the
 * keys of its top level, a key written twice twice, each as JSON reads it
 * (`\u006f` is `o`), and whether PostgreSQL would take every text and number
 * in it. `JSON.parse` keeps only the last of two values of one key, while
 * PostgreSQL refuses the text for the first already, so every text is read
 * where it is written. Only for a text `JSON.parse` read.
 */
function readWritten(text: string): { readonly keys: string[]; readonly sound: boolean } {
  const keys: string[] = []
  let depth = 0
  let at = 0

  while (at < text.length) {
    const character = text[at] ?? ''

    if (character === '"') {
      let end = at + 1

      while (end < text.length && text[end] !== '"') {
        end += text[end] === '\\' ? 2 : 1
      }

      const decoded = JSON.parse(text.slice(at, end + 1)) as string

      if (!storableText(decoded)) {
        return { keys, sound: false }
      }

      let after = end + 1

      while (after < text.length && ' \t\n\r'.includes(text[after] ?? '')) {
        after += 1
      }

      if (depth === 1 && text[after] === ':') {
        keys.push(decoded)
      }

      at = end + 1
      continue
    }

    if (character === '-' || (character >= '0' && character <= '9')) {
      let end = at + 1

      while (end < text.length && '0123456789+-.eE'.includes(text[end] ?? '')) {
        end += 1
      }

      if (!storableNumber(text.slice(at, end))) {
        return { keys, sound: false }
      }

      at = end
      continue
    }

    if (character === '{' || character === '[') {
      depth += 1
    } else if (character === '}' || character === ']') {
      depth -= 1
    }

    at += 1
  }

  return { keys, sound: true }
}

/**
 * Whether a number as JSON writes it could stand in PostgreSQL, measured as
 * `numeric` reads it and not as JavaScript does, which reads a number beyond
 * its own range as infinite or as zero: an exponent read digit by digit up to
 * half of the largest 32-bit integer, at most 16383 digits after the point
 * once the exponent moved it, and the first digit that is not zero in a group
 * of four digits whose weight fits 16 bits. Zero has the weight 0.
 */
function storableNumber(token: string): boolean {
  const parts = /^-?([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?)([0-9]+))?$/.exec(token)

  if (parts === null) {
    return false
  }

  const whole = parts[1] ?? ''
  const fraction = parts[2] ?? ''
  let exponent = 0

  for (const digit of parts[4] ?? '') {
    exponent = exponent * 10 + Number(digit)

    if (exponent > 1073741823) {
      return false
    }
  }

  exponent = parts[3] === '-' ? -exponent : exponent

  const scale = Math.max(0, fraction.length - exponent)
  const first = `${whole}${fraction}`.search(/[1-9]/)
  const weight = first === -1 ? 0 : Math.floor((whole.length - 1 - first + exponent) / 4)

  return scale <= 16383 && weight >= -32768 && weight <= 32767
}

/**
 * Whether a text JSON read could stand in a row of JSON in PostgreSQL: no
 * character zero and no half of a pair of surrogates, both of which it
 * refuses where JavaScript reads them.
 */
function storableText(text: string): boolean {
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at)

    if (code === 0 || (code >= 0xdc00 && code <= 0xdfff)) {
      return false
    }

    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(at + 1)

      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return false
      }

      at += 1
    }
  }

  return true
}

/**
 * Whether a value of a protocol names the customer, as `namesTheCustomer`
 * asks it of a row, for a value no row holds: what a conflict keeps of the
 * device. A value that is no text, no JSON object, holds a text PostgreSQL
 * would refuse, or writes a key of its top level twice is taken to name him,
 * as a row would be.
 */
export function valuesNameTheCustomer(key: unknown, version: unknown, value: unknown): boolean {
  const form = customerFields.find((entry) => entry.key === key && entry.version === version)

  return form !== undefined && fillsFields(form.fields, value)
}

/**
 * Whether values fill one of these fields or sign it, as `namesTheCustomer`
 * reads a row: values that are no text, no JSON object, hold a text
 * PostgreSQL would refuse, or write a key of their top level twice are taken
 * to fill them.
 */
function fillsFields(fieldsOfTheForm: readonly string[], value: unknown): boolean {
  return fills(readValues(value), fieldsOfTheForm)
}

/**
 * Values as the rules read them, once for every form they are measured by:
 * none, values nobody can look into (`opaque`), or the fields of a JSON
 * object. Opaque are values that are no text, have more brackets than the
 * rule in SQL reads, are no JSON object, hold a text or a number PostgreSQL
 * refuses where it is written, or write a key of their top level twice.
 */
type ReadValues = null | 'opaque' | Readonly<Record<string, unknown>>

function readValues(value: unknown): ReadValues {
  if (value === undefined || value === null) {
    return null
  }

  if (typeof value !== 'string') {
    return 'opaque'
  }

  let brackets = 0

  for (const character of value) {
    if (character === '[' || character === '{') {
      brackets += 1
    }
  }

  if (brackets > mostBrackets) {
    return 'opaque'
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(value)
  } catch {
    return 'opaque'
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return 'opaque'
  }

  const written = readWritten(value)

  if (!written.sound || new Set(written.keys).size !== written.keys.length) {
    return 'opaque'
  }

  return parsed as Record<string, unknown>
}

/** Whether values read fill one of these fields or sign it. */
function fills(read: ReadValues, fieldsOfTheForm: readonly string[]): boolean {
  if (read === null) {
    return false
  }

  if (read === 'opaque') {
    return true
  }

  const fields = read

  return fieldsOfTheForm.some((field) => {
    const named = fields[field]
    const signature = fields[`${field}_signature`]

    return (
      (named !== undefined && named !== null && named !== '') ||
      (typeof signature === 'object' && signature !== null && !Array.isArray(signature))
    )
  })
}

/**
 * Whether what a conflict keeps of a protocol names the customer by any form
 * that takes him: a draft may have gone to another form since the device
 * sent it, and only those forms have such fields.
 */
export function keptNamesTheCustomer(value: unknown): boolean {
  const read = readValues(value)

  return customerFields.some((form) => fills(read, form.fields))
}

/**
 * Whether what a conflict keeps of a protocol names a job: a job it hangs on,
 * or values that fill a field some form takes from the job, by any such form.
 */
export function keptNamesTheJob(kept: Readonly<Record<string, unknown>>): boolean {
  if (kept['jobId'] !== undefined && kept['jobId'] !== null) {
    return true
  }

  const read = readValues(kept['values'])

  return jobFields.some((form) => fills(read, form.fields))
}

/**
 * What a conflict about a protocol keeps of the device, measured once as it
 * is written (`conflictMarks` of the sync): `customer` where what the device
 * wanted to write or had seen names the customer, `job` where it holds the
 * work of a job. Against both, since the device may have sent it while the
 * person still had the rights. The list of the conflicts goes by these marks
 * alone and reads no value again.
 */
export function formRecordConflictMarks(
  entity: string,
  kept: {
    readonly wanted: Readonly<Record<string, unknown>>
    readonly seen: Readonly<Record<string, unknown>>
  },
): readonly string[] {
  if (entity !== 'form_records') {
    return []
  }

  const values = [kept.wanted, kept.seen]

  return [
    ...(values.some((one) => keptNamesTheCustomer(one['values'])) ? ['customer'] : []),
    ...(values.some((one) => keptNamesTheJob(one)) ? ['job'] : []),
  ]
}

/**
 * The protocols a person reads with the right to see installations alone
 * (GHSA-cf5m-c47g-5jrv), as the prints show them (GHSA-3j7w-89qg-mfxh): an
 * acceptance of a job without an installation only with the right to see
 * jobs, and a protocol that names the customer only with the right to see
 * customers, or for whoever wrote it last without that right. Somebody who
 * enters the operator on site without it keeps the protocol and goes on with
 * it: what it holds then is what they wrote themselves. Once somebody else
 * changes it, or they change it with the right, it is kept from them again,
 * once the right is gone. The mark says how it was written, not the stamp
 * alone: a change of the day of the test with the right leaves the operator
 * the office entered. Never unknown (`is not distinct from`), like the rest of
 * the rule. Undefined where the person may read them all.
 */
export function readableFormRecords(
  identity: Parameters<typeof isAllowed>[0] & { readonly userId: string },
): SQL | undefined {
  const parts = [
    ...(isAllowed(identity, 'job.read')
      ? []
      : [or(isNotNull(formRecords.installationId), isNotNull(formRecords.applianceId))]),
    ...(isAllowed(identity, 'customer.read')
      ? []
      : [
          or(
            not(namesTheCustomer()),
            and(
              formRecords.writtenWithoutCustomers,
              sql`${formRecords.updatedBy} is not distinct from ${identity.userId}`,
            ),
          ),
        ]),
  ]

  return parts.length === 0 ? undefined : and(...parts)
}

/**
 * What the narrowing above depends on, for the value a device compares
 * (`narrowed`), or nothing where the person may read every protocol. The
 * rights that are missing, and which protocols within what the device holds
 * (`within`, its part of the business) are kept from the person: whether a
 * protocol is kept depends on its values, so one that comes to name the
 * customer after a device took it, or one that names it no longer, changes
 * the value. The device then drops the protocols it holds and asks for them
 * again, and lets go of one it may no longer read instead of holding it as it
 * was. A change to a protocol kept already changes nothing: the device holds
 * none of them. Deleted ones stay among them: one kept and deleted between two
 * exchanges would otherwise change nothing, and the device would hold it as it
 * was.
 */
export async function formRecordsNarrowedBy(
  tx: TenantTransaction,
  identity: Parameters<typeof isAllowed>[0] & { readonly userId: string },
  within: SQL | undefined,
): Promise<string | null> {
  const readable = readableFormRecords(identity)

  if (readable === undefined) {
    return null
  }

  const [kept] = await tx
    .select({
      ids: sql<
        string | null
      >`md5(string_agg(${formRecords.id}::text, ',' order by ${formRecords.id}))`,
    })
    .from(formRecords)
    .where(within === undefined ? not(readable) : and(within, not(readable)))
  const rights = [
    isAllowed(identity, 'job.read') ? '' : 'no-jobs',
    isAllowed(identity, 'customer.read') ? '' : 'no-customers',
  ].filter((part) => part !== '')

  return `${rights.join(',')}:${kept?.ids ?? 'none'}`
}
