import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import {
  type InvitationId,
  invitationDays,
  type RoleDefinition,
  type TenantId,
  type TenantIdentity,
} from '@opengewerk/platform-domain'
import { and, count, eq, inArray, isNull, max, ne, type SQL, sql } from 'drizzle-orm'

import type { Actor, Database, TenantTransaction } from '../database/database.js'
import { holdToTimeLeft } from '../database/time-left.js'
import { newId } from '../database/identifier.js'
import { holdTenantWrites } from '../database/write-order.js'
import {
  accountCorrections,
  authAddressConfirmations,
  authAccounts,
  authPasskeys,
  authSessions,
  authTwoFactors,
  authUsers,
  instanceOperators,
  invitations,
  memberPasskeys,
  memberships,
  tenantSessions,
} from '../schema.js'
import type { AccessRules } from './access.js'
import { discardAddress, type PendingAddress, requestAddress } from './address-confirmation.js'
import { mintToken } from './invitation.js'
import type { InvitationMail, InvitationMailing } from './invitation-mailing.js'
import { holdAccount } from './hold-account.js'
import { beforeItsEnd, hasEnded, refuseWithoutLastDay, stillWorks } from './last-day.js'
import type { AddressMail } from './notices.js'
import { tenantsIn } from './passkeys.js'
import { holdRoles, leadsItsTenant, rolesOfTenant } from './roles.js'
import { removeSecondFactor, type ResetAccount } from './second-factor.js'
import {
  closeNoted,
  goneSession,
  type NotedClosing,
  noteClosingOf,
  noteClosingOfRevoked,
  notLeftToANote,
  sessionsNotedIn,
} from './closings.js'
import { revokeCredentials } from './credentials.js'
import { endPastLastDayOrLeaveIt, firstOf } from './session-sweep.js'
import { longEnough, sayBusy, waitAtMost } from './wait-at-most.js'

/**
 * Who works in one tenant, and everything whoever leads it can do about it.
 *
 * All of it is per tenant and none of it reaches past one, which is the one
 * rule this file is built around. It is worth saying where that rule actually
 * lives, because it is not a `where` clause anybody has to remember.
 *
 * Every question starts inside the tenant: the memberships, read under the
 * ordinary isolation, are what name the people. Only then, and only for those
 * names, is the instance asked what their accounts are called, because the
 * `auth_` tables are in reach only outside a tenant (see `rls.ts`). So the
 * second half cannot widen the first: it is handed identifiers that came out
 * of one tenant's own rows and asks about those and no others. A mistake here
 * returns fewer people than expected, never somebody else's staff.
 *
 * The sessions further down have the same shape. A device list is read from
 * the instance, and what makes it this tenant's to see is that the query
 * names both the person, taken from the membership, and the tenant the
 * session is working in.
 *
 * Which roles there are and which of them leads is read from the rows of the
 * tenant (`roles.ts`). What a tenant and the one who leads it are called is
 * the application's to say, in the sentences that name either
 * (`AccessRules`).
 */

/** One person in this tenant, as whoever administers it sees them. */
export interface StaffEntry {
  readonly userId: string
  readonly name: string
  readonly email: string
  readonly roles: readonly string[]
  readonly blockedAt: Date | null
  /** The last day they work here, none for a membership without an end (`last-day.ts`). */
  readonly lastDay: string | null
  /**
   * When this tenant last saw them start work. From `tenant_sessions` and
   * not from the account: a sign in that happened at the tenant next door is
   * not this one's to know about.
   */
  readonly lastSignInAt: Date | null
  readonly twoFactorEnabled: boolean
  /** Whether the account has a passkey, which is a second factor too (#167). */
  readonly hasPasskey: boolean
  /** A corrected address that waits for its link, none otherwise (opengewerk#754). */
  readonly pendingEmail: string | null
  readonly pendingUntil: Date | null
}

/**
 * One person in this tenant, as whoever hands work to somebody sees them: the
 * name and whether they can still be given any. Nothing else, because this
 * list is read by many more people than the administration is, and roles,
 * addresses and sign ins are for whoever administers the tenant to see.
 */
export interface Colleague {
  readonly userId: string
  readonly name: string
  /**
   * False for somebody shut out of this tenant. Still listed, so that work
   * handed to them earlier shows their name and not a key; not offered for
   * new work, which nobody would ever see.
   */
  readonly active: boolean
}

/** One invitation that can still be used, as whoever administers the tenant sees it. */
export interface InvitationEntry {
  readonly id: InvitationId
  readonly email: string
  readonly name: string
  readonly roles: readonly string[]
  readonly expiresAt: Date
  /** The last day of the membership it becomes, none for one without an end. */
  readonly lastDay: string | null
  readonly invitedBy: string
  /** The message it went out with, for one sent by mail. */
  readonly mail: InvitationMail | null
}

/** One device somebody is signed in on in this tenant. */
export interface StaffDevice {
  readonly sessionId: string
  readonly userAgent: string | null
  readonly deviceId: string | null
  readonly longLived: boolean
  readonly signedInAt: Date
  readonly expiresAt: Date
}

/** What an invitation hands back, once. */
export interface IssuedInvitation {
  readonly id: InvitationId
  /**
   * The token, once, for whoever invited to pass on. Null for an invitation
   * sent by mail: its token is made when the message goes out and ends up in
   * the message and nowhere else, the screen of whoever invited included.
   */
  readonly token: string | null
  readonly expiresAt: Date
  readonly email: string
}

/**
 * The people of this tenant by name, for whatever an application hands to
 * one of them.
 *
 * The same two reads as the staff list, and for the same reason: the names
 * asked for are the ones that came out of this tenant's memberships, so the
 * second read cannot reach anybody else's staff.
 */
export async function listColleagues(
  database: Database,
  identity: TenantIdentity,
): Promise<Colleague[]> {
  const rows = await database.forTenant(identity, (tx) =>
    tx
      .select({
        userId: memberships.userId,
        blockedAt: memberships.blockedAt,
        lastDay: memberships.lastDay,
      })
      .from(memberships)
      .where(eq(memberships.tenantId, identity.tenantId)),
  )

  const accounts = await accountsOf(
    database,
    rows.map((row) => row.userId),
    identity.userId,
  )

  return rows
    .map((row) => ({
      userId: row.userId,
      name: accounts.get(row.userId)?.name ?? 'Unbekanntes Konto',
      // Past the last day as well as shut out (`last-day.ts`).
      active: stillWorks(row),
    }))
    .sort((left, right) => left.name.localeCompare(right.name, 'de'))
}

/** The keys of the roles that lead this tenant. */
function leadingKeys(known: readonly RoleDefinition[]): readonly string[] {
  return known.filter((role) => role.leads).map((role) => role.key)
}

/** Whether somebody with these roles leads. */
function leadsWith(roles: readonly string[], leading: readonly string[]): boolean {
  return roles.some((role) => leading.includes(role))
}

/**
 * The people of this tenant, with their accounts and their last sign in.
 *
 * Two reads and not a join, because a join is not possible: the memberships
 * are visible only inside the tenant and the accounts only outside one, by
 * policies that are the opposite of each other on purpose. Walking from the
 * first to the second is the whole isolation, see the note at the top.
 */
export async function listStaff(
  database: Database,
  identity: TenantIdentity,
): Promise<StaffEntry[]> {
  const inside = await database.forTenant(identity, async (tx) => {
    const rows = await tx
      .select({
        userId: memberships.userId,
        roles: memberships.roles,
        blockedAt: memberships.blockedAt,
        lastDay: memberships.lastDay,
      })
      .from(memberships)
      .where(eq(memberships.tenantId, identity.tenantId))

    const seen = await tx
      .select({ userId: tenantSessions.userId, last: max(tenantSessions.startedAt) })
      .from(tenantSessions)
      .where(eq(tenantSessions.tenantId, identity.tenantId))
      .groupBy(tenantSessions.userId)

    return { rows, seen }
  })

  const accounts = await accountsOf(
    database,
    inside.rows.map((row) => row.userId),
    identity.userId,
  )
  const lastSeen = new Map(inside.seen.map((row) => [row.userId, row.last]))

  return inside.rows
    .map((row) => {
      const account = accounts.get(row.userId)

      return {
        userId: row.userId,
        // A missing account would be a broken foreign key, which the database
        // does not allow. Saying so beats crashing, so that a list of twelve
        // people stays readable if it somehow happens anyway.
        name: account?.name ?? 'Unbekanntes Konto',
        email: account?.email ?? '',
        roles: row.roles,
        blockedAt: row.blockedAt,
        lastDay: row.lastDay,
        lastSignInAt: lastSeen.get(row.userId) ?? null,
        twoFactorEnabled: account?.twoFactorEnabled === true,
        hasPasskey: account?.hasPasskey === true,
        pendingEmail: account?.pendingEmail ?? null,
        pendingUntil: account?.pendingUntil ?? null,
      }
    })
    .sort((left, right) => left.name.localeCompare(right.name, 'de'))
}

/**
 * The invitations of this tenant that can still be used, each with the
 * message it went out with where the application sends invitations by mail.
 */
export async function listInvitations(
  database: Database,
  identity: TenantIdentity,
  mailing: Pick<InvitationMailing, 'mailsOf'> | null = null,
): Promise<InvitationEntry[]> {
  return database.forTenant(identity, async (tx) => {
    const rows = await tx
      .select({
        id: invitations.id,
        email: invitations.email,
        name: invitations.name,
        roles: invitations.roles,
        expiresAt: invitations.expiresAt,
        lastDay: invitations.lastDay,
        invitedBy: invitations.invitedBy,
      })
      .from(invitations)
      .where(stillOpen())

    const mails = mailing
      ? await mailing.mailsOf(
          tx,
          rows.map((row) => row.id),
        )
      : new Map<string, InvitationMail>()

    return rows.map((row) => ({ ...row, mail: mails.get(row.id) ?? null }))
  })
}

/**
 * Makes a link for somebody who does not work here yet.
 *
 * The token comes back once and is never stored, so this is the only moment it
 * can be shown. Whoever invited passes it on by whatever reaches the person.
 * The address of the instance is not put together here: the browser
 * that asked is already looking at that address, and the server would have to
 * be told one.
 *
 * An open invitation for the same address is called back rather than refused.
 * The case is somebody clicking twice, or somebody who mislaid the link, and
 * a second link working alongside the first would be a second way in left over
 * from a mistake.
 *
 * An invitation sent by mail keeps the hash of a token nobody ever sees. The
 * job that sends the message makes the real one at that moment, puts its hash
 * here and its link into the message, so the token exists in the mail and
 * nowhere else: not in the outbox, not in the audit log, not on a screen.
 *
 * What the application keeps beside a membership is written with the
 * invitation, in its transaction (`MembershipAdditions`): refused there, no
 * invitation is left behind that would let somebody in without it.
 */
export async function inviteStaff(
  access: Pick<AccessRules, 'sentences' | 'additions' | 'endingRoles'>,
  database: Database,
  identity: TenantIdentity,
  wanted: {
    readonly email: string
    readonly name: string
    readonly roles: readonly string[]
    /** What the body named beside these, for the application to read. */
    readonly additions?: unknown
    /** The last day of the membership it becomes, none for one without an end. */
    readonly lastDay?: string | null
  },
  options: { readonly byMail?: boolean } = {},
): Promise<IssuedInvitation> {
  const email = normalise(wanted.email)
  const name = wanted.name.trim()
  const lastDay = wanted.lastDay ?? null
  const roles = await database.forTenant(identity, async (tx) =>
    checkedRoles(await rolesOfTenant(tx, identity.tenantId), wanted.roles),
  )

  refuseWithoutLastDay(access, roles, lastDay)

  if (!email.includes('@')) {
    throw new BadRequestException('Die E-Mail-Adresse sieht nicht wie eine aus.')
  }

  if (name === '') {
    throw new BadRequestException('Der Name fehlt.')
  }

  const already = await listStaff(database, identity)

  if (already.some((person) => person.email === email)) {
    // Said plainly, because this is the tenant's own staff list and the answer
    // gives away nothing whoever asked does not already have on screen.
    throw new ConflictException(access.sentences.alreadyWorksHere)
  }

  const { token, hash } = mintToken()
  const expiresAt = new Date(Date.now() + invitationDays * 24 * 60 * 60 * 1000)
  const id = newId<'invitation'>()

  await database.forTenant(identity, async (tx) => {
    // The roles it names stay until the invitation stands (`holdRoles`).
    refuseGone(await holdRoles(tx, identity.tenantId, roles))

    await tx
      .update(invitations)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(invitations.email, email), stillOpen()))

    await tx.insert(invitations).values({
      id,
      tenantId: identity.tenantId,
      email,
      name,
      roles,
      tokenHash: hash,
      invitedBy: identity.userId,
      expiresAt,
      lastDay,
    })

    await access.additions?.invited(
      tx,
      { tenantId: identity.tenantId, invitationId: id, roles },
      wanted.additions,
    )
  })

  return { id, token: options.byMail ? null : token, expiresAt, email }
}

/** Calls an invitation back before anybody has used it. */
export async function revokeInvitation(
  database: Database,
  identity: TenantIdentity,
  invitationId: string,
): Promise<void> {
  const changed = await database.forTenant(identity, async (tx) => {
    const rows = await tx
      .update(invitations)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(invitations.id, invitationId as InvitationId), stillOpen()))
      .returning({ id: invitations.id })

    return rows.length
  })

  if (changed === 0) {
    // Gone, used, already called back, or belonging to another tenant. One
    // answer for all four, so that this is not a way of finding out which
    // invitations exist elsewhere.
    throw new NotFoundException('Diese Einladung gibt es nicht mehr.')
  }
}

/**
 * Changes what somebody may do here.
 *
 * The refusal for the last one who leads the tenant is the point of the
 * function. A tenant that has taken the leading role off the last person who
 * held it has locked itself out of its own user administration, and the way
 * back is a psql prompt on a server most tenants have nobody for.
 *
 * What the application keeps beside a membership follows in the same
 * transaction (`MembershipAdditions`), with what the body named for it or
 * with nothing: a role can change what it means even then.
 */
export async function changeRoles(
  access: Pick<AccessRules, 'sentences' | 'additions' | 'endingRoles'>,
  database: Database,
  identity: TenantIdentity,
  userId: string,
  wanted: readonly string[],
  additions?: unknown,
  /** The new last day, null for none, undefined to leave it as it is. */
  lastDay?: string | null,
): Promise<readonly string[]> {
  return database.forTenant(identity, async (tx) => {
    const known = await rolesOfTenant(tx, identity.tenantId)
    const roles = checkedRoles(known, wanted)

    // The roles it names stay until the membership names them (`holdRoles`).
    refuseGone(await holdRoles(tx, identity.tenantId, roles))

    const leading = leadingKeys(known)
    const current = await membershipOf(access, tx, identity.tenantId, userId)
    const ends = lastDay === undefined ? current.lastDay : lastDay

    refuseWithoutLastDay(access, roles, ends)

    if (leadsWith(current.roles, leading) && !leadsWith(roles, leading)) {
      await refuseIfLastLead(access, tx, identity.tenantId, userId)
    }

    // The last one who leads the tenant gets no last day: after it, nobody
    // would be left to give out the roles.
    if (leadsWith(roles, leading) && ends !== null && ends !== current.lastDay) {
      await refuseIfLastLead(access, tx, identity.tenantId, userId)
    }

    await tx
      .update(memberships)
      .set({ roles, lastDay: ends, updatedAt: new Date() })
      .where(and(eq(memberships.tenantId, identity.tenantId), eq(memberships.userId, userId)))

    await access.additions?.changed(tx, { tenantId: identity.tenantId, userId, roles }, additions)

    return roles
  })
}

/**
 * Shuts somebody out of this tenant, or lets them back in.
 *
 * Blocking does two things beyond the column, and the second is what makes it
 * take effect now instead of whenever a session happens to run out: every
 * session of this person that is working in this tenant is deleted, and
 * every stretch of work the tenant had open for them is closed. The first is
 * what they notice; without the second the log would go on saying they are
 * still at work, and would say it forever, because the row it points at is
 * gone.
 *
 * The person is signed out first and then blocked, so that a busy log keeps
 * nobody in who is to be out (`signOutOfTenant`). Whoever signs in again until
 * the block counts is signed out with it.
 *
 * Sessions of the same person in another tenant are not touched. That is the
 * same rule as everywhere else here, and it is why the delete names the
 * tenant as well as the person.
 */
export async function setBlocked(
  access: Pick<AccessRules, 'sentences'>,
  database: Database,
  identity: Actor,
  userId: string,
  blocked: boolean,
): Promise<void> {
  /** Refuses where this may not be done. */
  const refuse = async (tx: TenantTransaction): Promise<void> => {
    const leading = leadingKeys(await rolesOfTenant(tx, identity.tenantId))
    const current = await membershipOf(access, tx, identity.tenantId, userId)

    if (blocked && leadsWith(current.roles, leading)) {
      await refuseIfLastLead(access, tx, identity.tenantId, userId)
    }
  }

  let closing: NotedClosing | null = null

  // A block closes the stretches now; where the access ended before, the
  // work ended with it (opengewerk#1030).
  if (blocked) {
    await endPastLastDayOrLeaveIt(database, identity.tenantId, userId)
    await database.forTenant(identity, refuse)
    closing = await signOutOfTenant(database, identity, userId)
  }

  try {
    // What the person had left before, and is still to be closed, ended then.
    const noted = blocked ? await sessionsNotedIn(database, identity.tenantId) : []

    await database.forTenant(identity, async (tx) => {
      // Asked again, now that nothing comes between the answer and the block.
      await refuse(tx)
      await tx
        .update(memberships)
        .set({ blockedAt: blocked ? new Date() : null, updatedAt: new Date() })
        .where(and(eq(memberships.tenantId, identity.tenantId), eq(memberships.userId, userId)))

      if (blocked) {
        await tx
          .update(tenantSessions)
          .set({ endedAt: new Date() })
          .where(
            and(
              eq(tenantSessions.tenantId, identity.tenantId),
              eq(tenantSessions.userId, userId),
              isNull(tenantSessions.endedAt),
              notLeftToANote(noted),
            ),
          )
      }
    })

    if (blocked) {
      // Whoever signed in again before the block counted.
      await database.forInstance(
        (tx) => takeSessionsIn(tx, identity.tenantId, userId),
        identity.userId,
      )
    }
  } catch (error) {
    // The person is signed out all the same, and their work has ended. Nobody
    // waits for that: the log may be what the block has just waited for.
    void closeNoted(database, closing)

    throw error
  }

  if (blocked) {
    await waitAtMost(closeNoted(database, closing), longEnough())
  }
}

/**
 * Ends the sessions of a person at work in a tenant, before a block that may
 * have to wait for its log (opengewerk#1441). Somebody who signed out in that
 * wait left a note the block had not seen, and it closed their work itself, at
 * its own time. From here on nobody is left to sign out: each stretch has a
 * note that says when it ended, of the person or of the block.
 *
 * A block goes through also where this fails, and closes what it finds open.
 */
async function signOutOfTenant(
  database: Database,
  identity: Actor,
  userId: string,
): Promise<NotedClosing | null> {
  try {
    return await database.forInstance(async (tx) => {
      await holdAccount(tx, userId)

      const gone = await tx
        .delete(authSessions)
        .where(
          and(eq(authSessions.userId, userId), eq(authSessions.activeTenantId, identity.tenantId)),
        )
        .returning({ ...goneSession, at: sql<Date | string>`clock_timestamp()` })

      return noteClosingOf(tx, gone, firstOf(gone), {
        reason: identity.reason ?? 'session.end',
        ...(identity.userId === undefined ? {} : { actor: identity.userId }),
      })
    }, identity.userId)
  } catch (error) {
    console.error(
      'Die Sitzungen eines gesperrten Zugangs ließen sich nicht vor der Sperre beenden; ' +
        'sie enden mit ihr.',
      error,
    )

    return null
  }
}

/** Takes the sessions of a person working in a tenant. */
async function takeSessionsIn(
  tx: TenantTransaction,
  tenantId: TenantId,
  userId: string,
): Promise<void> {
  await holdAccount(tx, userId)
  await tx
    .delete(authSessions)
    .where(and(eq(authSessions.userId, userId), eq(authSessions.activeTenantId, tenantId)))
}

/** What a correction leaves an account with. */
export interface CorrectedAccount {
  readonly name: string
  readonly email: string
}

/** The key that keeps an address to one account, as the schema names it. */
export const oneAccountPerAddress = 'auth_users_email_unique'

/**
 * Corrects the name or the address of somebody's account: the name that was
 * misspelt when they were invited, the address that has changed.
 *
 * The account is the instance's and not this tenant's, and the fence in the
 * middle is about that. An address is where "forgot my password" writes to,
 * so whoever may change it can have a link to a new password sent to
 * themselves. For an account that works here and nowhere else, that hands
 * whoever leads the tenant nothing they did not have: they give out every
 * role here already. For one that also works for the tenant next door, or
 * runs the instance, it would be a way into what is not theirs. Such an
 * account is corrected by the person and by nobody else.
 *
 * What was changed into what goes into the log of this tenant, through
 * `account_corrections`, in one transaction with the name (`writeName`): a
 * change the log does not show is the one thing the log is there to prevent.
 *
 * A link to a new password that is still open ends with a change of the
 * address, since it was sent to the old one. The sessions of the person stay;
 * they are who they were.
 */
export async function correctAccount(
  access: Pick<AccessRules, 'sentences'>,
  database: Database,
  identity: TenantIdentity & Pick<Actor, 'reason'>,
  userId: string,
  wanted: { readonly name?: string; readonly email?: string },
  mail: AddressMail | null,
): Promise<CorrectedAccount & { readonly pending: PendingAddress | null }> {
  await database.forTenant(identity, (tx) => membershipOf(access, tx, identity.tenantId, userId))

  const name = wanted.name?.trim()
  const email = wanted.email === undefined ? undefined : normalise(wanted.email)

  if (name === undefined && email === undefined) {
    throw new BadRequestException('Weder name noch email ist angegeben.')
  }

  if (name === '') {
    throw new BadRequestException('Der Name fehlt.')
  }

  if (email !== undefined && !email.includes('@')) {
    throw new BadRequestException('Die E-Mail-Adresse sieht nicht wie eine aus.')
  }

  if (!(await worksOnlyHere(database, identity.tenantId, userId))) {
    throw new ConflictException(access.sentences.accountNotOnlyHere)
  }

  const before = (await accountsOf(database, [userId], identity.userId)).get(userId)

  if (!before) {
    // A membership without an account would be a broken foreign key.
    throw new NotFoundException(access.sentences.notAMember)
  }

  // A corrected address waits for the person to open the link in the mail to
  // it (N28 of the security audit, opengewerk#754); the link sets it and
  // writes it into the log, as asked for by whoever corrected it here.
  const after = { name: name ?? before.name, email: before.email }
  const nameChanged = after.name !== before.name
  const emailChanged = email !== undefined && email !== before.email

  if (!nameChanged && !emailChanged) {
    // Nothing to correct is not a correction, and the log gets no entry
    // saying that something stayed as it was.
    return { ...after, pending: null }
  }

  const pending = emailChanged
    ? await requestAddress(
        database,
        mail,
        { userId, name: after.name, email: before.email },
        email,
        identity.userId,
      )
    : null

  const now = nameChanged
    ? await writeName(database, {
        userId,
        actor: identity.userId,
        reason: identity.reason ?? '',
        name: after.name,
        tenants: [identity.tenantId],
        addressMailed: pending !== null,
      })
    : after

  return pending === null
    ? { ...now, pending }
    : standingOf(database, identity.userId, userId, { ...now, pending })
}

/**
 * Takes back a corrected address that waits for its link (opengewerk#754),
 * for an account this tenant corrects, as `correctAccount` asks it. With
 * `named`, only one of those (`discardAddress`).
 */
export async function discardCorrectedAddress(
  access: Pick<AccessRules, 'sentences'>,
  database: Database,
  identity: TenantIdentity,
  userId: string,
  named?: readonly string[],
): Promise<void> {
  await database.forTenant(identity, (tx) => membershipOf(access, tx, identity.tenantId, userId))

  if (!(await worksOnlyHere(database, identity.tenantId, userId))) {
    throw new ConflictException(access.sentences.accountNotOnlyHere)
  }

  await discardAddress(database, userId, identity.userId, named)
}

/**
 * Whether an account is this tenant's alone: it works for no other tenant of
 * the instance and does not run the instance.
 *
 * Asked as the account itself. From outside a tenant a membership is read by
 * the person it belongs to and by nobody else (`membershipVisibility`), and
 * this is the one direction from which the memberships of an account can be
 * counted across tenants. Only the answer leaves the function: whoever asked
 * learns that there is something else, and neither what nor where.
 *
 * A membership that is blocked counts. Somebody shut out of the tenant next
 * door can be let back in there tomorrow, and the account they come back
 * with should be the one they left with.
 */
async function worksOnlyHere(
  database: Database,
  tenantId: TenantId,
  userId: string,
): Promise<boolean> {
  return database.forInstance((tx) => isOnlyHere(tx, tenantId, userId), userId)
}

/** `worksOnlyHere` within a transaction of the account, outside of any tenant. */
async function isOnlyHere(
  tx: TenantTransaction,
  tenantId: TenantId,
  userId: string,
): Promise<boolean> {
  const elsewhere = await tx
    .select({ tenantId: memberships.tenantId })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), ne(memberships.tenantId, tenantId)))
    .limit(1)

  const runsTheInstance = await tx
    .select({ id: instanceOperators.id })
    .from(instanceOperators)
    .where(eq(instanceOperators.userId, userId))
    .limit(1)

  return elsewhere.length === 0 && runsTheInstance.length === 0
}

/**
 * Takes every second factor of somebody's account away, the app and every
 * passkey, for the person who has lost the only one (N6 of the security
 * audit). They sign in with the password afterwards and set up a new one.
 *
 * The same fence as for correcting an account, and for the same reason: the
 * account is the instance's. Taking the second factor of one that works here
 * and nowhere else hands whoever leads the tenant nothing they did not have.
 * Taking that of one that also works next door, or runs the instance, would
 * lower the guard of what is not theirs; that is done on the command line of
 * the server. Not one's own: that takes a session with the second factor,
 * and whoever has one deletes a passkey under "Konto".
 *
 * Asked again while the reset holds the account (opengewerk#1377): it waits for
 * others first, and an account that took up an invitation next door meanwhile
 * is not theirs alone any more.
 *
 * Answers as `removeSecondFactor` does.
 */
export async function resetSecondFactorOf(
  access: Pick<AccessRules, 'sentences'>,
  database: Database,
  identity: TenantIdentity,
  userId: string,
): Promise<ResetAccount | null> {
  await database.forTenant(identity, (tx) => membershipOf(access, tx, identity.tenantId, userId))

  if (userId === identity.userId) {
    throw new BadRequestException(
      'Den eigenen zweiten Faktor setzt niemand hier zurück. Einen Passkey löschst du unter ' +
        '"Konto".',
    )
  }

  const refused = () => new ConflictException(access.sentences.secondFactorNotOnlyHere)

  if (!(await worksOnlyHere(database, identity.tenantId, userId))) {
    throw refused()
  }

  return removeSecondFactor(database, userId, {
    actor: identity.userId,
    stillAllowed: async (tx) => {
      if (!(await isOnlyHere(tx, identity.tenantId, userId))) {
        throw refused()
      }
    },
  })
}

/**
 * How an account stands once an answer goes out that waited for a mail: name,
 * address and what still waits for its link, read at one moment. A link
 * opened meanwhile has set the address, and nothing waits any more.
 */
export async function standingOf(
  database: Database,
  asUser: string,
  userId: string,
  before: CorrectedAccount & { readonly pending: PendingAddress | null },
): Promise<CorrectedAccount & { readonly pending: PendingAddress | null }> {
  const now = (await accountsOf(database, [userId], asUser)).get(userId)

  if (!now) {
    return before
  }

  return {
    name: now.name,
    email: now.email,
    pending:
      now.pendingEmail !== null && now.pendingUntil !== null
        ? { email: now.pendingEmail, expiresAt: new Date(now.pendingUntil).toISOString() }
        : null,
  }
}

/**
 * Writes the name of an account and what it was into the log of these tenants,
 * or of every one the account works in, and answers how the account stands.
 *
 * One transaction: a name the log cannot hold is not written, and whoever
 * writes one at the same moment comes after, with nothing taken back over it.
 * Never the address with it: the link in the mail sets that one
 * (`confirmAddress`), and one confirmed since the account was read would go
 * back to the old one (#1447).
 */
export async function writeName(
  database: Database,
  {
    userId,
    actor,
    reason,
    name,
    tenants,
    addressMailed,
  }: {
    readonly userId: string
    readonly actor: string
    readonly reason: string
    readonly name: string
    /** Left out by the account itself: nobody else sees from outside where it works. */
    readonly tenants?: readonly TenantId[]
    /**
     * Whether a mail went to a new address before it. Said where the name could
     * not be written, and only that: its link may have been opened since.
     */
    readonly addressMailed: boolean
  },
): Promise<CorrectedAccount> {
  if (tenants === undefined && actor !== userId) {
    // It would see none of them, and write a name no log knows of.
    throw new Error('Whoever is not the account itself has to name the tenants.')
  }

  // For the account and all the logs together: whoever is behind another
  // change of the name does not wait for the same log a second time.
  const until = longEnough()

  return database
    .forInstanceAndTenant(
      reason,
      async ({ tx, enter }) => {
        await holdToTimeLeft(tx, until)

        const [before] = await tx
          .select({ name: authUsers.name, email: authUsers.email })
          .from(authUsers)
          .where(eq(authUsers.id, userId))
          .for('no key update')

        if (!before) {
          // The account went since it was read.
          throw new NotFoundException()
        }

        if (before.name === name) {
          // Somebody else wrote it since, and it stands in the log as theirs.
          return before
        }

        await tx
          .update(authUsers)
          .set({ name, updatedAt: new Date() })
          .where(eq(authUsers.id, userId))

        // By their key, since each holds the lock of its log until the end.
        const told = [...(tenants ?? (await tenantsIn(tx, userId)))].sort()

        for (const tenantId of told) {
          await enter(tenantId, actor)
          await holdToTimeLeft(tx, until)
          await tx.insert(accountCorrections).values({
            tenantId,
            userId,
            nameBefore: before.name,
            nameAfter: name,
            emailBefore: null,
            emailAfter: null,
          })
        }

        return { name, email: before.email }
      },
      actor,
    )
    .catch((error: unknown) =>
      addressMailed
        ? sayBusy(error, 'Die Mail an die neue Adresse ist verschickt, der Name ist noch der alte')
        : sayBusy(error),
    )
}

/**
 * The devices somebody is signed in on in this tenant.
 *
 * Only the sessions that are working here. A session of the same person in
 * another tenant is not this one's to see, and a session that has not picked
 * a tenant yet belongs to the instance rather than to anybody.
 */
export async function devicesOf(
  access: Pick<AccessRules, 'sentences'>,
  database: Database,
  identity: TenantIdentity,
  userId: string,
): Promise<StaffDevice[]> {
  await database.forTenant(identity, (tx) => membershipOf(access, tx, identity.tenantId, userId))

  return database.forInstance(
    (tx) =>
      tx
        .select({
          sessionId: authSessions.id,
          userAgent: authSessions.userAgent,
          deviceId: authSessions.deviceId,
          longLived: authSessions.longLived,
          signedInAt: authSessions.createdAt,
          expiresAt: authSessions.expiresAt,
        })
        .from(authSessions)
        .where(
          and(eq(authSessions.userId, userId), eq(authSessions.activeTenantId, identity.tenantId)),
        ),
    identity.userId,
  )
}

/**
 * Cuts one of somebody else's devices off, for the phone that was stolen.
 *
 * The person whose phone it is can already do this themselves from another
 * device. The case worth building for is the one where the phone was the other
 * device.
 */
export async function revokeDeviceOf(
  access: Pick<AccessRules, 'sentences'>,
  database: Database,
  identity: TenantIdentity,
  userId: string,
  sessionId: string,
): Promise<void> {
  const until = longEnough()

  await database.forTenant(identity, (tx) => membershipOf(access, tx, identity.tenantId, userId))

  // As the person cutting off their own device (opengewerk#1030): a device
  // that ran out ended its work then, an access that ended before ended it
  // with the access.
  const removed = await database.forInstance(async (tx) => {
    const [gone] = await tx
      .delete(authSessions)
      .where(
        and(
          eq(authSessions.id, sessionId),
          eq(authSessions.userId, userId),
          eq(authSessions.activeTenantId, identity.tenantId),
        ),
      )
      .returning({ ...goneSession, at: sql<Date | string>`clock_timestamp()` })

    return gone
      ? {
          closing: await noteClosingOf(tx, [gone], new Date(gone.at), {
            reason: 'session.revoke',
            actor: identity.userId,
          }),
        }
      : null
  }, identity.userId)

  if (removed === null) {
    throw new NotFoundException(access.sentences.noSuchSessionHere)
  }

  await waitAtMost(closeNoted(database, removed.closing), until)
}

/** What removing the data of an access that has ended took away. */
export interface RemovedAccountData {
  /**
   * Whether the account went with it: its address, its passkeys, its second
   * factor and its password. Only where it works for no other tenant and
   * does not run the instance; otherwise those stay for the work it does
   * there.
   */
  readonly account: boolean
}

/** The address an account is left with once its own is removed: one per account, and one nobody can receive mail at. */
export function removedAddress(userId: string): string {
  return `${userId}@entfernt.invalid`
}

/**
 * Removes what an access that has ended leaves behind and no record needs
 * (for opengewerk-haustechnik#356): every session of the person in this
 * tenant, so that no device of theirs is signed in here, and the passkeys
 * this tenant knew of. Where the account works for no other tenant, or only
 * for ones whose last day has passed as well, and does not run the instance,
 * the account itself goes too, all but its name: its address becomes one
 * nobody receives mail at, and its passkeys, its second factor, its password
 * and every session it still had are deleted. The name stays, because what the
 * person signed names them, and the membership stays with its last day, for
 * the same reason a block is not a delete.
 *
 * Only after the last day: before it the access still works, and taking its
 * devices away would end it early. A second call finds nothing left and
 * removes nothing more; what it says about the account is asked again.
 *
 * A membership elsewhere that is blocked counts as still working there, as
 * in `worksOnlyHere`: blocked can be undone, and whoever is let back in
 * should come back with the account they left with.
 *
 * `actor` is whoever does it, and may be nobody: a pass of an application
 * that removes the data on a day it counted names only the tenant and its
 * reason, which the log then shows.
 */
export async function removeAccountData(
  access: Pick<AccessRules, 'sentences'>,
  database: Database,
  actor: Actor,
  userId: string,
): Promise<RemovedAccountData> {
  const until = longEnough()

  // What the pass did not close yet ends with the access, not now
  // (opengewerk#1030); nothing where the access has not ended, which the
  // check below refuses.
  await endPastLastDayOrLeaveIt(database, actor.tenantId, userId)

  // As at a block: what ended before and is still to be closed ended then.
  const noted = await sessionsNotedIn(database, actor.tenantId)

  await database.forTenant(actor, async (tx) => {
    const membership = await membershipOf(access, tx, actor.tenantId, userId)

    if (!hasEnded(membership.lastDay)) {
      throw new ConflictException(
        'The access has not ended; what it holds is removed after its last day.',
      )
    }

    await tx
      .update(memberPasskeys)
      .set({ removedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(memberPasskeys.tenantId, actor.tenantId),
          eq(memberPasskeys.userId, userId),
          isNull(memberPasskeys.removedAt),
        ),
      )
    // After the passkeys, whose rows somebody renaming one holds before the
    // log, and before the stretches (opengewerk#1400).
    await holdTenantWrites(tx)
    await tx
      .update(tenantSessions)
      .set({ endedAt: new Date() })
      .where(
        and(
          eq(tenantSessions.tenantId, actor.tenantId),
          eq(tenantSessions.userId, userId),
          isNull(tenantSessions.endedAt),
          notLeftToANote(noted),
        ),
      )
  })

  await database.forInstance((tx) => takeSessionsIn(tx, actor.tenantId, userId), actor.userId)

  if (await worksElsewhere(database, actor.tenantId, userId)) {
    return { account: false }
  }

  const closing = await database.forInstance(async (tx) => {
    // The sessions and every sign in under way go, and the count of the
    // credentials goes up (`credentials.ts`): a sign in that read the
    // password before it went is refused as it writes its session.
    const taken = await revokeCredentials(tx, userId)
    // What it took out of the tenants next door ends there as on every other
    // way (opengewerk#1050): with the access, or when a session ran out
    // before, and not later with the pass.
    const noted = await noteClosingOfRevoked(
      tx,
      userId,
      taken,
      actor.reason ?? 'session.end',
      actor.userId ?? userId,
    )

    await tx.delete(authPasskeys).where(eq(authPasskeys.userId, userId))
    await tx.delete(authTwoFactors).where(eq(authTwoFactors.userId, userId))
    await tx.delete(authAccounts).where(eq(authAccounts.userId, userId))
    await tx
      .update(authUsers)
      .set({
        email: removedAddress(userId),
        emailVerified: false,
        image: null,
        twoFactorEnabled: false,
        updatedAt: new Date(),
      })
      .where(eq(authUsers.id, userId))

    return noted
  }, actor.userId)

  await waitAtMost(closeNoted(database, closing), until)

  return { account: true }
}

/**
 * Takes the name off an account, the last thing of a person a tenant had to
 * keep: an application calls it once nothing it keeps names them any more,
 * when the papers that did have gone at the end of their retention. `name` is
 * what the account is called from then on, in the words of the application.
 *
 * Only after the last day here, as `removeAccountData`, and only for an
 * account that is this tenant's alone: a membership elsewhere keeps the name,
 * blocked or past its last day as well, because what the person did there
 * names them and the other tenant keeps its own papers; so does running the
 * instance. Says whether the name went; a second call changes nothing more.
 */
export async function removeAccountName(
  access: Pick<AccessRules, 'sentences'>,
  database: Database,
  actor: Actor,
  userId: string,
  name: string,
): Promise<boolean> {
  await database.forTenant(actor, async (tx) => {
    const membership = await membershipOf(access, tx, actor.tenantId, userId)

    if (!hasEnded(membership.lastDay)) {
      throw new ConflictException(
        'The access has not ended; the name of its account goes after its last day.',
      )
    }
  })

  if (!(await worksOnlyHere(database, actor.tenantId, userId))) {
    return false
  }

  await database.forInstance(
    (tx) =>
      tx.update(authUsers).set({ name, updatedAt: new Date() }).where(eq(authUsers.id, userId)),
    actor.userId,
  )

  return true
}

/**
 * Whether an account still works for another tenant or runs the instance:
 * the question `worksOnlyHere` asks, with a membership elsewhere past its
 * last day no longer counting. Asked as the person, which is what lets the
 * policy show their memberships elsewhere, and only the answer leaves.
 */
async function worksElsewhere(
  database: Database,
  tenantId: TenantId,
  userId: string,
): Promise<boolean> {
  return database.forInstance(async (tx) => {
    const elsewhere = await tx
      .select({ tenantId: memberships.tenantId })
      .from(memberships)
      .where(
        and(eq(memberships.userId, userId), ne(memberships.tenantId, tenantId), beforeItsEnd()),
      )
      .limit(1)
    const runsTheInstance = await tx
      .select({ id: instanceOperators.id })
      .from(instanceOperators)
      .where(eq(instanceOperators.userId, userId))
      .limit(1)

    return elsewhere.length > 0 || runsTheInstance.length > 0
  }, userId)
}

/**
 * The accounts behind identifiers that came out of one tenant.
 *
 * Read outside any tenant, which is the only place the `auth_` tables exist
 * at all. What keeps it from being a way of reading the whole instance is the
 * list it is handed: made from the memberships of one tenant, a line above
 * every call. What an application tells people with uses it the same way, for
 * the address of a person one of its records names, which a key on that
 * record ties to a membership here.
 */
export async function accountsOf(
  database: Database,
  userIds: readonly string[],
  asUser: string,
  // Where the caller has to be done by a moment: the read keeps to it.
  until?: Date,
): Promise<
  Map<
    string,
    {
      name: string
      email: string
      twoFactorEnabled: boolean | null
      hasPasskey: boolean
      pendingEmail: string | null
      pendingUntil: Date | null
    }
  >
> {
  if (userIds.length === 0) {
    // drizzle turns an empty `in ()` into a condition that is never true, which
    // is right, but asking at all would be a transaction for nothing.
    return new Map()
  }

  const rows = await database.forInstance(async (tx) => {
    await holdToTimeLeft(tx, until)

    return tx
      .select({
        id: authUsers.id,
        name: authUsers.name,
        email: authUsers.email,
        twoFactorEnabled: authUsers.twoFactorEnabled,
        // The account named with its table: drizzle leaves the table off a
        // column when a query reads one table only, and inside the subquery
        // a bare `id` is the passkey's own, which made this false for every
        // account until N6 of the security audit.
        hasPasskey: sql<boolean>`exists (
            select 1 from auth_passkeys where auth_passkeys.user_id = auth_users.id)`,
        // An address that waits for its link, while the link still works.
        pendingEmail: sql<string | null>`case when ${authAddressConfirmations.expiresAt} > now()
            then ${authAddressConfirmations.email} end`,
        pendingUntil: sql<Date | null>`case when ${authAddressConfirmations.expiresAt} > now()
            then ${authAddressConfirmations.expiresAt} end`,
      })
      .from(authUsers)
      .leftJoin(authAddressConfirmations, eq(authAddressConfirmations.userId, authUsers.id))
      .where(inArray(authUsers.id, [...userIds]))
  }, asUser)

  return new Map(rows.map((row) => [row.id, row]))
}

/** An invitation nobody has used, called back or let run out. The job that mails one asks the same. */
export function stillOpen(at: SQL = sql`now()`) {
  return and(
    isNull(invitations.redeemedAt),
    isNull(invitations.revokedAt),
    sql`${invitations.expiresAt} > ${at}`,
  )
}

/** The membership this operation is about, or a plain refusal. */
async function membershipOf(
  access: Pick<AccessRules, 'sentences'>,
  tx: TenantTransaction,
  tenantId: TenantId,
  userId: string,
): Promise<{ roles: readonly string[]; blockedAt: Date | null; lastDay: string | null }> {
  const [row] = await tx
    .select({
      roles: memberships.roles,
      blockedAt: memberships.blockedAt,
      lastDay: memberships.lastDay,
    })
    .from(memberships)
    .where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId)))
    .limit(1)

  if (!row) {
    // Not in this tenant, or not on the instance at all. One answer for
    // both: telling them apart would turn this into a way of asking who has an
    // account here.
    throw new NotFoundException(access.sentences.notAMember)
  }

  return { roles: row.roles, blockedAt: row.blockedAt, lastDay: row.lastDay }
}

/**
 * Refuses when this person is the last one in a role that leads who can
 * still get in.
 *
 * Whoever is blocked does not count, and that is the part easiest to leave
 * out: a tenant with two people who lead it, one of them blocked, has one,
 * and letting that one go would leave it with none.
 *
 * Asked of the flag of the role and not of a right. Leading is what cannot
 * be taken out of a tenant, and a right is something a role can lose.
 *
 * The row this is asked about is usually the asking person's own. That is not
 * an oversight, it is where the case lives. Whoever leads administers who
 * works in the tenant, and where nobody else may, somebody working on another
 * person's row is by definition not working on the last one: there are two of
 * them, the one asking and the one being changed. The way a tenant really
 * locks itself out is the one who leads it deciding they do not need the role
 * any more, and an earlier draft of this file refused every operation on
 * one's own row and thereby made the only case that matters unreachable.
 * Working on one's own row is allowed and this is the fence.
 *
 * Before it counts, it locks what it counts: the memberships of the tenant
 * that lead it, in one order. Asked without the lock, two who lead a tenant
 * could take the role off each other in the same moment (#478). Each
 * transaction still read the other person as leading, counted one left over
 * and wrote, and afterwards nobody led the tenant. With the lock the second
 * one waits until the first is done, reads the rows as they are then and is
 * refused. The same holds for two who step down or shut each other out at
 * once, since both ways come through here.
 *
 * Locked against a change and not against being named (#1368): this waits for
 * the write locks of the tenant next, and whoever holds them, a device that
 * sends something about one of these people, checks the key of the membership.
 */
async function refuseIfLastLead(
  access: Pick<AccessRules, 'sentences'>,
  tx: TenantTransaction,
  tenantId: TenantId,
  userId: string,
): Promise<void> {
  await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.tenantId, tenantId), leadsItsTenant()))
    .orderBy(memberships.userId)
    .for('no key update')

  const [row] = await tx
    .select({ others: count() })
    .from(memberships)
    .where(
      and(
        eq(memberships.tenantId, tenantId),
        ne(memberships.userId, userId),
        isNull(memberships.blockedAt),
        // Nor whoever leads it only up to a last day.
        isNull(memberships.lastDay),
        leadsItsTenant(),
      ),
    )

  if ((row?.others ?? 0) === 0) {
    throw new ConflictException(access.sentences.lastLead)
  }
}

/**
 * The roles a route was given, or a refusal naming the ones this tenant has.
 *
 * Held against the rows of the tenant and not against a list in the code: a
 * role is what the tenant has a row for, and a key without one would be a
 * membership that names nothing.
 */
function checkedRoles(
  known: readonly RoleDefinition[],
  wanted: readonly string[],
): readonly string[] {
  const keys = known.map((role) => role.key)
  const unknown = wanted.filter((role) => !keys.includes(role))

  if (unknown.length > 0) {
    throw new BadRequestException(
      `Unbekannte Rollen: ${unknown.join(', ')}. Es gibt ${keys.join(', ')}.`,
    )
  }

  if (wanted.length === 0) {
    throw new BadRequestException(
      'Ohne Rolle kann sich jemand anmelden und nichts tun. Mindestens eine Rolle angeben.',
    )
  }

  // A duplicate would land in the column as written and make two identical
  // memberships look different in the log.
  return [...new Set(wanted)]
}

/** A role removed while it was being given: refused as one the tenant does not have. */
function refuseGone(gone: readonly string[]): void {
  if (gone.length > 0) {
    throw new BadRequestException(
      `Unbekannte Rollen: ${gone.join(', ')}. Sie wurden gerade entfernt.`,
    )
  }
}

/** One spelling of an address, so that two spellings are not two people. */
export function normalise(email: string): string {
  return email.trim().toLowerCase()
}
