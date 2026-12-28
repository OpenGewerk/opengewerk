import { getAuthenticatorName } from '@better-auth/passkey'
import type { PasskeyEntry, TenantId } from '@opengewerk/platform-domain'
import { and, asc, desc, eq, gt, isNull, or, type SQL, sql } from 'drizzle-orm'

import type { Database, TenantTransaction } from '../database/database.js'
import {
  auditEntries,
  authPasskeys,
  authSessions,
  authUsers,
  memberPasskeys,
  memberships,
} from '../schema.js'
import { closeNoted, noteClosingOfRevoked } from './closings.js'
import { revokeCredentials, theSession } from './credentials.js'
import { eachInTurn } from './each-in-turn.js'
import { holdAccount } from './hold-account.js'
import { leaveNote, noteUnder, notesOf, takeNoteAway } from './notes.js'
import { endSessionsFromBefore } from './other-sessions.js'
import { longEnough, waitAtMost } from './wait-at-most.js'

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
            .values({
              tenantId,
              userId,
              passkeyId: passkey.id,
              name: passkey.name,
              removedAt,
              // One the tenant only hears of by its end did not come to it after
              // that (opengewerk#1403).
              ...(removedAt === null ? {} : { createdAt: removedAt }),
            })
            .onConflictDoUpdate({
              target: [memberPasskeys.tenantId, memberPasskeys.passkeyId],
              set: {
                name: passkey.name,
                ...(removedAt === null ? {} : { removedAt }),
                updatedAt: sql`now()`,
              },
              // One marked in the meantime, by the hourly pass or the same request
              // sent twice, has its entry in the log already, and a new name that
              // comes after it is of no passkey any more.
              setWhere: isNull(memberPasskeys.removedAt),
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
  await takeNoteAway(database, removalNote(passkeyId), userId)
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
  const notes = await notesOf<Removal>(database, removalNotes)

  await eachInTurn(
    notes.map(
      ({ key, value, at }) =>
        () =>
          tellOfRemoval(database, key.slice(removalNotes.length), value, at),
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
 * none: the same request again leaves it, for the tenants still holding the
 * passkey as present, and ends the other sessions. Where the pass closed the
 * tenants first, it ends those from before that pass: when the key itself went
 * nobody knows any more, and a session from in between may be from before it.
 * Once there is nothing left of either, and for a removal that is through, the
 * answer is "not there", and no session ends.
 *
 * Every other session of the account ends with the key, in the same
 * transaction: one of them may have been opened with it, and nothing on a
 * session says which key that was (`endOtherSessions`). Ended after it, a
 * failure in between would leave them (opengewerk#1377). The session that
 * deletes it stays.
 *
 * The person waits until `until`, also where it has to look a second time.
 */
export async function removePasskey(
  database: Database,
  userId: string,
  passkeyId: string,
  sessionId: string,
  until = longEnough(),
): Promise<{ readonly id: string } | null> {
  const removed = await database.forInstance(async (tx) => {
    // The account before what belongs to it, as a reset of the second factor
    // and the removal of an account take them.
    await holdAccount(tx, userId)

    const [passkey] = await tx
      .delete(authPasskeys)
      .where(and(eq(authPasskeys.id, passkeyId), eq(authPasskeys.userId, userId)))
      .returning({ name: authPasskeys.name })

    if (!passkey) {
      return null
    }

    return leaveRemoval(tx, passkeyId, theSession(sessionId), {
      userId,
      name: passkey.name ?? 'Passkey',
      tenants: await tenantsIn(tx, userId),
    })
  }, userId)

  if (removed) {
    await closeAndTell(database, passkeyId, removed, until)

    return { id: passkeyId }
  }

  // The same request again, after it failed or while the first one runs.
  const asked = await countedAt(database, userId)
  const note = await noteUnder<Removal>(database, removalNote(passkeyId), userId)

  if (note?.value.userId === userId) {
    await waitAtMost(tellWhereItWorks(database, passkeyId, note.value, note.at), until)

    return { id: passkeyId }
  }

  // One that broke off before there were notes, and may have left the sessions.
  const present = await stillPresent(database, userId, passkeyId)
  const found = await foundGoneAt(database, userId, passkeyId)
  // Gone by the time this asked in any case, and by the time the pass told a
  // tenant where that came first. Who signed in since did so without it, also
  // where another tenant refused the pass and still has it (the review).
  const gone = found !== null && found < asked.at ? found : asked.at

  if (present) {
    const left = await database.forInstance(async (tx) => {
      await holdAccount(tx, userId)

      const [account] = await tx
        .select({ generation: authUsers.credentialGeneration })
        .from(authUsers)
        .where(eq(authUsers.id, userId))

      if (account?.generation !== asked.generation) {
        return null
      }

      // Both to the millisecond: one from within the same goes, since it may
      // have begun before (CodeRabbit on #1396).
      const staying = or(theSession(sessionId), gt(authSessions.createdAt, gone))

      return leaveRemoval(tx, passkeyId, staying, { userId, ...present })
    }, userId)

    if (left) {
      await closeAndTell(database, passkeyId, left, until)

      return { id: passkeyId }
    }

    // Counted up since this asked, so sessions ended meanwhile, perhaps by the
    // same request sent twice. What that one left is looked at anew: a session
    // that signed in after it is not ended with those from before. The passkey
    // was there when this was asked, so it is confirmed as gone either way.
    return (await removePasskey(database, userId, passkeyId, sessionId, until)) ?? { id: passkeyId }
  }

  const left =
    found !== null &&
    (await endSessionsFromBefore(database, userId, gone, sessionId, 'passkey.remove', until))

  return left ? { id: passkeyId } : null
}

/** The count of the credentials of an account, and when that was, by the clock sessions begin by. */
async function countedAt(
  database: Database,
  userId: string,
): Promise<{ readonly generation: number | null; readonly at: Date }> {
  const [account] = await database.forInstance(
    (tx) =>
      tx
        .select({
          generation: authUsers.credentialGeneration,
          at: sql<Date | string>`clock_timestamp()`,
        })
        .from(authUsers)
        .where(eq(authUsers.id, userId)),
    userId,
  )

  return { generation: account?.generation ?? null, at: new Date(account?.at ?? Date.now()) }
}

/** What is left to do once a passkey is gone, as its transaction noted it. */
interface LeftOfRemoval {
  readonly removal: Removal
  readonly at: Date
  readonly closing: Awaited<ReturnType<typeof noteClosingOfRevoked>>
}

/**
 * Takes a passkey back that was stored a moment ago and may not stay
 * (opengewerk#1399). Whoever holds it may have signed in with it already, so
 * the sessions of the account go as they do when one is removed
 * (`removePasskey`), all but the one that asked for it, and that one only
 * while its own credentials stand.
 *
 * All of them, and also where the passkey is gone by now: which passkey a
 * session goes back to is not on record. One that began with this one may have
 * been replaced since, by confirming an app for instance, or have removed the
 * passkey itself, which keeps the session that does so.
 *
 * The passkey goes first and by itself: that waits for nobody who holds the
 * account, and what kept the registration from going on may be just that. A
 * sign in that read the passkey before is refused by the count that follows.
 * Each step is tried once more where it fails: nobody else would take it.
 */
export async function takeBackPasskey(
  database: Database,
  userId: string,
  passkeyId: string,
  sessionId: string | null,
): Promise<void> {
  const until = longEnough()
  const remove = () =>
    database.forInstance((tx) => tx.delete(authPasskeys).where(eq(authPasskeys.id, passkeyId)))
  // The account is counted up by the time this is asked.
  const staying =
    sessionId === null
      ? null
      : (and(
          theSession(sessionId),
          sql`${authSessions.credentialGeneration} = (select ${authUsers.credentialGeneration} - 1 from ${authUsers} where ${authUsers.id} = ${userId})`,
        ) ?? null)
  const endSessions = () =>
    database.forInstance(
      async (tx) =>
        noteClosingOfRevoked(
          tx,
          userId,
          await revokeCredentials(tx, userId, staying),
          'passkey.remove',
        ),
      userId,
    )

  await remove().catch(remove)

  try {
    await waitAtMost(closeNoted(database, await endSessions().catch(endSessions)), until)
  } catch (error) {
    console.error(
      'Die Anmeldungen neben einem zurückgenommenen Passkey ließen sich nicht beenden.',
      error,
    )
  }
}

/**
 * What goes with a passkey, in the transaction it goes in: every session of the
 * account that does not stay, and the notes of what is left to be told and
 * closed.
 */
async function leaveRemoval(
  tx: TenantTransaction,
  passkeyId: string,
  staying: SQL | undefined,
  removal: Removal,
): Promise<LeftOfRemoval> {
  const revoked = await revokeCredentials(tx, removal.userId, staying)

  // The one moment every tenant has on record, whoever comes to tell it, and
  // by the clock that says when the passkey was added.
  await leaveNote(tx, { key: removalNote(passkeyId), value: removal, at: revoked.at })

  return {
    removal,
    at: revoked.at,
    closing: await noteClosingOfRevoked(tx, removal.userId, revoked, 'passkey.remove'),
  }
}

/** Gone from here on: what is left is for the logs, which may be busy. */
async function closeAndTell(
  database: Database,
  passkeyId: string,
  { removal, at, closing }: LeftOfRemoval,
  until: Date,
): Promise<void> {
  await waitAtMost(
    closeNoted(database, closing).then(() => tellWhereItWorks(database, passkeyId, removal, at)),
    until,
  )
}

/**
 * The tenants that have a passkey of the account on record and not as removed,
 * and its name there, or null for none. Asked once the key itself is gone.
 */
async function stillPresent(
  database: Database,
  userId: string,
  passkeyId: string,
): Promise<Pick<Removal, 'name' | 'tenants'> | null> {
  const tenants: TenantId[] = []
  let name = 'Passkey'

  for (const tenantId of await tenantsOf(database, userId)) {
    const [row] = await database.forTenant({ tenantId, userId }, (tx) =>
      tx
        .select({ name: memberPasskeys.name })
        .from(memberPasskeys)
        .where(
          and(
            eq(memberPasskeys.tenantId, tenantId),
            eq(memberPasskeys.userId, userId),
            eq(memberPasskeys.passkeyId, passkeyId),
            isNull(memberPasskeys.removedAt),
          ),
        ),
    )

    if (row) {
      tenants.push(tenantId)
      name = row.name
    }
  }

  return tenants.length > 0 ? { name, tenants } : null
}

/**
 * When the hourly pass found a passkey of the account gone, or null where it
 * did not. Its entry says it was removed and names nobody
 * (`recordGonePasskeys`). One the person removed is in the log under their name:
 * the other sessions went with that one, so nothing is left to end, and asking
 * again must not sign out the device it was done from. And a tenant that
 * removed the data of an access may name nobody either, but gives a reason of
 * its own: the account may still have signed in with the key after that. The
 * first moment, since the pass comes to one tenant after the other, and to one
 * that refuses an hour later: by the first the key was gone.
 */
async function foundGoneAt(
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
        .innerJoin(
          auditEntries,
          and(
            eq(auditEntries.tenantId, memberPasskeys.tenantId),
            eq(auditEntries.tableName, 'member_passkeys'),
            eq(auditEntries.recordId, memberPasskeys.id),
            eq(auditEntries.field, 'removed_at'),
            isNull(auditEntries.userId),
            eq(auditEntries.reason, 'passkey.remove'),
          ),
        )
        .where(
          and(
            eq(memberPasskeys.tenantId, tenantId),
            eq(memberPasskeys.userId, userId),
            eq(memberPasskeys.passkeyId, passkeyId),
          ),
        ),
    )

    if (row?.removedAt && (since === null || row.removedAt < since)) {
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
