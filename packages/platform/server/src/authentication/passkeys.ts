import { getAuthenticatorName } from '@better-auth/passkey'
import type { PasskeyEntry, TenantId } from '@opengewerk/platform-domain'
import { and, asc, desc, eq, isNull, like, sql } from 'drizzle-orm'

import type { Database, TenantTransaction } from '../database/database.js'
import {
  authPasskeys,
  authUsers,
  authVerifications,
  memberPasskeys,
  memberships,
} from '../schema.js'
import { endStretchesOfRevoked, revokeCredentials, theSession } from './credentials.js'
import { eachInTurn } from './each-in-turn.js'
import { endOtherSessions, endSessionsFromBefore } from './other-sessions.js'
import { waitAtMost } from './wait-at-most.js'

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
        .onConflictDoNothing({ target: [memberPasskeys.tenantId, memberPasskeys.passkeyId] }),
    )
  }
}

/**
 * Writes a change into every tenant, as an update of the row where there
 * is one and a new row where there is not: a tenant the person joined after
 * the passkey was added learns of it from here on. One that fails does not keep
 * the others from learning of it.
 */
async function recordChange(
  database: Database,
  userId: string,
  tenants: readonly TenantId[],
  passkey: Recorded,
  reason: string,
  removedAt: Date | null,
): Promise<void> {
  await eachInTurn(
    tenants.map(
      (tenantId) => () =>
        database.forTenant({ tenantId, userId, reason }, (tx) =>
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
              // One marked in the meantime, by the hourly pass or the same request
              // sent twice, has its entry in the log already.
              ...(removedAt === null ? {} : { setWhere: isNull(memberPasskeys.removedAt) }),
            }),
        ),
    ),
  )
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

  await recordChange(
    database,
    userId,
    await tenantsOf(database, userId),
    passkey,
    'passkey.rename',
    null,
  )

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

const removalNotes = 'passkey-removed:'

/**
 * The key of the note that a passkey is gone and its tenants are still to be
 * told (opengewerk#1377). It lies with what else waits on the instance, is
 * written in the transaction that deletes the passkey and goes once every
 * tenant has it in its log.
 */
export function removalNote(passkeyId: string): string {
  return `${removalNotes}${passkeyId}`
}

/**
 * What the note says: whose passkey it was, which is who deleted it, its name,
 * and the tenants the account worked in when it went. One it joins before all
 * of them are told never had anything to do with the passkey.
 */
interface Removal {
  readonly userId: string
  readonly name: string
  readonly tenants: readonly TenantId[]
}

/** Tells every tenant of a passkey its person deleted, and takes the note away after. */
async function tellOfRemoval(
  database: Database,
  passkeyId: string,
  { userId, name, tenants }: Removal,
  removedAt: Date,
): Promise<void> {
  await recordChange(
    database,
    userId,
    tenants,
    { id: passkeyId, name },
    'passkey.remove',
    removedAt,
  )
  await database.forInstance(
    (tx) => tx.delete(authVerifications).where(eq(authVerifications.id, removalNote(passkeyId))),
    userId,
  )
}

/**
 * Tells them as far as that works now. The passkey is gone either way, and
 * whoever deleted it is not told otherwise because of a log that is busy: the
 * note stays, and the hourly pass tells the rest.
 */
async function tellWhereItWorks(...what: Parameters<typeof tellOfRemoval>): Promise<void> {
  await tellOfRemoval(...what).catch((error: unknown) => {
    console.error(
      'Ein gelöschter Passkey steht noch nicht in jedem Änderungsprotokoll, der stündliche Lauf trägt ihn nach.',
      error,
    )
  })
}

/**
 * Tells the tenants of the passkeys whose removal broke off after the key was
 * gone, in the name of whoever deleted it, for the hourly pass. Also a tenant
 * that did not have the passkey on record, which nothing else would find.
 */
export async function finishRemovals(database: Database): Promise<void> {
  const notes = await database.forInstance((tx) =>
    tx
      .select({
        id: authVerifications.id,
        value: authVerifications.value,
        createdAt: authVerifications.createdAt,
      })
      .from(authVerifications)
      .where(like(authVerifications.id, `${removalNotes}%`)),
  )

  await eachInTurn(
    notes.map(
      (note) => () =>
        tellOfRemoval(
          database,
          note.id.slice(removalNotes.length),
          JSON.parse(note.value) as Removal,
          note.createdAt,
        ),
    ),
  )
}

/**
 * Deletes one of the account's own passkeys, after which it signs nobody in.
 * The password is untouched: whoever deletes the last passkey signs in with
 * it as before (#248). Null as for renaming.
 *
 * The key goes first, because a key that is meant to be gone must stop
 * working whatever happens next: a tenant whose log cannot be written right
 * now does not keep a lost one alive. A session of the account that is choosing
 * a tenant at this moment holds it up for as long as that may wait for a log,
 * which is seconds (`chooseTenant`), and so does a reset of the second factor,
 * which takes the same key away itself. With it, in the same transaction, comes
 * a note that the tenants are still to be told. A record in a tenant that then
 * fails is made up for by that note, by the same request again or the hourly
 * pass (`finishRemovals`). A removal that broke off in a version before left
 * none: the same request again closes the tenants still holding the passkey as
 * present and ends the other sessions. Where the pass closed the tenants first,
 * it ends those from before that pass: when the key itself went nobody knows any
 * more, and a session from in between may be from before it. Once there is
 * nothing left of either, the answer is "not there".
 *
 * Every other session of the account ends with the key, in the same
 * transaction: one of them may have been opened with it, and nothing on a
 * session says which key that was (`endOtherSessions`). Ended after it, a
 * failure in between would leave them (opengewerk#1377). The session that
 * deletes it stays.
 */
export async function removePasskey(
  database: Database,
  userId: string,
  passkeyId: string,
  sessionId: string,
): Promise<{ readonly id: string } | null> {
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
      .returning({ name: authPasskeys.name })

    if (!passkey) {
      return null
    }

    const removal: Removal = {
      userId,
      name: passkey.name ?? 'Passkey',
      tenants: await tenantsIn(tx, userId),
    }

    const revoked = await revokeCredentials(tx, userId, theSession(sessionId))

    await tx.insert(authVerifications).values({
      id: removalNote(passkeyId),
      identifier: removalNote(passkeyId),
      value: JSON.stringify(removal),
      // Nothing it waits for has an end, and the library clears away what ran out.
      expiresAt: sql`now() + interval '10 years'`,
      // The one moment every tenant has on record, whoever comes to tell it, and
      // by the clock that says when the passkey was added.
      createdAt: revoked.at,
    })

    return {
      removal,
      revoked,
    }
  }, userId)

  if (removed) {
    // Gone from here on: what is left is for the logs, which may be busy.
    await waitAtMost(
      endStretchesOfRevoked(database, userId, removed.revoked, 'passkey.remove').then(() =>
        tellWhereItWorks(database, passkeyId, removed.removal, removed.revoked.at),
      ),
    )

    return { id: passkeyId }
  }

  // The same request again, after it failed or while the first one runs.
  const [note] = await database.forInstance(
    (tx) =>
      tx
        .select({ value: authVerifications.value, createdAt: authVerifications.createdAt })
        .from(authVerifications)
        .where(eq(authVerifications.id, removalNote(passkeyId))),
    userId,
  )
  const removal = note && (JSON.parse(note.value) as Removal)

  if (note && removal?.userId === userId) {
    await waitAtMost(tellWhereItWorks(database, passkeyId, removal, note.createdAt))

    return { id: passkeyId }
  }

  // One that broke off before the sessions went with the key may have left them.
  if ((await recordWithdrawn(database, userId, passkeyId)) > 0) {
    await endOtherSessions(database, userId, sessionId, 'passkey.remove')

    return { id: passkeyId }
  }

  const gone = await goneSince(database, userId, passkeyId)
  const left =
    gone !== null &&
    (await endSessionsFromBefore(database, userId, gone, sessionId, 'passkey.remove'))

  return left ? { id: passkeyId } : null
}

/**
 * Since when the tenants have a passkey of the account as removed, or null for
 * none that does. For one the pass found, that is when it came by.
 */
async function goneSince(
  database: Database,
  userId: string,
  passkeyId: string,
): Promise<Date | null> {
  let since: Date | null = null

  for (const tenantId of await tenantsOf(database, userId)) {
    const [row] = await database.forTenant({ tenantId, userId }, (tx) =>
      tx
        .select({ removedAt: memberPasskeys.removedAt })
        .from(memberPasskeys)
        .where(
          and(
            eq(memberPasskeys.tenantId, tenantId),
            eq(memberPasskeys.userId, userId),
            eq(memberPasskeys.passkeyId, passkeyId),
          ),
        ),
    )

    if (row?.removedAt && (since === null || row.removedAt > since)) {
      since = row.removedAt
    }
  }

  return since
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
