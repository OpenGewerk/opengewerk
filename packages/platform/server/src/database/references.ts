import { and, eq, getTableColumns, getTableName, isNull, type SQL } from 'drizzle-orm'
import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core'

import type { TenantTransaction } from './database.js'
import { isUuid } from './identifier.js'

/**
 * One field of a table that names a record of the same tenant: the field, and
 * the table the record is kept in.
 */
export interface Reference {
  readonly field: string
  readonly target: PgTable
  /** Whether the column may be empty. A record that must have a parent and names none has none. */
  readonly required: boolean
}

const known = new Map<PgTable, readonly Reference[]>()

/**
 * The references of a table, read off its foreign keys rather than listed
 * beside them.
 *
 * Only the keys that run over the tenant and one more column, onto tenant and
 * id of another table: exactly the ones that tie a record to a parent of its
 * own tenant. A list kept by hand would agree with the schema until the next
 * table, and forgetting it there would look exactly like a reference nobody
 * needed to check.
 *
 * A key of another shape falls outside on purpose: one that points at a
 * member by user and not by id, one that pairs two parents and carries no
 * tenant, one that names a file by its hash. Whoever builds such a key asks
 * the question that goes with it in a check of its own.
 */
export function referencesOf(table: PgTable): readonly Reference[] {
  const cached = known.get(table)

  if (cached) {
    return cached
  }

  const fields = new Map(
    Object.entries(getTableColumns(table) as Record<string, PgColumn>).map(([field, column]) => [
      column.name,
      field,
    ]),
  )
  const references: Reference[] = []

  for (const key of getTableConfig(table).foreignKeys) {
    const { columns, foreignColumns, foreignTable } = key.reference()
    const [tenant, pointer] = columns
    const [foreignTenant, foreignId] = foreignColumns
    const field = pointer ? fields.get(pointer.name) : undefined

    if (
      columns.length === 2 &&
      tenant?.name === 'tenant_id' &&
      foreignTenant?.name === 'tenant_id' &&
      foreignId?.name === 'id' &&
      pointer &&
      field !== undefined
    ) {
      references.push({ field, target: foreignTable, required: pointer.notNull })
    }
  }

  known.set(table, references)

  return references
}

/** A reference that names nothing this tenant may hang a record on. */
export interface MissingReference {
  readonly field: string
  /** The table it points into, by its name in the database. */
  readonly target: string
}

/**
 * What an application says about its own tables: the two lists the check
 * cannot read off a schema, and the words of the sentence it refuses with.
 */
export interface ReferenceWords {
  /**
   * The references that may name a record marked as deleted, per table and by
   * field. For a trace of what happened: it has to arrive even when the
   * record it is about was deleted before the next exchange. The key holds,
   * since a deleted row stays.
   */
  readonly mayNameDeleted?: Readonly<Record<string, readonly string[]>>
  /**
   * The references that may name a record out of the sight of whoever writes,
   * per table and by field, where a narrowing is asked at all (the sync): for
   * a trace of what happened on a device that held the record then, which has
   * to arrive though the record went out of its sight before the next
   * exchange, and for a record whose narrowing is one of room rather than of
   * a right.
   */
  readonly mayNameOutOfSight?: Readonly<Record<string, readonly string[]>>
  /**
   * The same, only in a record being made; a change never moves a record to
   * one out of sight. For a record that is made for one the device does not
   * hold.
   */
  readonly mayNameOutOfSightWhenMade?: Readonly<Record<string, readonly string[]>>
  /** What a record of each table is called in a sentence, with its article. */
  readonly called: Readonly<Record<string, string>>
  /** How the sentence names the tenant it did not find the record in. */
  readonly within: string
}

/** The check and its sentence, bound to the words of one application. */
export interface ReferenceChecks {
  /**
   * The first reference among these values that names no record of this
   * tenant, or null when every one of them does.
   *
   * Only the references the values set: a change that leaves a parent alone
   * is not held to a parent somebody else deleted in the meantime. An empty
   * one passes where the column may be empty. A new record that leaves out a
   * parent it must have is missing that parent, which in the sync is a
   * conflict about one operation and not a column refused for the whole
   * transmission.
   *
   * Asked under row level security, so a record of another tenant is not
   * there, which is the answer it deserves. A record marked as deleted is not
   * there either: the key would take it, the row exists, and the new record
   * would hang on something no list shows any more. Only a trace of what
   * happened may, in `mayNameDeleted`.
   *
   * Where the caller says what the person sees (`sees`, the narrowing of the
   * sync), a record out of their sight is not there either: a device could
   * otherwise hang a record on one it is not given, and learn from the answer
   * that it exists (GHSA-2g8f-93q4-fqj4). Only a trace may, in
   * `mayNameOutOfSight`.
   */
  missingReference(
    tx: TenantTransaction,
    table: PgTable,
    values: Readonly<Record<string, unknown>>,
    creating: boolean,
    /** What the person sees, or null where the caller asks rights instead (a route). */
    sees: ((entity: string, recordId: string) => SQL | undefined) | null,
  ): Promise<MissingReference | null>
  /** The sentence a route refuses a missing reference with. */
  missingReferenceText(missing: MissingReference): string
}

export function referenceChecks(words: ReferenceWords): ReferenceChecks {
  const mayNameDeleted = words.mayNameDeleted ?? {}
  const mayNameOutOfSight = words.mayNameOutOfSight ?? {}
  const mayNameOutOfSightWhenMade = words.mayNameOutOfSightWhenMade ?? {}

  return {
    async missingReference(tx, table, values, creating, sees) {
      const deletedToo = mayNameDeleted[getTableName(table)] ?? []
      const outOfSightToo = [
        ...(mayNameOutOfSight[getTableName(table)] ?? []),
        ...(creating ? (mayNameOutOfSightWhenMade[getTableName(table)] ?? []) : []),
      ]

      for (const { field, target, required } of referencesOf(table)) {
        const value = values[field]

        if (value === null || value === undefined) {
          if (creating && required) {
            return { field, target: getTableName(target) }
          }

          continue
        }

        const kept =
          isUuid(value) && sees !== null && !outOfSightToo.includes(field)
            ? sees(getTableName(target), value)
            : undefined

        if (
          !isUuid(value) ||
          !(await exists(tx, target, value, deletedToo.includes(field), kept))
        ) {
          return { field, target: getTableName(target) }
        }
      }

      return null
    },

    missingReferenceText(missing) {
      const record = words.called[missing.target] ?? 'Den Datensatz'

      return `${record} aus ${missing.field} gibt es ${words.within} nicht.`
    },
  }
}

async function exists(
  tx: TenantTransaction,
  target: PgTable,
  id: string,
  deletedToo: boolean,
  kept: SQL | undefined,
): Promise<boolean> {
  const columns = getTableColumns(target) as Record<string, PgColumn>
  const key = columns['id']
  const deletedAt = columns['deletedAt']

  if (!key) {
    throw new Error(`The table ${getTableName(target)} has no id to find a record by`)
  }

  const condition: SQL | undefined = and(
    eq(key, id),
    deletedAt && !deletedToo ? isNull(deletedAt) : undefined,
    kept,
  )
  const found = await tx.select({ id: key }).from(target).where(condition)

  return found.length > 0
}
