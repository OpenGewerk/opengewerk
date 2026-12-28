import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  UnauthorizedException,
} from '@nestjs/common'
import type { TenantChoice, TenantId } from '@opengewerk/platform-domain'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'

import { RequiresSession } from '../api/authorization.js'
import { pick } from '../api/body.js'
import { CurrentUser, type SignedInUser } from '../api/identity.js'
import { Database, type TenantTransaction } from '../database/database.js'
import { isUuid } from '../database/identifier.js'
import { holdToTimeLeft } from '../database/time-left.js'
import { holdTenantWrites } from '../database/write-order.js'
import { ACCOUNT_MESSAGES, type AccountMessages, accountMails } from '../instance/account-mail.js'
import { MAIL, type MailContext } from '../mail/context.js'
import { authSessions, authUsers, memberships, tenants, tenantSessions } from '../schema.js'
import { ACCESS_RULES, type AccessRules } from './access.js'
import {
  discardAddress,
  type PendingAddress,
  pendingAddressOf,
  requestAddress,
} from './address-confirmation.js'
import type { CorrectedAccount } from './administration.js'
import { beforeItsEnd } from './last-day.js'
import { closeNoted, leftAt, type NotedClosing, noteClosing } from './closings.js'
import { endStretchesOfTakenOut } from './session-sweep.js'
import type { AddressMail } from './notices.js'
import { changeOwnAccount } from './own-account.js'
import { rolesHeld } from './roles.js'
import { sessionLifetimes } from './session-lifetime.js'
import { longEnough, sayBusy, waitAtMost } from './wait-at-most.js'

/** One signed in device, as the person whose device it is sees it. */
interface DeviceEntry {
  readonly sessionId: string
  readonly userAgent: string | null
  readonly deviceId: string | null
  readonly longLived: boolean
  readonly signedInAt: Date
  readonly expiresAt: Date
  readonly current: boolean
  /**
   * The address the session was signed in from, as the web server in front
   * passed it on (#563), so that somebody tells a sign in of their own from
   * one that is not. For the person it belongs to and nobody else: the
   * devices of a person under "Zugänge" do not name it. Empty where the web
   * server passed on none, or more than one, which a client that sends an
   * address of its own leaves behind.
   */
  readonly ipAddress: string | null
}

/**
 * The few routes that live between signing in and working.
 *
 * All of them carry `@RequiresSession` and none of them a right, because a
 * right comes from a membership and a membership is per tenant, which is the
 * very thing not yet decided here. Signing in itself is not in this file: that
 * is better-auth's handler, mounted beside the API and outside the guard,
 * because a route that hands out a session cannot ask for one.
 */
@Controller('auth')
export class AuthenticationController {
  constructor(
    private readonly database: Database,
    @Inject(ACCESS_RULES) private readonly access: Pick<AccessRules, 'sentences' | 'catalogue'>,
    @Optional() @Inject(MAIL) private readonly mail?: MailContext | null,
    @Optional() @Inject(ACCOUNT_MESSAGES) private readonly messages?: AccountMessages | null,
  ) {}

  /**
   * The tenants this person may enter.
   *
   * Read outside any tenant, which is the one place a membership is visible
   * across tenants, and only one's own: the policy compares the row against
   * `app.user_id`. So this cannot be turned into a way of asking who else
   * works where.
   *
   * A tenant somebody is blocked in is left out rather than shown and
   * refused. Offering it would mean a chooser with an entry that answers 403
   * to every click, and the sentence that explains why belongs to whoever did
   * the blocking, not to a screen that can only guess.
   *
   * With each tenant comes what the roles of the membership add up to there
   * (ADR 0010): the rights a screen decides its entries by, what the tenant
   * calls the roles, and whether one of them asks for a second factor. It is
   * resolved the way the identity of a request is, from the rows of the
   * tenant through the catalogue of the application, so that a screen and the
   * guard never hold two opinions about a role a tenant changed. The roles of
   * a tenant are visible only inside it, so each one is entered for the
   * question; the memberships read a moment before are what says this person
   * may ask it.
   */
  @Get('tenants')
  @RequiresSession()
  async availableTenants(@CurrentUser() user: SignedInUser): Promise<TenantChoice[]> {
    const worksIn = await this.database.forInstance(
      (tx) =>
        tx
          .select({
            id: memberships.tenantId,
            name: tenants.name,
            roles: memberships.roles,
          })
          .from(memberships)
          .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
          .where(
            and(
              eq(memberships.userId, user.userId),
              isNull(memberships.blockedAt),
              // Nor one whose last day has passed.
              beforeItsEnd(),
            ),
          ),
      user.userId,
    )

    const choices: TenantChoice[] = []

    for (const tenant of worksIn) {
      const held = await this.database.forTenant(
        { tenantId: tenant.id, userId: user.userId },
        (tx) => rolesHeld(tx, tenant.id, tenant.roles),
      )
      const sum = this.access.catalogue.sumOf(held)

      choices.push({
        id: tenant.id,
        name: tenant.name,
        roles: tenant.roles,
        roleLabels: held.map((role) => role.label),
        rights: sum.rights,
        secondFactor: sum.secondFactor,
      })
    }

    return choices
  }

  /**
   * Chooses the tenant this session works in.
   *
   * Two things happen, and both have to, which is why they are here and not in
   * a client: the session is stamped with the tenant, and the tenant gets a
   * row saying somebody started working in it. The second is what puts the
   * sign in into that tenant's audit log, because the log is per tenant and
   * an entry without one has nowhere to go.
   *
   * One transaction for both (opengewerk#1377). Written one after the other,
   * a row that failed left the session at work in a tenant whose log never
   * said so, and nobody chose again, since the session had its tenant. Failing
   * now leaves the session where it was, and choosing again does both. So does
   * a log that is not free within `longestWait`, which holds for all the answer
   * waits for together.
   *
   * The membership is checked before either. Writing the tenant first and
   * asking afterwards would tell a tenant that does not exist, which the
   * session cannot be stamped with, from one somebody does not belong to.
   */
  @Post('tenant')
  @RequiresSession()
  async chooseTenant(
    @CurrentUser() user: SignedInUser,
    @Body() body: unknown,
  ): Promise<{ tenantId: TenantId }> {
    const values = pick(body, ['tenantId', 'deviceId', 'stays'] as const)
    const tenantId = typeof values.tenantId === 'string' ? values.tenantId : ''
    const deviceId = typeof values.deviceId === 'string' && values.deviceId ? values.deviceId : null

    if (!isUuid(tenantId)) {
      throw new BadRequestException('tenantId fehlt oder ist keine gültige Kennung.')
    }

    // Anything else would pass for a choice, and move the session.
    if (values.stays !== undefined && typeof values.stays !== 'boolean') {
      throw new BadRequestException('stays ist true oder false.')
    }

    // As PostgreSQL writes it: it is compared with what the session has.
    const chosen = tenantId.toLowerCase() as TenantId

    // A registered device gets the long session, everything else the short
    // one (ADR 0006). The expiry moves with the flag, because the row is what
    // decides: the cookie lives as long as the longest session either way
    // (`session-lifetime.ts`).
    const expiresAt = new Date(
      Date.now() +
        (deviceId ? sessionLifetimes.registeredDevice : sessionLifetimes.ordinary) * 1000,
    )

    const membership = (tx: TenantTransaction) =>
      tx
        .select({ id: memberships.id })
        .from(memberships)
        .where(
          and(
            eq(memberships.tenantId, chosen),
            eq(memberships.userId, user.userId),
            isNull(memberships.blockedAt),
            beforeItsEnd(),
          ),
        )
        .limit(1)

    // The same answer whether the tenant does not exist, this person is not in
    // it, or they are blocked in it. Telling the three apart would turn this
    // route into a way of finding out which tenants are on an instance.
    // Blocking has to be checked here as well as on every request: a session
    // that had chosen no tenant yet survives a block, and this is the route it
    // would use to walk into one.
    const refused = () => new ForbiddenException(this.access.sentences.noAccessToTenant)

    const previous = await this.database
      .forInstanceAndTenant(
        // The reason the log of the tenant records, and with it how the session
        // was signed in, so that a sign in with a passkey shows there (#167).
        'session.start',
        async ({ tx, enter, because }) => {
          // From here on: for a connection this waits like every other request,
          // and holds nothing meanwhile.
          const until = longEnough()

          // The row of the session is held while this waits for the log of the
          // tenant, and whoever takes the credentials of the account back
          // deletes that row: without an end of its own, a log that is busy
          // for minutes kept a lost device signed in for as long.
          await holdToTimeLeft(tx, until)

          if ((await membership(tx)).length === 0) {
            throw refused()
          }

          // The limit counts for each statement: every one that may wait begins
          // with what those before it left (CodeRabbit on #1396).
          await holdToTimeLeft(tx, until)

          // Locked until the choice is written: another request of the same
          // session waits and reads the tenant this one leaves it in, not the one
          // both found (#1047, CodeRabbit).
          const [before] = await tx
            .select({
              activeTenantId: authSessions.activeTenantId,
              signInMethod: authSessions.signInMethod,
            })
            .from(authSessions)
            .where(eq(authSessions.id, user.sessionId))
            .for('update')

          // A page that registers its device stays in the tenant it works in.
          // The session may have moved on in another tab meanwhile, and is not
          // taken back by it.
          if (values.stays === true && before && before.activeTenantId !== chosen) {
            throw new ConflictException(
              'Die Sitzung arbeitet inzwischen in einem anderen Mandanten.',
            )
          }

          // The row decides at the moment it is written, as when a session is
          // renewed (opengewerk#1029): a session that ran out while the request
          // was on its way is not brought back. It points to the tenant, whose
          // row may be held, and has what the wait for the session left.
          await holdToTimeLeft(tx, until)

          const [written] = await tx
            .update(authSessions)
            .set({ activeTenantId: chosen, deviceId, longLived: deviceId !== null, expiresAt })
            .where(
              and(
                eq(authSessions.id, user.sessionId),
                gt(authSessions.expiresAt, sql`clock_timestamp()`),
              ),
            )
            // As text, to the microsecond: when the stretch below begins, and
            // the one before it ends.
            .returning({ id: authSessions.id, at: sql<string>`clock_timestamp()::text` })

          if (written === undefined) {
            return null
          }

          await holdToTimeLeft(tx, until)

          const closing = await this.noteWorkBefore(tx, before, chosen, user, written.at)
          const left = await leftAt(tx, user.sessionId, chosen)

          await enter(chosen, user.userId)
          await holdToTimeLeft(tx, until)
          // Before the stretches, as everybody who closes one takes it
          // (opengewerk#1400). What comes after has what this wait left of the
          // time, not what there was before it, and so on after each of them.
          await holdTenantWrites(tx)
          await holdToTimeLeft(tx, until)

          // Back in a tenant it left while the close of its stretch there
          // failed: that stretch ended when the session left, as its note says,
          // and closes with the choice, before the next one opens
          // (opengewerk#1030). One without a note, from a version before, ends
          // now: nothing else would find it, once the session works there
          // again. The same tenant chosen again, to register the device,
          // leaves the open stretch as it is.
          if (before !== undefined && before.activeTenantId !== chosen) {
            await because('session.switch')
            await tx
              .update(tenantSessions)
              .set({
                endedAt: sql`greatest(${tenantSessions.startedAt}, coalesce(
                  (select min(note.at) from unnest(${sql.param(left)}::timestamptz[]) as note(at)
                    where note.at > ${tenantSessions.startedAt}),
                  ${written.at}::timestamptz))`,
              })
              .where(
                and(
                  eq(tenantSessions.tenantId, chosen),
                  eq(tenantSessions.sessionId, user.sessionId),
                  eq(tenantSessions.userId, user.userId),
                  isNull(tenantSessions.endedAt),
                ),
              )
            await because('session.start')
            await holdToTimeLeft(tx, until)
          }

          const signInMethod = before?.signInMethod ?? 'password'

          // Begun when the session was written and not when the transaction
          // began, which is earlier: the work it leaves ends at that moment, and
          // the log would have both going on at once.
          await tx.insert(tenantSessions).values({
            tenantId: chosen,
            userId: user.userId,
            sessionId: user.sessionId,
            deviceId,
            signInMethod,
            startedAt: sql`${written.at}::timestamptz`,
          })

          // Asked again under the log of the tenant, which a block takes as
          // well: one that came first is seen here, and one that comes after
          // finds this stretch and closes it.
          // No lock on the membership, which others who choose would share
          // ahead of the block: somebody choosing without pause kept their
          // own away.
          await holdToTimeLeft(tx, until)

          if ((await membership(tx)).length === 0) {
            throw refused()
          }

          return { closing, until }
        },
        user.userId,
      )
      .catch(sayBusy)

    if (previous === null) {
      throw new UnauthorizedException('Keine gültige Anmeldung.')
    }

    // The session works in the new tenant from here on, and the person is not
    // kept from it by the log of the one it left, which may be busy.
    await waitAtMost(closeNoted(this.database, previous.closing), previous.until)

    return { tenantId: chosen }
  }

  /**
   * Notes what the session has open where it worked before it chose `chosen`.
   *
   * A switch from one tenant to another (#242) ends the work in the first,
   * which would otherwise stay open in its log until the end of time: the sign
   * out closes only what is open in the tenant chosen last. Where the access
   * there ended meanwhile, the work ended with it (opengewerk#1030). It closes
   * once the choice is written, as a session goes first everywhere else
   * (opengewerk#1031), and one that fails is left to the pass by its note.
   *
   * It ended when the session moved, however long the log of the tenant it
   * moved to made the choice wait after that. And only what began before that:
   * another request of the same session may have gone back meanwhile and opened
   * its stretch there (#1047, the review).
   */
  private noteWorkBefore(
    tx: TenantTransaction,
    before: { readonly activeTenantId: string | null } | undefined,
    chosen: TenantId,
    { sessionId, userId }: SignedInUser,
    switchedAt: string,
  ): Promise<NotedClosing | null> {
    const left = before?.activeTenantId ?? null

    return noteClosing(tx, {
      sessions: left === null || left === chosen ? [] : [{ id: sessionId, userId, tenantId: left }],
      at: switchedAt,
      reason: 'session.switch',
      actor: userId,
      startedBefore: switchedAt,
    })
  }

  /**
   * Changes the name or the address of the account of this session, after
   * the confirmation with the password and the code from the app, and writes
   * it into the log of every tenant the account works in (`changeOwnAccount`).
   * It answers with what the account is called now.
   */
  @Patch('account')
  @RequiresSession()
  async changeAccount(
    @CurrentUser() user: SignedInUser,
    @Body() body: unknown,
  ): Promise<CorrectedAccount> {
    return changeOwnAccount(
      this.database,
      user,
      pick(body, ['name', 'email'] as const),
      this.addressMail(),
    )
  }

  /** The address that waits for its link (opengewerk#754), or null. */
  @Get('account/address')
  @RequiresSession()
  waitingAddress(@CurrentUser() user: SignedInUser): Promise<PendingAddress | null> {
    return pendingAddressOf(this.database, user.userId)
  }

  /**
   * The link once more: to the address that waits, or, where none does, to
   * the address the account has and never confirmed. Nothing changes until
   * the link is opened, so no confirmation with the password is asked.
   */
  @Post('account/address')
  @RequiresSession()
  async sendAddressLink(@CurrentUser() user: SignedInUser): Promise<PendingAddress> {
    const [account] = await this.database.forInstance(
      (tx) =>
        tx
          .select({
            name: authUsers.name,
            email: authUsers.email,
            verified: authUsers.emailVerified,
          })
          .from(authUsers)
          .where(eq(authUsers.id, user.userId))
          .limit(1),
      user.userId,
    )

    if (!account) {
      throw new NotFoundException()
    }

    const waiting = await pendingAddressOf(this.database, user.userId)

    if (waiting === null && account.verified) {
      throw new BadRequestException('Diese Adresse ist schon bestätigt, und keine neue wartet.')
    }

    return requestAddress(
      this.database,
      this.addressMail(),
      { userId: user.userId, name: account.name, email: account.email },
      waiting?.email ?? account.email,
      user.userId,
    )
  }

  /** Takes the address that waits away; the one the account has stays. */
  @Delete('account/address')
  @RequiresSession()
  async discardWaitingAddress(@CurrentUser() user: SignedInUser): Promise<void> {
    await discardAddress(this.database, user.userId, user.userId)
  }

  /** The mails about an address, where the module has a mail context and the words for them. */
  private addressMail(): AddressMail | null {
    return this.mail && this.messages
      ? accountMails(this.database, this.mail, this.messages).addressMail
      : null
  }

  /**
   * The devices the account of this session is signed in on, so that a phone
   * left in a van can be cut off from a desk.
   */
  @Get('devices')
  @RequiresSession()
  async devices(@CurrentUser() user: SignedInUser): Promise<DeviceEntry[]> {
    return this.database.forInstance(async (tx) => {
      const rows = await tx
        .select({
          sessionId: authSessions.id,
          userAgent: authSessions.userAgent,
          deviceId: authSessions.deviceId,
          longLived: authSessions.longLived,
          signedInAt: authSessions.createdAt,
          expiresAt: authSessions.expiresAt,
          ipAddress: authSessions.ipAddress,
        })
        .from(authSessions)
        .where(eq(authSessions.userId, user.userId))

      return rows.map((row) => ({
        ...row,
        ipAddress: row.ipAddress === '' ? null : row.ipAddress,
        current: row.sessionId === user.sessionId,
      }))
    }, user.userId)
  }

  /**
   * Cuts one device off.
   *
   * The session row goes, and every stretch of work it had open in any
   * tenant is closed. The second part is why this is not simply a delete:
   * a tenant session left open would tell a tenant somebody is still working
   * in it, and would do so forever, because the row it pointed at is gone.
   *
   * The row goes first and the stretch closes after, as everywhere a session
   * ends (opengewerk#1031): a delete that fails leaves the session working
   * with its stretch still open, and a close that fails leaves an orphan the
   * sweep closes within the hour, while the route answers that the device is
   * out, as it is. Closed first, a failed delete would leave a session at work
   * that the tenant's log no longer shows.
   */
  @Delete('devices/:sessionId')
  @RequiresSession()
  async revokeDevice(
    @CurrentUser() user: SignedInUser,
    @Param('sessionId') sessionId: string,
  ): Promise<{ revoked: string }> {
    const [revoked] = await this.database.forInstance(
      (tx) =>
        tx
          .delete(authSessions)
          .where(and(eq(authSessions.id, sessionId), eq(authSessions.userId, user.userId)))
          .returning({
            activeTenantId: authSessions.activeTenantId,
            expiresAt: authSessions.expiresAt,
            at: sql<Date | string>`clock_timestamp()`,
          }),
      user.userId,
    )

    if (!revoked) {
      // Somebody else's session, or none. One answer for both, so that this
      // cannot be used to find out which session identifiers exist.
      throw new ForbiddenException('Diese Sitzung gehört nicht zu diesem Konto.')
    }

    // The list shows a device that ran out and the sweep has not taken yet:
    // cut off now, its work ended when it ran out (opengewerk#1030).
    await endStretchesOfTakenOut(
      this.database,
      [
        {
          id: sessionId,
          userId: user.userId,
          tenantId: revoked.activeTenantId,
          expiresAt: revoked.expiresAt,
        },
      ],
      new Date(revoked.at),
      { reason: 'session.revoke', actor: user.userId },
    )

    return { revoked: sessionId }
  }

  /**
   * Signs out, and closes the stretch of work in the tenant.
   *
   * better-auth has a sign out of its own and it is not enough on its own: it
   * knows nothing about tenant sessions, so it would take the session away and
   * leave the tenant's log saying somebody is still at work. This route does
   * both and is the one a client calls. The row goes first and the stretch
   * closes after, for the reason `revokeDevice` gives.
   */
  @Post('sign-out')
  @RequiresSession()
  async signOut(@CurrentUser() user: SignedInUser): Promise<{ signedOut: true }> {
    const [ended] = await this.database.forInstance(
      (tx) =>
        tx
          .delete(authSessions)
          .where(eq(authSessions.id, user.sessionId))
          .returning({
            activeTenantId: authSessions.activeTenantId,
            expiresAt: authSessions.expiresAt,
            at: sql<Date | string>`clock_timestamp()`,
          }),
      user.userId,
    )

    // Alive when the request was let in, run out perhaps by the time its row
    // went: then the work ended when it ran out (#1047).
    if (ended) {
      await endStretchesOfTakenOut(
        this.database,
        [
          {
            id: user.sessionId,
            userId: user.userId,
            tenantId: ended.activeTenantId,
            expiresAt: ended.expiresAt,
          },
        ],
        new Date(ended.at),
        { reason: 'session.end', actor: user.userId },
      )
    }

    return { signedOut: true }
  }
}
