import { getAuthenticatorName } from '@better-auth/passkey'
import type { PasskeyEntry, TenantId } from '@opengewerk/platform-domain'
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm'

import type { Database, TenantTransaction } from '../database/database.js'
import { authPasskeys, authUsers, memberPasskeys, memberships } from '../schema.js'
import { endStretchesOfRevoked, revokeCredentials, theSession } from './credentials.js'
import { endOtherSessions } from './other-sessions.js'

/**
 * The passkeys of an account (#167, #248): the list under "Konto", renaming
 * and deleting one, and the record of each in the tenants the account
 * works in.
 *
 * Adding one is not here. That is better-auth's passkey plugin, behind the
 * confirmation in `reconfirmation.ts`; what happens around it is in
 * `authentication.ts`, which calls `recordAdded` below.
 */

/** A passkey as it is recorded, by its key on the instance and its name. */
interface Recorded {
  readonly id: string
  readonly name: string
}

/**
 * Every tenant the account works in, blocked or not. A passkey opens none
 * of the blocked ones, but it is the person's all the same, and a tenant
 * that blocked somebody may want to know what keys they hold.
 */
export async function tenantsOf(database: Database, userId: string): Promise<readonly TenantId[]> {
  return database.forInstance((tx) => tenantsIn(tx, userId), userId)
}

/**
 * The same inside a transaction that is outside any tenant. It has to be one
 * of the account itself: nobody else sees its memberships from there.
 */
export async function tenantsIn(
  tx: TenantTransaction,
  userId: string,
): Promise<readonly TenantId[]> {
  const rows = await tx
    .select({ tenantId: memberships.tenantId })
    .from(memberships)
    .where(eq(memberships.userId, userId))
    .orderBy(asc(memberships.createdAt))

  return rows.map((row) => row.tenantId as TenantId)
}

/**
 * Writes the new passkey into every tenant of the account, where the audit
 * trigger puts it in the log. One transaction per tenant, because each is
 * one: a failure in the third leaves the first two with a passkey that then
 * does not exist, which says too much rather than too little, and the caller
 * takes the passkey back (`authentication.ts`).
 *
 * One a tenant has on record already is only touched, which is no entry in
 * the log: `removePasskey` calls this before the passkey goes, and the pass
 * leaves a row alone that was touched a moment ago (`recordGonePasskeys`).
 */
export async function recordAdded(
  database: Database,
  userId: string,
  passkey: Recorded,
): Promise<void> {
  for (const tenantId of await tenantsOf(database, userId)) {
    await database.forTenant({ tenantId, userId, reason: 'passkey.add' }, (tx) =>
      tx
        .insert(memberPasskeys)
        .values({ tenantId, userId, passkeyId: passkey.id, name: passkey.name })
        .onConflictDoUpdate({
          target: [memberPasskeys.tenantId, memberPasskeys.passkeyId],
          set: { updatedAt: sql`now()` },
        }),
    )
  }
}

/**
 * Writes a change into every tenant, as an update of the row where there
 * is one and a new row where there is not: a tenant the person joined after
 * the passkey was added learns of it from here on.
 */
async function recordChange(
  database: Database,
  userId: string,
  passkey: Recorded,
  reason: string,
  removedAt: Date | null,
): Promise<void> {
  for (const tenantId of await tenantsOf(database, userId)) {
    await database.forTenant({ tenantId, userId, reason }, (tx) =>
      tx
        .insert(memberPasskeys)
        .values({ tenantId, userId, passkeyId: passkey.id, name: passkey.name, removedAt })
        .onConflictDoUpdate({
          target: [memberPasskeys.tenantId, memberPasskeys.passkeyId],
          set: {
            name: passkey.name,
            ...(removedAt === null ? {} : { removedAt }),
            updatedAt: sql`now()`,
          },
          // One marked in the meantime, by the same request sent twice, has
          // its entry in the log already.
          ...(removedAt === null ? {} : { setWhere: isNull(memberPasskeys.removedAt) }),
        }),
    )
  }
}

/** The passkeys of an account, the newest first, as "Konto" lists them. */
export async function passkeysOf(database: Database, userId: string): Promise<PasskeyEntry[]> {
  const rows = await database.forInstance(
    (tx) =>
      tx
        .select({
          id: authPasskeys.id,
          name: authPasskeys.name,
          createdAt: authPasskeys.createdAt,
          lastUsedAt: authPasskeys.lastUsedAt,
          aaguid: authPasskeys.aaguid,
        })
        .from(authPasskeys)
        .where(eq(authPasskeys.userId, userId))
        .orderBy(desc(authPasskeys.createdAt)),
    userId,
  )

  return rows.map((row) => ({
    id: row.id,
    // Every passkey added here has a name; one without would only come from
    // a table filled by hand, and it still needs a line in the list.
    name: row.name ?? 'Passkey',
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    provider: getAuthenticatorName(row.aaguid ?? undefined) ?? null,
  }))
}

/**
 * Renames one of the account's own passkeys. Null when there is none by that
 * key for this account, which is one answer for "not yours" and "not there".
 * Should the record in a tenant fail, the same request again brings every
 * tenant to the new name.
 */
export async function renamePasskey(
  database: Database,
  userId: string,
  passkeyId: string,
  name: string,
): Promise<Recorded | null> {
  const [renamed] = await database.forInstance(
    (tx) =>
      tx
        .update(authPasskeys)
        .set({ name })
        .where(and(eq(authPasskeys.id, passkeyId), eq(authPasskeys.userId, userId)))
        .returning({ id: authPasskeys.id }),
    userId,
  )

  if (!renamed) {
    return null
  }

  const passkey = { id: renamed.id, name }

  await recordChange(database, userId, passkey, 'passkey.rename', null)

  return passkey
}

/**
 * Marks a passkey removed in every tenant that has it on record and not as
 * removed yet, and says how many did. Only rows that are there: a tenant
 * that never learnt of the passkey does not learn of it by its removal.
 */
export async function recordWithdrawn(
  database: Database,
  userId: string,
  passkeyId: string,
): Promise<number> {
  let closed = 0

  for (const tenantId of await tenantsOf(database, userId)) {
    const rows = await database.forTenant({ tenantId, userId, reason: 'passkey.remove' }, (tx) =>
      tx
        .update(memberPasskeys)
        .set({ removedAt: sql`now()`, updatedAt: sql`now()` })
        .where(
          and(
            eq(memberPasskeys.tenantId, tenantId),
            eq(memberPasskeys.userId, userId),
            eq(memberPasskeys.passkeyId, passkeyId),
            isNull(memberPasskeys.removedAt),
          ),
        )
        .returning({ id: memberPasskeys.id }),
    )

    closed += rows.length
  }

  return closed
}

/**
 * Deletes one of the account's own passkeys, after which it signs nobody in.
 * The password is untouched: whoever deletes the last passkey signs in with
 * it as before (#248). Null as for renaming.
 *
 * First every tenant has the key on record, also one the person joined after
 * it was added; should that fail, nothing is deleted. Then the key goes, and
 * the tenants are told after it: it must stop working whatever happens next.
 * Should the record in a tenant then fail, the route answers with an error and
 * the same request again finishes it: the key is gone, but tenants still
 * holding it as present are closed, and only when there is nothing left to
 * close is the answer "not there". Without the same request the hourly pass
 * closes them, which only finds what a tenant has on record
 * (`recordGonePasskeys`).
 *
 * Not one transaction through every tenant, as the reset of the second factor
 * is: each would keep its log locked while the next one is waited for, and
 * this is a thing anybody does for themself, on any day.
 *
 * Every other session of the account ends with the key, in the same
 * transaction: one of them may have been opened with it, and nothing on a
 * session says which key that was (`endOtherSessions`). Ended after it, a
 * failure in between would leave them, and the same request again finds no
 * key and, in an account no tenant has on record, nothing to finish
 * (opengewerk#1377). The session that deletes it stays.
 */
export async function removePasskey(
  database: Database,
  userId: string,
  passkeyId: string,
  sessionId: string,
): Promise<{ readonly id: string } | null> {
  const [present] = await database.forInstance(
    (tx) =>
      tx
        .select({ id: authPasskeys.id, name: authPasskeys.name })
        .from(authPasskeys)
        .where(and(eq(authPasskeys.id, passkeyId), eq(authPasskeys.userId, userId))),
    userId,
  )

  if (present) {
    await recordAdded(database, userId, { id: present.id, name: present.name ?? 'Passkey' })
  }

  const removed = await database.forInstance(async (tx) => {
    // The account before what belongs to it, as a reset of the second factor
    // and the removal of an account take them.
    await tx
      .select({ id: authUsers.id })
      .from(authUsers)
      .where(eq(authUsers.id, userId))
      .for('no key update')

    const [passkey] = await tx
      .delete(authPasskeys)
      .where(and(eq(authPasskeys.id, passkeyId), eq(authPasskeys.userId, userId)))
      .returning({ id: authPasskeys.id, name: authPasskeys.name })

    return passkey
      ? { ...passkey, revoked: await revokeCredentials(tx, userId, theSession(sessionId)) }
      : null
  }, userId)

  if (removed) {
    await endStretchesOfRevoked(database, userId, removed.revoked, 'passkey.remove')
    await recordChange(
      database,
      userId,
      { id: removed.id, name: removed.name ?? 'Passkey' },
      'passkey.remove',
      new Date(),
    )

    return { id: removed.id }
  }

  if ((await recordWithdrawn(database, userId, passkeyId)) === 0) {
    return null
  }

  // The same request again, after it failed. One that broke off before the
  // sessions went with the key may have left them.
  await endOtherSessions(database, userId, sessionId, 'passkey.remove')

  return { id: passkeyId }
}

/** Notes that a passkey has just signed somebody in, for the list. */
export async function markUsed(database: Database, credentialId: string): Promise<void> {
  await database.forInstance((tx) =>
    tx
      .update(authPasskeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(authPasskeys.credentialID, credentialId)),
  )
}
