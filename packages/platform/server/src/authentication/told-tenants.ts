import { randomUUID } from 'node:crypto'

import type { Id, TenantId } from '@opengewerk/platform-domain'
import { and, asc, eq, lte, sql } from 'drizzle-orm'

import type { Database, TenantTransaction } from '../database/database.js'
import { memberships, passwordResets, secondFactorChanges } from '../schema.js'
import { eachInTurn } from './each-in-turn.js'
import { leaveNote, notesOf, takeNoteAway } from './notes.js'
import { waitedInVain } from './wait-at-most.js'

/**
 * Changes of an account every tenant it works in has in its log: a new
 * password that did not come with the old one, and the app set up. The log of a
 * tenant may be busy for minutes, and nobody waits that long for their answer
 * (opengewerk#1424). So that the tenants are to be told is noted with the
 * change, and the hourly pass tells those the request did not reach.
 */
export type ToldChange = 'password-reset' | 'second-factor-app'

/** A change the tenants are still to be told of: whose, when, and under which note. */
export interface NotedChange {
  readonly key: string
  readonly change: ToldChange
  readonly userId: string
  readonly at: Date
}

interface Row {
  readonly id: string
  readonly tenantId: TenantId
  readonly userId: string
  readonly at: Date
}

/**
 * How each stands in a tenant: under which reason, and its row. One that is
 * there already is left alone, the request and the pass may both be at it.
 */
const records: Readonly<
  Record<
    ToldChange,
    { readonly reason: string; readonly write: (tx: TenantTransaction, row: Row) => unknown }
  >
> = {
  'password-reset': {
    reason: 'password.reset',
    write: (tx, { id, tenantId, userId, at }) =>
      tx
        .insert(passwordResets)
        .values({ id: id as Id<'password-reset'>, tenantId, userId, resetAt: at })
        .onConflictDoNothing({ target: passwordResets.id }),
  },
  'second-factor-app': {
    reason: 'second-factor.app',
    write: (tx, { id, tenantId, userId, at }) =>
      tx
        .insert(secondFactorChanges)
        .values({ id: id as Id<'second-factor-change'>, tenantId, userId, changedAt: at })
        .onConflictDoNothing({ target: secondFactorChanges.id }),
  },
}

const changes = Object.keys(records) as ToldChange[]

/** Notes a change of an account, in the transaction that makes it where there is one of ours. */
export async function noteChange(
  tx: TenantTransaction,
  change: ToldChange,
  userId: string,
  at: Date,
): Promise<NotedChange> {
  const key = `${change}:${randomUUID()}`

  // The value is what `notedChanges` finds those of an account by, word for
  // word: with another field in it, it would pass over the ones left before.
  await leaveNote(tx, { key, value: { userId }, at })

  return { key, change, userId, at }
}

/** The changes of one kind whose tenants are still to be told, of one account where it is named. */
export async function notedChanges(
  database: Database,
  change: ToldChange,
  userId?: string,
): Promise<readonly NotedChange[]> {
  const notes = await notesOf<{ readonly userId: string }>(
    database,
    `${change}:`,
    userId === undefined ? undefined : { userId },
  )

  return notes.map(({ key, value, at }) => ({ key, change, userId: value.userId, at }))
}

/**
 * The key of the row a note makes in a tenant, the same each time: a pass that
 * failed in one tenant comes back to all of them. The random key of the note
 * and the one of the tenant laid over each other: another note gives another
 * row, and so does another tenant.
 */
function rowOf({ key, change }: NotedChange, tenantId: TenantId): string {
  const bits = (id: string) => BigInt(`0x${id.replaceAll('-', '')}`)
  const hex = (bits(key.slice(change.length + 1)) ^ bits(tenantId)).toString(16).padStart(32, '0')

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-')
}

/**
 * Writes a change into every tenant the account worked in at the time, blocked
 * or not, as the account and with the time of the change: one transaction per
 * tenant, as for a passkey. The time went through a `Date`, which cuts it to
 * the millisecond, so the start of the work is cut as well. One that fails does
 * not keep the others from it, and the note stays until all of them have it.
 * One in `busy` is not asked again, as for the stretches of work
 * (`closings.ts`).
 */
async function tell(
  database: Database,
  noted: NotedChange,
  busy = new Map<TenantId, unknown>(),
): Promise<void> {
  const { key, change, userId, at } = noted
  const { reason, write } = records[change]
  const tenants = await database.forInstance(
    (tx) =>
      tx
        .select({ tenantId: memberships.tenantId })
        .from(memberships)
        .where(
          and(
            eq(memberships.userId, userId),
            lte(sql`date_trunc('milliseconds', ${memberships.createdAt})`, at.toISOString()),
          ),
        )
        .orderBy(asc(memberships.createdAt)),
    userId,
  )

  await eachInTurn(
    tenants.map(({ tenantId }) => async () => {
      if (busy.has(tenantId)) {
        throw busy.get(tenantId)
      }

      try {
        await database.forTenant({ tenantId, userId, reason }, async (tx) => {
          await write(tx, { id: rowOf(noted, tenantId), tenantId, userId, at })
        })
      } catch (error) {
        if (waitedInVain(error)) {
          busy.set(tenantId, error)
        }

        throw error
      }
    }),
  )
  await takeNoteAway(database, key)
}

/**
 * Tells the tenants as far as that works now. The change is through either way,
 * and nobody is told otherwise because of a log that cannot be written: the
 * note stays, and the hourly pass tells the rest.
 */
export async function tellNoted(database: Database, noted: NotedChange | null): Promise<void> {
  if (noted === null) {
    return
  }

  await tell(database, noted).catch((error: unknown) => {
    console.error(
      'Eine Änderung an einem Konto ließ sich nicht in jedes Änderungsprotokoll eintragen; ' +
        'der nächste Lauf über die Sitzungen holt es nach.',
      error,
    )
  })
}

/** Tells the tenants of every change they do not know of yet, for the hourly pass. */
export async function finishTelling(database: Database): Promise<void> {
  const busy = new Map<TenantId, unknown>()

  await eachInTurn(
    changes.map((change) => async () => {
      await eachInTurn(
        (await notedChanges(database, change)).map((noted) => () => tell(database, noted, busy)),
      )
    }),
  )
}
