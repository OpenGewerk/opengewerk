import type { ConflictReason, TenantId } from '@opengewerk/platform-domain'
import { and, eq, getTableColumns, inArray } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'

import type { TenantTransaction } from '../database/database.js'
import { isUuid } from '../database/identifier.js'
import type { SecretKey } from '../secrets/key.js'
import type { SecretStore, StoredSecret } from '../secrets/store.js'
import type { ChangedRows } from '../sync/apply.js'

/**
 * The ways into a place as a building block (opengewerk#286): the sealed
 * value of each access, the value a pull hands to a device, and the check of
 * a showing a device wrote. The tables stay with the application, which hangs
 * its accesses on its own places and says who sees and sets a value; what
 * happens to a value is the same for each.
 */

/** The value of the accesses of one purpose, one sealed secret per access, bound to its id. */
export interface AccessValues {
  /** Seals a value and keeps it, in place of the one the access had. */
  keep(
    tx: TenantTransaction,
    key: SecretKey,
    tenantId: TenantId,
    accessId: string,
    value: string,
  ): Promise<void>
  /** Reads and opens the value of one access. */
  read(
    tx: TenantTransaction,
    key: SecretKey,
    tenantId: TenantId,
    accessId: string,
  ): Promise<StoredSecret>
  /** Reads and opens the values of several accesses at once, for the pull. */
  readOf(
    tx: TenantTransaction,
    key: SecretKey,
    tenantId: TenantId,
    accessIds: readonly string[],
  ): Promise<ReadonlyMap<string, StoredSecret>>
  /** Forgets the value of an access that is deleted. */
  forget(tx: TenantTransaction, tenantId: TenantId, accessId: string): Promise<void>
}

/**
 * The values of accesses in the store of an application, under one purpose
 * and the id of each access. The id goes into the seal as well: a value
 * copied to another access, tenant or purpose does not open.
 */
export function accessValues<const Purpose extends string>(
  store: SecretStore<Purpose>,
  purpose: Purpose,
): AccessValues {
  return {
    keep: (tx, key, tenantId, accessId, value) =>
      store.keep(tx, key, { tenantId, purpose, recordId: accessId }, value),
    read: (tx, key, tenantId, accessId) =>
      store.read(tx, key, { tenantId, purpose, recordId: accessId }),
    readOf: (tx, key, tenantId, accessIds) =>
      store.readOf(tx, key, { tenantId, purpose }, accessIds),
    forget: (tx, tenantId, accessId) => store.forget(tx, { tenantId, purpose, recordId: accessId }),
  }
}

/** The table an application keeps its accesses in, as the delivery reads it. */
export interface AccessTable {
  readonly table: PgTable
  readonly id: PgColumn
  /**
   * When the value was last set, as a column that reads as a `Date`: the
   * delivery compares the moment of the row with the one it reads again, and a
   * column in the mode `string` would never match and hand out no value.
   * Every new value has to move it by at least a millisecond, the precision
   * of a `Date`, or a row of the value before would be taken for the new one.
   */
  readonly valueSetAt: PgColumn & { readonly _: { readonly dataType: 'date' } }
}

/**
 * Which device got which value of which access, for which person: a row the
 * first time a pull hands that value to that device, never changed after. The
 * value is named by when it was set, the device by the session of the pull.
 */
export interface AccessDeliveryTable {
  readonly table: PgTable
  readonly tenantId: PgColumn
  readonly accessId: PgColumn
  readonly userId: PgColumn
  readonly deviceId: PgColumn
  readonly valueSetAt: PgColumn
}

/** Why a showing from a device may not land, in the shape of a conflict of the sync. */
export interface RevealRefusal {
  readonly reason: ConflictReason
  readonly fields: readonly string[]
}

/** The person and the device a pull answers. */
export interface AccessRecipient {
  readonly userId: string
  readonly deviceId: string
}

/** The accesses of an application, as the pull and the sync deal with their values. */
export interface AccessDelivery {
  /**
   * The rows of the accesses with what the device may know of their value:
   * whether there is one and whether it opens, `valueState`, and the value
   * itself for the places in `valued`, which the application decides. Every
   * value handed out is recorded the first time it reaches that device.
   */
  answer(
    tx: TenantTransaction,
    key: SecretKey,
    tenantId: TenantId,
    changes: readonly ChangedRows[],
    valued: ReadonlySet<string> | null,
    recipient: AccessRecipient | null,
  ): Promise<readonly ChangedRows[]>
  /**
   * Whether a device can have shown the value its showing names. Whoever
   * may see every value at the route (`seesEvery`) always could; anybody
   * else held a value only if a pull handed it to that very device, which
   * left a delivery with the person, the device and when the value was set.
   */
  refusal(
    tx: TenantTransaction,
    sender: { readonly userId: string; readonly deviceId?: string | undefined },
    values: Readonly<Record<string, unknown>>,
    seesEvery: boolean,
  ): Promise<RevealRefusal | null>
}

/** The property name drizzle gives a column of a table, for a row to insert. */
function fieldOf(table: PgTable, column: PgColumn): string {
  const found = Object.entries(getTableColumns(table)).find(([, each]) => each === column)

  if (found === undefined) {
    throw new Error(`The column ${column.name} is not one of the table`)
  }

  return found[0]
}

/**
 * The delivery of the values of one kind of access: `entity` is its name in
 * the sync, `placeField` the field of a row that names the place a value is
 * handed out for, `accessField` the field of a showing that names its access.
 */
export function accessDelivery(config: {
  readonly entity: string
  readonly placeField: string
  readonly accessField: string
  readonly accesses: AccessTable
  readonly deliveries: AccessDeliveryTable
  readonly values: AccessValues
}): AccessDelivery {
  const { entity, placeField, accessField, accesses, deliveries, values } = config
  const field = {
    tenantId: fieldOf(deliveries.table, deliveries.tenantId),
    accessId: fieldOf(deliveries.table, deliveries.accessId),
    userId: fieldOf(deliveries.table, deliveries.userId),
    deviceId: fieldOf(deliveries.table, deliveries.deviceId),
    valueSetAt: fieldOf(deliveries.table, deliveries.valueSetAt),
  }

  return {
    async answer(tx, key, tenantId, changes, valued, recipient) {
      const rows = changes.find((change) => change.entity === entity)?.rows ?? []
      const live = rows.filter((row) => row['deletedAt'] === null)

      if (live.length === 0) {
        return changes
      }

      const ids = live.map((row) => String(row['id']))
      const stored = await values.readOf(tx, key, tenantId, ids)
      // When each value was set, read again after the values. The row and the
      // sealed value are two statements: a value set between them came out
      // with the moment of the one before, on the device and in the record of
      // who got which value. Every new value moves the moment, so a moment
      // that is still the one of the row says the value read is the one of
      // the row. Where it moved, the value waits for the next pull.
      const setNow = new Map(
        (
          await tx
            .select({ id: accesses.id, valueSetAt: accesses.valueSetAt })
            .from(accesses.table)
            .where(inArray(accesses.id, ids))
        ).map((row) => [
          String(row.id),
          row.valueSetAt instanceof Date ? row.valueSetAt.getTime() : null,
        ]),
      )
      const delivered: { readonly accessId: string; readonly valueSetAt: Date }[] = []
      const answered = changes.map((change) =>
        change.entity !== entity
          ? change
          : {
              entity: change.entity,
              rows: change.rows.map((row) => {
                if (row['deletedAt'] !== null) {
                  return row
                }

                const secret = stored.get(String(row['id'])) ?? { state: 'none' as const }
                const setAt =
                  row['valueSetAt'] === null || row['valueSetAt'] === undefined
                    ? null
                    : new Date(row['valueSetAt'] as string | Date)

                if (
                  recipient &&
                  valued?.has(String(row[placeField])) &&
                  secret.state === 'readable' &&
                  setAt !== null &&
                  setNow.get(String(row['id'])) === setAt.getTime()
                ) {
                  delivered.push({ accessId: String(row['id']), valueSetAt: setAt })

                  return { ...row, valueState: secret.state, value: secret.value }
                }

                return { ...row, valueState: secret.state }
              }),
            },
      )

      if (recipient && delivered.length > 0) {
        await tx
          .insert(deliveries.table)
          .values(
            delivered.map((each) => ({
              [field.tenantId]: tenantId,
              [field.accessId]: each.accessId,
              [field.userId]: recipient.userId,
              [field.deviceId]: recipient.deviceId,
              [field.valueSetAt]: each.valueSetAt,
            })) as never,
          )
          // Only the row of this value for this device and person: the
          // unique index over these five columns is what the table promises.
          .onConflictDoNothing({
            target: [
              deliveries.tenantId,
              deliveries.accessId,
              deliveries.userId,
              deliveries.deviceId,
              deliveries.valueSetAt,
            ],
          })
      }

      return answered
    },

    async refusal(tx, sender, given, seesEvery) {
      const accessId = given[accessField]

      if (!isUuid(accessId)) {
        return { reason: 'record_missing', fields: [accessField] }
      }

      if (seesEvery) {
        return null
      }

      // As the sync hands it over for a timestamp column: a date, or the text
      // a caller outside the sync may pass.
      const shown = given['valueSetAt']
      const at = shown instanceof Date ? shown : typeof shown === 'string' ? new Date(shown) : null

      if (sender.deviceId === undefined || at === null || Number.isNaN(at.getTime())) {
        return { reason: 'record_missing', fields: [accessField, 'valueSetAt'] }
      }

      const [found] = await tx
        .select({ accessId: deliveries.accessId })
        .from(deliveries.table)
        .where(
          and(
            eq(deliveries.accessId, accessId),
            eq(deliveries.userId, sender.userId),
            eq(deliveries.deviceId, sender.deviceId),
            eq(deliveries.valueSetAt, at),
          ),
        )
        .limit(1)

      return found ? null : { reason: 'record_missing', fields: [accessField, 'valueSetAt'] }
    },
  }
}
