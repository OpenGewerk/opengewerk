import { AsyncLocalStorage } from 'node:async_hooks'

import type { PasskeyEntry, TenantId } from '@opengewerk/platform-domain'
import { eq } from 'drizzle-orm'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Database } from '../database/database.js'
import { newId } from '../database/identifier.js'
import { applicationRole } from '../database/test-database.js'
import { appointOperator } from '../instance/operators.js'
import { memberPasskeys } from '../schema.js'
import { removeAccountData, setBlocked, type StaffEntry } from './administration.js'
import { authenticationPath } from './authentication.js'
import { generationOfAccount, writePassword } from './credentials.js'
import { recordGonePasskeys } from './gone-passkeys.js'
import type { PasskeyOwner, SecondFactorChange } from './notices.js'
import { endOtherSessions, endSessionsFromBefore } from './other-sessions.js'
import {
  recordWithdrawn,
  removalNote,
  removePasskey,
  renamePasskey,
  takeBackPasskey,
} from './passkeys.js'
import {
  cookiesOf,
  joined,
  probeAccess,
  probeAuthenticator,
  type ProbeFoundation,
  probeFoundation,
  waitingForALock,
  whileHeld,
  whileRefusing,
  type ProbeInstance,
  probeInstance,
  probeOrigin as origin,
} from './probe-application.js'
import { removeSecondFactor, secondFactorSessionRequired } from './second-factor.js'
import { endPastLastDayOf, startSessionSweep } from './session-sweep.js'
import { addStaffMember } from './staff.js'
import { currentCode, type TestAuthenticator } from './test-authenticator.js'
import { databaseTime } from './test-time.js'

/**
 * Passkeys, end to end and through HTTP (#167, #248): added only after
 * confirming again, taken only when confirmed on the device, counted as the
 * second factor, listed, renamed and deleted by their own account and nobody
 * else's, and every change of them in the log of every tenant.
 *
 * The browser's half is an authenticator built for the test, from a P-256 key
 * and a few bytes of CBOR, so that what better-auth checks is a real
 * signature over a real challenge and not a stand-in that agrees with
 * anything.
 */

const north = { id: newId<'tenant'>(), name: 'Mandant Nord' }
const south = { id: newId<'tenant'>(), name: 'Mandant Süd' }

const password = 'ein-ordentlich-langes-passwort'

/** In both tenants, without the app: the one who adds most of the passkeys here. */
const worker = { email: 'mitglied@example.de', name: 'Mia Mitglied' }
/** Somebody who leads a tenant, without the app, for whom a passkey is the second factor. */
const leader = { email: 'leitung@example.de', name: 'Lea Ohne-App' }
/** With the app set up, so that confirming again asks for the code. */
const guarded = { email: 'gesichert@example.de', name: 'Gerd Gesichert' }
/** Somebody else, in the other tenant, whose reach ends at their own passkeys. */
const stranger = { email: 'fremd@example.de', name: 'Fritz Fremd' }

let foundation: ProbeFoundation
let admin: Pool
let instance: ProbeInstance
const notices: { owner: PasskeyOwner; passkey: { id: string; name: string } }[] = []
const changes: { owner: PasskeyOwner; change: SecondFactorChange }[] = []
/** Every authenticator a passkey was registered with here, by the id of its key. */
const known = new Map<string, TestAuthenticator>()
/** Set by the test in which the notice cannot be written. */
let noticeFails = false
const userIds = new Map<string, string>()
let guardedTotpUri = ''

function http() {
  return instance.http()
}

/** Signs in with the password and, where the account has one, the code. */
async function signIn(email: string): Promise<string> {
  const answer = await http()
    .post(`${authenticationPath}/sign-in/email`)
    .set('origin', origin)
    .send({ email, password })
    .expect(200)

  const cookies = cookiesOf(answer)

  if ((answer.body as { twoFactorRedirect?: boolean }).twoFactorRedirect !== true) {
    return cookies
  }

  const verified = await http()
    .post(`${authenticationPath}/two-factor/verify-totp`)
    .set('cookie', cookies)
    .set('origin', origin)
    .send({ code: await currentCode(guardedTotpUri) })
    .expect(200)

  return cookiesOf(verified) || cookies
}

function reconfirm(cookies: string, body: Record<string, unknown>) {
  return http()
    .post(`${authenticationPath}/reconfirm`)
    .set('cookie', cookies)
    .set('origin', origin)
    .send(body)
}

/** Asks for options and answers them with the authenticator, as the browser would. */
async function register(
  cookies: string,
  authenticator: TestAuthenticator,
  { name = 'Laptop am Empfang', userVerified = true, extra = {} as Record<string, unknown> } = {},
) {
  known.set(authenticator.id, authenticator)

  const options = await http()
    .get(`${authenticationPath}/passkey/generate-register-options`)
    .set('cookie', cookies)
    .expect(200)
  const challenge = (options.body as { challenge: string }).challenge

  return http()
    .post(`${authenticationPath}/passkey/verify-registration`)
    .set('cookie', joined(cookies, cookiesOf(options)))
    .set('origin', origin)
    .send({ response: authenticator.register(challenge, { userVerified }), name, ...extra })
}

/** Confirms again with the password and adds a passkey, for tests that are about what follows. */
async function addPasskey(email: string, name: string): Promise<TestAuthenticator> {
  const cookies = await sessionToChange(email)
  const authenticator = probeAuthenticator()

  await reconfirm(cookies, { password }).expect(200)
  expect((await register(cookies, authenticator, { name })).status).toBe(200)

  return authenticator
}

/**
 * A session to change the passkeys of an account from, as "Konto" asks for
 * one: with the password while it has none, with one of its passkeys once it
 * has (N6 of the security audit).
 */
async function sessionToChange(email: string): Promise<string> {
  const { rows } = await admin.query<{ credential: string }>(
    `select p.credential_id as credential
       from auth_passkeys p join auth_users u on u.id = p.user_id
      where u.email = $1
      order by p.created_at`,
    [email],
  )

  if (rows.length === 0) {
    return signIn(email)
  }

  const key = rows.map((row) => known.get(row.credential)).find((one) => one !== undefined)

  if (!key) {
    throw new Error(`No passkey of ${email} was registered here to sign in with.`)
  }

  return cookiesOf(await passkeySignIn(key))
}

/** Signs in with a passkey, without a session to start from, and hands back the new one. */
async function passkeySignIn(authenticator: TestAuthenticator, { userVerified = true } = {}) {
  const options = await http()
    .get(`${authenticationPath}/passkey/generate-authenticate-options`)
    .expect(200)
  const challenge = (options.body as { challenge: string }).challenge

  return http()
    .post(`${authenticationPath}/passkey/verify-authentication`)
    .set('cookie', cookiesOf(options))
    .set('origin', origin)
    .send({ response: authenticator.signIn(challenge, { userVerified }) })
}

async function passkeyRows(userId: string): Promise<{ id: string; name: string | null }[]> {
  const { rows } = await admin.query<{ id: string; name: string | null }>(
    'select id, name from auth_passkeys where user_id = $1 order by created_at',
    [userId],
  )

  return rows
}

/** What the log of a tenant says about the passkeys, field by field. */
async function logged(
  tenantId: TenantId,
  field: string,
): Promise<{ new_value: string | null; reason: string | null }[]> {
  const { rows } = await admin.query<{ new_value: string | null; reason: string | null }>(
    `select new_value, reason
       from audit_entries
      where tenant_id = $1 and table_name = 'member_passkeys' and field = $2
      order by sequence`,
    [tenantId, field],
  )

  return rows
}

beforeAll(async () => {
  foundation = await probeFoundation()
  admin = await foundation.kit.connect()
  await foundation.empty()
  await foundation.tenants(admin, [north, south])

  instance = await probeInstance(foundation.kit.applicationDatabaseUrl(), {
    passkeyNotice: (owner, passkey) => {
      if (noticeFails) {
        return Promise.reject(new Error('The outbox is not there.'))
      }

      notices.push({ owner, passkey })

      return Promise.resolve()
    },
    secondFactorNotice: (owner, change) => {
      changes.push({ owner, change })

      return Promise.resolve()
    },
  })

  for (const [person, tenantId, role] of [
    [worker, north.id, 'member'],
    [worker, south.id, 'member'],
    [leader, north.id, 'lead'],
    [guarded, north.id, 'member'],
    [stranger, south.id, 'member'],
  ] as const) {
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      ...person,
      password,
      tenantId,
      roles: [role],
    })

    userIds.set(person.email, userId)
  }

  // The app for the one account that confirms with a code.
  const signedIn = await signIn(guarded.email)
  const started = await http()
    .post(`${authenticationPath}/two-factor/enable`)
    .set('cookie', signedIn)
    .set('origin', origin)
    .send({ password, method: 'totp' })
    .expect(200)

  guardedTotpUri = (started.body as { totpURI: string }).totpURI

  await http()
    .post(`${authenticationPath}/two-factor/verify-totp`)
    .set('cookie', signedIn)
    .set('origin', origin)
    .send({ code: await currentCode(guardedTotpUri) })
    .expect(200)
})

afterAll(async () => {
  await instance.close()
  await foundation.kit.resetSchema(admin)
  await admin.end()
  foundation.remove()
})

describe('the app that shows a code', () => {
  it('lists the account under the name of the application', () => {
    // What somebody reads on their phone, next to the code: the product, as
    // the application names it, and not a name the foundation would have.
    expect(decodeURIComponent(guardedTotpUri)).toContain('Probewerk')
  })
})

describe('adding a passkey', () => {
  it('is refused without confirming again, however young the session', async () => {
    const cookies = await sessionToChange(worker.email)

    const refused = await http()
      .get(`${authenticationPath}/passkey/generate-register-options`)
      .set('cookie', cookies)
      .expect(403)

    expect((refused.body as { message: string }).message).toContain('mit dem Passwort bestätigen')

    // Nor can the second step be sent on its own.
    await http()
      .post(`${authenticationPath}/passkey/verify-registration`)
      .set('cookie', cookies)
      .set('origin', origin)
      .send({ response: probeAuthenticator().register('egal'), name: 'Ohne Bestätigung' })
      .expect(403)
  })

  it('takes the password again, and a wrong one confirms nothing', async () => {
    const cookies = await sessionToChange(worker.email)

    const refused = await reconfirm(cookies, { password: 'falsch-aber-lang-genug' }).expect(401)

    expect((refused.body as { message: string }).message).toBe('Das Passwort stimmt nicht.')

    await http()
      .get(`${authenticationPath}/passkey/generate-register-options`)
      .set('cookie', cookies)
      .expect(403)
  })

  it('works after confirming, and goes into the log of every tenant of the account', async () => {
    const cookies = await sessionToChange(worker.email)
    const userId = userIds.get(worker.email) ?? ''
    const before = notices.length

    await reconfirm(cookies, { password }).expect(200)
    const added = await register(cookies, probeAuthenticator(), { name: '  Laptop am Empfang  ' })

    expect(added.status).toBe(200)
    expect((await passkeyRows(userId)).map((row) => row.name)).toContain('Laptop am Empfang')

    // In both tenants, as an insert with the reason of the route.
    for (const tenantId of [north.id, south.id]) {
      const names = await logged(tenantId, 'name')

      expect(names).toContainEqual({ new_value: 'Laptop am Empfang', reason: 'passkey.add' })
    }

    // Told to the account, once.
    expect(notices.slice(before)).toEqual([
      {
        owner: { id: userId, email: worker.email, name: worker.name },
        passkey: { id: (added.body as { id: string }).id, name: 'Laptop am Empfang' },
      },
    ])

    // And the confirmation is spent: the next passkey needs the password again.
    await http()
      .get(`${authenticationPath}/passkey/generate-register-options`)
      .set('cookie', cookies)
      .expect(403)
  })

  it('refuses a passkey that was not confirmed on the device', async () => {
    const cookies = await sessionToChange(worker.email)
    const userId = userIds.get(worker.email) ?? ''
    const count = (await passkeyRows(userId)).length

    await reconfirm(cookies, { password }).expect(200)
    const refused = await register(cookies, probeAuthenticator(), {
      name: 'Schlüssel ohne PIN',
      userVerified: false,
    })

    // The plugin refuses it itself since better-auth 1.7.18, before the check
    // of our own behind it is asked; the screen words its code.
    expect(refused.status).toBe(400)
    expect((refused.body as { code: string }).code).toBe('FAILED_TO_VERIFY_REGISTRATION')
    expect(await passkeyRows(userId)).toHaveLength(count)
    expect(
      (await logged(north.id, 'name')).some((entry) => entry.new_value === 'Schlüssel ohne PIN'),
    ).toBe(false)
  })

  it('needs a name, and makes no session of its own', async () => {
    const cookies = await sessionToChange(worker.email)

    await reconfirm(cookies, { password }).expect(200)

    const nameless = await register(cookies, probeAuthenticator(), { name: '   ' })

    expect(nameless.status).toBe(400)
    expect((nameless.body as { message: string }).message).toContain('braucht einen Namen')

    const withSession = await register(cookies, probeAuthenticator(), {
      name: 'Mit Sitzung',
      extra: { createSession: true },
    })

    expect(withSession.status).toBe(400)
  })

  it('asks for the code as well where the account has the app', async () => {
    const cookies = await signIn(guarded.email)

    const withoutCode = await reconfirm(cookies, { password }).expect(400)
    expect((withoutCode.body as { message: string }).message).toContain('Code aus der App')

    await reconfirm(cookies, { password, code: '000000' }).expect(401)
    await reconfirm(cookies, { password, code: await currentCode(guardedTotpUri) }).expect(200)

    expect((await register(cookies, probeAuthenticator(), { name: 'Telefon' })).status).toBe(200)
  })

  it('holds the account after ten wrong codes in a row, as a sign in does', async () => {
    const cookies = await signIn(guarded.email)
    const userId = userIds.get(guarded.email) ?? ''

    await admin.query(
      'update auth_two_factors set failed_verification_count = 9 where user_id = $1',
      [userId],
    )

    await reconfirm(cookies, { password, code: '000000' }).expect(401)

    const held = await reconfirm(cookies, { password, code: await currentCode(guardedTotpUri) })

    expect(held.status).toBe(429)

    await admin.query(
      'update auth_two_factors set failed_verification_count = 0, locked_until = null where user_id = $1',
      [userId],
    )
  })

  /**
   * Two registrations sent at once on one session, each with a challenge of
   * its own: one confirmation adds one key, and the second is sent back to
   * the password.
   */
  it('adds one passkey for one confirmation, even when two arrive at once', async () => {
    const cookies = await sessionToChange(worker.email)
    const userId = userIds.get(worker.email) ?? ''
    const count = (await passkeyRows(userId)).length

    await reconfirm(cookies, { password }).expect(200)

    const challenges = await Promise.all(
      [1, 2].map(() =>
        http()
          .get(`${authenticationPath}/passkey/generate-register-options`)
          .set('cookie', cookies)
          .expect(200),
      ),
    )
    const answers = await Promise.all(
      challenges.map((options, index) =>
        http()
          .post(`${authenticationPath}/passkey/verify-registration`)
          .set('cookie', joined(cookies, cookiesOf(options)))
          .set('origin', origin)
          .send({
            response: probeAuthenticator().register(
              (options.body as { challenge: string }).challenge,
            ),
            name: `Gleichzeitig ${String(index + 1)}`,
          }),
      ),
    )

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 403])
    expect(await passkeyRows(userId)).toHaveLength(count + 1)
  })

  it('does not count a missing code as a wrong one, and says the code belongs to it', async () => {
    const cookies = await signIn(guarded.email)
    const userId = userIds.get(guarded.email) ?? ''

    const asked = await reconfirm(cookies, { password, code: '' }).expect(400)

    expect((asked.body as { code: string }).code).toBe('CODE_REQUIRED')

    const { rows } = await admin.query<{ failures: number }>(
      'select coalesce(failed_verification_count, 0) as failures from auth_two_factors where user_id = $1',
      [userId],
    )

    expect(rows).toEqual([{ failures: 0 }])
  })

  /**
   * Wrong codes sent at once count one by one: of five arriving together at
   * the ninth attempt, two get as far as the code and the rest are held.
   */
  it('counts guesses sent at once one by one, and holds the account at ten', async () => {
    const cookies = await signIn(guarded.email)
    const userId = userIds.get(guarded.email) ?? ''

    await admin.query(
      'update auth_two_factors set failed_verification_count = 8 where user_id = $1',
      [userId],
    )

    const answers = await Promise.all(
      [1, 2, 3, 4, 5].map(() => reconfirm(cookies, { password, code: '000000' })),
    )

    expect(answers.map((answer) => answer.status).sort()).toEqual([401, 401, 429, 429, 429])

    const held = await reconfirm(cookies, { password, code: await currentCode(guardedTotpUri) })

    expect(held.status).toBe(429)

    await admin.query(
      'update auth_two_factors set failed_verification_count = 0, locked_until = null where user_id = $1',
      [userId],
    )
  })

  /**
   * The state a race leaves: ten attempts counted and the hold not yet set,
   * because the guess that counted tenth is still checking its code. An
   * attempt behind it is refused, the right code included, or two guesses at
   * the same moment would each get a turn beyond the tenth.
   */
  it('refuses an attempt beyond the tenth, even with the right code', async () => {
    const cookies = await signIn(guarded.email)
    const userId = userIds.get(guarded.email) ?? ''

    await admin.query(
      'update auth_two_factors set failed_verification_count = 10, locked_until = null where user_id = $1',
      [userId],
    )

    const refused = await reconfirm(cookies, { password, code: await currentCode(guardedTotpUri) })

    expect(refused.status).toBe(429)

    await admin.query(
      'update auth_two_factors set failed_verification_count = 0, locked_until = null where user_id = $1',
      [userId],
    )
  })

  /**
   * The same race from the other side: the right code is still being checked
   * when a guess beside it sets the hold. It confirms nothing, and the hold
   * stays. The guess is played by a trigger that sets the hold in the moment
   * the attempt is counted.
   */
  it('confirms nothing when the account is held while the right code is checked', async () => {
    const cookies = await signIn(guarded.email)
    const userId = userIds.get(guarded.email) ?? ''

    await admin.query(`
      create function test_hold_while_checking() returns trigger language plpgsql as $$
      begin
        new.locked_until := now() + interval '15 minutes';
        return new;
      end $$`)
    await admin.query(`
      create trigger test_hold_while_checking
        before update of failed_verification_count on auth_two_factors
        for each row
        when (old.locked_until is null
          and new.failed_verification_count > coalesce(old.failed_verification_count, 0))
        execute function test_hold_while_checking()`)

    try {
      const refused = await reconfirm(cookies, {
        password,
        code: await currentCode(guardedTotpUri),
      })

      expect(refused.status).toBe(429)
    } finally {
      await admin.query('drop trigger test_hold_while_checking on auth_two_factors')
      await admin.query('drop function test_hold_while_checking()')
    }

    await http()
      .get(`${authenticationPath}/passkey/generate-register-options`)
      .set('cookie', cookies)
      .expect(403)

    await admin.query(
      'update auth_two_factors set failed_verification_count = 0, locked_until = null where user_id = $1',
      [userId],
    )
  })

  it('holds for ten minutes and not longer', async () => {
    const cookies = await sessionToChange(worker.email)

    await reconfirm(cookies, { password }).expect(200)
    await admin.query(
      `update auth_sessions set reconfirmed_at = now() - interval '11 minutes'
        where reconfirmed_at is not null`,
    )

    await http()
      .get(`${authenticationPath}/passkey/generate-register-options`)
      .set('cookie', cookies)
      .expect(403)
  })

  /**
   * A passkey nobody can see come is what the log is for, so one that cannot
   * be put there does not stay. The sentence that says so names the tenants,
   * and is the application's.
   */
  it('is taken back when it cannot be written into the log', async () => {
    const cookies = await sessionToChange(worker.email)
    const userId = userIds.get(worker.email) ?? ''
    const count = (await passkeyRows(userId)).length

    await reconfirm(cookies, { password }).expect(200)
    await admin.query(`revoke insert on member_passkeys from "${applicationRole}"`)

    try {
      const failed = await register(cookies, probeAuthenticator(), { name: 'Ohne Protokoll' })

      expect(failed.status).toBe(500)
      expect((failed.body as { message: string }).message).toBe(
        'Der Passkey ließ sich nicht im Protokoll der Mandanten festhalten und ist deshalb ' +
          'nicht angelegt.',
      )
    } finally {
      await admin.query(`grant insert on member_passkeys to "${applicationRole}"`)
    }

    expect(await passkeyRows(userId)).toHaveLength(count)
  })

  /**
   * The notice about a new key is written before the registration answers,
   * and a key nobody could be told of goes again, with what the tenants
   * already wrote down closed as removed.
   */
  it('is taken back when the notice about it cannot be written', async () => {
    const cookies = await sessionToChange(worker.email)
    const userId = userIds.get(worker.email) ?? ''
    const count = (await passkeyRows(userId)).length

    await reconfirm(cookies, { password }).expect(200)
    noticeFails = true

    try {
      const failed = await register(cookies, probeAuthenticator(), { name: 'Ohne Mail' })

      expect(failed.status).toBe(500)
    } finally {
      noticeFails = false
    }

    expect(await passkeyRows(userId)).toHaveLength(count)

    const { rows } = await admin.query<{ tenant_id: string; removed: boolean }>(
      `select tenant_id, removed_at is not null as removed from member_passkeys
        where user_id = $1 and name = 'Ohne Mail' order by tenant_id`,
      [userId],
    )

    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.removed)).toBe(true)
  })
})

describe('signing in with a passkey', () => {
  it('needs no password, and counts as the second factor a leading role must have', async () => {
    const authenticator = await addPasskey(leader.email, 'Telefon der Leitung')

    // With the password alone, whoever leads is stopped, and told both ways out.
    const withPassword = await signIn(leader.email)
    await instance.chooseTenant(withPassword, north.id)

    const stopped = await http().get('/probe/members').set('cookie', withPassword).expect(403)
    const message = (stopped.body as { message: string }).message

    expect(message).toContain('Authenticator-App')
    expect(message).toContain('Passkey')

    // With the passkey, they work.
    const signedIn = await passkeySignIn(authenticator)

    expect(signedIn.status).toBe(200)

    const cookies = cookiesOf(signedIn)
    const session = await http().get(`${authenticationPath}/get-session`).set('cookie', cookies)

    expect((session.body as { session: { signInMethod: string } }).session.signInMethod).toBe(
      'passkey',
    )

    await instance.chooseTenant(cookies, north.id)
    await http().get('/probe/members').set('cookie', cookies).expect(200)

    // The session of the password stays as it was: without the app on the
    // account, a passkey ends no other session (opengewerk-haustechnik#360).
    await http().get('/probe/members').set('cookie', withPassword).expect(403)

    // And the tenant sees it in its log.
    const { rows } = await admin.query<{ new_value: string; reason: string }>(
      `select new_value, reason from audit_entries
        where tenant_id = $1 and table_name = 'tenant_sessions' and field = 'sign_in_method'
          and new_value = 'passkey'`,
      [north.id],
    )

    expect(rows).toEqual([{ new_value: 'passkey', reason: 'session.start' }])

    // The list says when it was last used.
    const listed = await http().get('/auth/passkeys').set('cookie', cookies).expect(200)
    const entry = (listed.body as PasskeyEntry[]).find(
      (passkey) => passkey.name === 'Telefon der Leitung',
    )

    expect(entry?.lastUsedAt).not.toBeNull()
  })

  it('is refused for a passkey not confirmed on the device', async () => {
    const authenticator = await addPasskey(worker.email, 'Sicherheitsschlüssel')

    const refused = await passkeySignIn(authenticator, { userVerified: false })

    // Refused by the plugin itself, see the registration above.
    expect(refused.status).toBe(400)
    expect((refused.body as { code: string }).code).toBe('AUTHENTICATION_FAILED')
    expect(cookiesOf(refused)).not.toContain('session_token')
  })

  it('cannot be claimed by a session that began with the password', async () => {
    const cookies = await signIn(leader.email)

    // Neither the way it began nor the second factor itself
    // (opengewerk-haustechnik#360) is a column a client may write, each tried
    // on its own.
    for (const claimed of [{ signInMethod: 'passkey' }, { secondFactor: true }]) {
      await http()
        .post(`${authenticationPath}/update-session`)
        .set('cookie', cookies)
        .set('origin', origin)
        .send(claimed)
    }

    await instance.chooseTenant(cookies, north.id)
    await http().get('/probe/members').set('cookie', cookies).expect(403)
  })

  /**
   * Setting the app up ends the sessions of the account that have no second
   * factor (opengewerk-haustechnik#360). One that began with a passkey has
   * one, so it stays and keeps working, in the tenant and in the area of the
   * instance, which both ask for it.
   */
  it('keeps its session and its second factor when the app is set up in another', async () => {
    const owner = { email: 'passkey-und-app@example.de', name: 'Pia Passkey' }
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      ...owner,
      password,
      tenantId: north.id,
      roles: ['lead'],
    })

    await appointOperator(instance.database, probeAccess.sentences.instance, userId, owner.email)

    const authenticator = await addPasskey(owner.email, 'Telefon von Pia')
    const cookies = cookiesOf(await passkeySignIn(authenticator))

    // The app, set up in another session of the passkey, as "Konto" does it.
    const elsewhere = cookiesOf(await passkeySignIn(authenticator))
    const started = await http()
      .post(`${authenticationPath}/two-factor/enable`)
      .set('cookie', elsewhere)
      .set('origin', origin)
      .send({ password })
      .expect(200)

    await http()
      .post(`${authenticationPath}/two-factor/verify-totp`)
      .set('cookie', elsewhere)
      .set('origin', origin)
      .send({ code: await currentCode((started.body as { totpURI: string }).totpURI) })
      .expect(200)

    await instance.chooseTenant(cookies, north.id)
    await http().get('/probe/members').set('cookie', cookies).expect(200)
    await http().get('/instance/operators').set('cookie', cookies).expect(200)
  })
})

describe('the passkeys of an account', () => {
  it('are listed for their own account, and nobody else sees them', async () => {
    await addPasskey(worker.email, 'Rechner im Lager')

    const mine = await http()
      .get('/auth/passkeys')
      .set('cookie', await signIn(worker.email))
      .expect(200)

    expect((mine.body as PasskeyEntry[]).map((passkey) => passkey.name)).toContain(
      'Rechner im Lager',
    )

    const theirs = await http()
      .get('/auth/passkeys')
      .set('cookie', await signIn(stranger.email))
      .expect(200)

    expect(theirs.body).toEqual([])
  })

  it('are renamed by their own account and by no other', async () => {
    await addPasskey(worker.email, 'Alter Name')
    const [passkey] = (await passkeyRows(userIds.get(worker.email) ?? '')).filter(
      (row) => row.name === 'Alter Name',
    )
    const id = passkey?.id ?? ''

    await http()
      .patch(`/auth/passkeys/${id}`)
      .set('cookie', await signIn(stranger.email))
      .set('origin', origin)
      .send({ name: 'Übernommen' })
      .expect(404)

    const cookies = await signIn(worker.email)

    await http()
      .patch(`/auth/passkeys/${id}`)
      .set('cookie', cookies)
      .set('origin', origin)
      .send({ name: '' })
      .expect(400)

    await http()
      .patch(`/auth/passkeys/${id}`)
      .set('cookie', cookies)
      .set('origin', origin)
      .send({ name: 'Neuer Name' })
      .expect(200)

    const names = (await passkeyRows(userIds.get(worker.email) ?? '')).map((row) => row.name)

    expect(names).toContain('Neuer Name')
    expect(names).not.toContain('Übernommen')

    for (const tenantId of [north.id, south.id]) {
      expect(await logged(tenantId, 'name')).toContainEqual({
        new_value: 'Neuer Name',
        reason: 'passkey.rename',
      })
    }
  })

  /** One whose transaction for a tenant comes after that of the removal. */
  it('keep the name they had when they went, also where a new one comes late', async () => {
    await addPasskey(worker.email, 'Name bei Abgang')
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === 'Name bei Abgang')
    const id = passkey?.id ?? ''

    await admin.query(
      'update member_passkeys set removed_at = now() where passkey_id = $1 and tenant_id = $2',
      [id, north.id],
    )
    await renamePasskey(instance.database, userId, id, 'Kommt zu spät')

    const { rows } = await admin.query(
      `select name, removed_at is not null as removed from member_passkeys
        where passkey_id = $1 order by tenant_id = $2 desc`,
      [id, north.id],
    )

    expect(rows).toEqual([
      { name: 'Name bei Abgang', removed: true },
      { name: 'Kommt zu spät', removed: false },
    ])

    expect(await removePasskey(instance.database, userId, id, 'none')).not.toBeNull()
  })

  it('are deleted by their own account, and a deleted one signs nobody in', async () => {
    const authenticator = await addPasskey(worker.email, 'Zum Löschen')
    const [passkey] = (await passkeyRows(userIds.get(worker.email) ?? '')).filter(
      (row) => row.name === 'Zum Löschen',
    )
    const id = passkey?.id ?? ''

    // It signs in before.
    expect((await passkeySignIn(authenticator)).status).toBe(200)

    await http()
      .delete(`/auth/passkeys/${id}`)
      .set('cookie', await signIn(stranger.email))
      .set('origin', origin)
      .expect(404)

    await http()
      .delete(`/auth/passkeys/${id}`)
      .set('cookie', await sessionToChange(worker.email))
      .set('origin', origin)
      .expect(200)

    expect((await passkeySignIn(authenticator)).status).toBe(401)

    for (const tenantId of [north.id, south.id]) {
      const removed = await logged(tenantId, 'removed_at')

      expect(removed.some((entry) => entry.reason === 'passkey.remove')).toBe(true)
    }
  })

  /**
   * A session says it carries a second factor, not which key gave it, so
   * one opened with a deleted key would keep the leading role for as long as
   * it is used. With the key every other session of the account ends, and
   * what it had open in a tenant is closed; the one that deletes it goes on.
   */
  it('end every other session of the account, the one the key opened included', async () => {
    const authenticator = await addPasskey(leader.email, 'Geht verloren')
    const [passkey] = (await passkeyRows(userIds.get(leader.email) ?? '')).filter(
      (row) => row.name === 'Geht verloren',
    )
    const opened = cookiesOf(await passkeySignIn(authenticator))

    await instance.chooseTenant(opened, north.id)
    await http().get('/probe/members').set('cookie', opened).expect(200)

    const session = await http().get(`${authenticationPath}/get-session`).set('cookie', opened)
    const openedId = (session.body as { session: { id: string } }).session.id
    const here = await sessionToChange(leader.email)

    await http()
      .delete(`/auth/passkeys/${passkey?.id ?? ''}`)
      .set('cookie', here)
      .set('origin', origin)
      .expect(200)

    await http().get('/probe/members').set('cookie', opened).expect(401)
    await http().get('/auth/passkeys').set('cookie', here).expect(200)

    const { rows } = await admin.query<{ ended: boolean; reason: string | null }>(
      `select t.ended_at is not null as ended,
              (select a.reason
                 from audit_entries a
                where a.table_name = 'tenant_sessions' and a.record_id = t.id
                  and a.field = 'ended_at') as reason
         from tenant_sessions t
        where t.session_id = $1`,
      [openedId],
    )

    expect(rows).toEqual([{ ended: true, reason: 'passkey.remove' }])
  })

  /**
   * Ended after the key, the sessions stayed when that failed, and without the
   * note nobody would tell the tenants later (opengewerk#1377).
   */
  it.each([
    ['the other sessions cannot be ended with it', 'delete', 'auth_sessions'],
    ['it cannot be noted whom to tell', 'insert', 'auth_verifications'],
  ] as const)('keep the key when %s', async (_when, event, table) => {
    const name = `Bleibt noch, ${table}`

    await addPasskey(worker.email, name)
    const userId = userIds.get(worker.email) ?? ''
    const named = async () => (await passkeyRows(userId)).filter((row) => row.name === name)
    const [passkey] = await named()
    const elsewhere = await signIn(worker.email)
    const cookies = await sessionToChange(worker.email)
    const remove = () =>
      http()
        .delete(`/auth/passkeys/${passkey?.id ?? ''}`)
        .set('cookie', cookies)
        .set('origin', origin)

    await whileRefusing(admin, event, table, async () => {
      expect((await remove()).status).toBeGreaterThanOrEqual(400)
    })

    expect(await named()).toHaveLength(1)
    await http().get('/auth/passkeys').set('cookie', elsewhere).expect(200)

    await remove().expect(200)
    expect(await named()).toEqual([])
    await http().get('/auth/passkeys').set('cookie', elsewhere).expect(401)
  })

  /**
   * A tenant is told of a passkey deleted while its log could not be written:
   * the key is gone at once all the same, and what is left to do is done in the
   * name of whoever deleted it (opengewerk#1377). Also where the person came to
   * the tenant after the passkey was added, so that it is not on record there.
   */
  it.each([
    ['by the next pass', async () => expect(await aPass()).toEqual([])],
    [
      'when asked again',
      async (userId: string, passkeyId: string) =>
        expect(await removePasskey(instance.database, userId, passkeyId, 'none')).toEqual({
          id: passkeyId,
        }),
    ],
  ] as const)('stop working at once and reach every tenant %s', async (when, finish) => {
    const authenticator = await addPasskey(worker.email, when)
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === when)
    const passkeyId = passkey?.id ?? ''
    const elsewhere = await signIn(worker.email)
    const cookies = await sessionToChange(worker.email)

    await admin.query('delete from member_passkeys where passkey_id = $1 and tenant_id = $2', [
      passkeyId,
      south.id,
    ])
    await whileRefusing(
      admin,
      'insert',
      'member_passkeys',
      async () => {
        const answer = await http()
          .delete(`/auth/passkeys/${passkeyId}`)
          .set('cookie', cookies)
          .set('origin', origin)

        // Gone, which is what was asked for: the note sees to the rest.
        expect(answer.status).toBe(200)
        expect((await passkeySignIn(authenticator)).status).toBe(401)
        await http().get('/auth/passkeys').set('cookie', elsewhere).expect(401)

        // Still refused, and still to be done after it.
        expect(await aPass()).toHaveLength(1)
      },
      south.id,
    )

    const stranded = userIds.get(stranger.email) ?? ''

    expect(await removePasskey(instance.database, stranded, passkeyId, 'none')).toBeNull()
    expect((await removalOf(passkeyId)).map((entry) => entry.tenantId)).toEqual([north.id])
    expect(await notesLeft()).toBe(1)

    await finish(userId, passkeyId)

    expect(await removalOf(passkeyId)).toEqual([
      { tenantId: north.id, reason: 'passkey.remove', actor: userId },
      { tenantId: south.id, reason: 'passkey.remove', actor: userId },
    ])
    expect(await notesLeft()).toBe(0)

    // The same moment in both, although the one learnt of it later.
    const { rows: moments } = await admin.query(
      'select distinct removed_at from member_passkeys where passkey_id = $1',
      [passkeyId],
    )

    expect(moments).toHaveLength(1)
  })

  it('are on record from the moment they went in a tenant that only hears of them by that (#1403)', async () => {
    await addPasskey(worker.email, 'Nie gehört')
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === 'Nie gehört')
    const passkeyId = passkey?.id ?? ''

    // As one from before the tenants had their passkeys on record.
    await admin.query('delete from member_passkeys where passkey_id = $1', [passkeyId])

    const before = await databaseTime(admin)
    let gone = ''
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      await whileRefusing(admin, 'insert', 'member_passkeys', async () => {
        await removePasskey(instance.database, userId, passkeyId, 'none')
        gone = await databaseTime(admin)
      })
    } finally {
      said.mockRestore()
    }

    // The tenants learn of it later, and of the time it went.
    expect(await aPass()).toEqual([])

    const { rows } = await admin.query(
      `select removed_at = created_at as "sameMoment",
              removed_at between date_trunc('milliseconds', $2::timestamptz) and $3 as "whenItWent"
         from member_passkeys where passkey_id = $1`,
      [passkeyId, before, gone],
    )

    expect(rows).toEqual([
      { sameMoment: true, whenItWent: true },
      { sameMoment: true, whenItWent: true },
    ])
  })

  it('are not removed before they were added when the clock of the server is behind', async () => {
    await addPasskey(worker.email, 'Uhr geht nach')
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === 'Uhr geht nach')
    const passkeyId = passkey?.id ?? ''

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 3_600_000 })

    try {
      await removePasskey(instance.database, userId, passkeyId, 'none')
    } finally {
      vi.useRealTimers()
    }

    const { rows } = await admin.query(
      `select removed_at >= date_trunc('milliseconds', created_at) as "inOrder"
         from member_passkeys where passkey_id = $1`,
      [passkeyId],
    )

    expect(rows).toEqual([{ inOrder: true }, { inOrder: true }])
  })

  it('say nothing to a tenant the account came to after they went', async () => {
    const email = 'danach-dazu@example.de'
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      email,
      name: 'Dora Danach',
      password,
      tenantId: north.id,
      roles: ['member'],
    })

    await addPasskey(email, 'Vorher weg')

    const passkeyId = (await passkeyRows(userId))[0]?.id ?? ''

    await whileRefusing(admin, 'update', 'member_passkeys', () =>
      removePasskey(instance.database, userId, passkeyId, 'none'),
    )
    expect(await notesLeft()).toBe(1)
    await joinTenant(userId, south.id)

    expect(await aPass()).toEqual([])
    expect((await removalOf(passkeyId)).map((entry) => entry.tenantId)).toEqual([north.id])
    expect(await notesLeft()).toBe(0)
  })

  it.each([
    ['the one joined first', north, south],
    ['the one joined last', south, north],
  ])('reach every other tenant while %s cannot be told', async (when, failing, other) => {
    await addPasskey(worker.email, when)
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === when)
    const passkeyId = passkey?.id ?? ''
    const told = async () => (await removalOf(passkeyId)).map((entry) => entry.tenantId)

    await whileRefusing(
      admin,
      'update',
      'member_passkeys',
      async () => {
        expect(await removePasskey(instance.database, userId, passkeyId, 'none')).toEqual({
          id: passkeyId,
        })
        expect(await told()).toEqual([other.id])
        expect(await aPass()).toHaveLength(1)
      },
      failing.id,
    )

    expect(await aPass()).toEqual([])
    expect(await told()).toEqual([north.id, south.id])
    expect(await notesLeft()).toBe(0)
  })

  it('go within seconds while another session waits for the log of a tenant', async () => {
    await addPasskey(worker.email, 'Gerät im Zug')
    const userId = userIds.get(worker.email) ?? ''
    const lost = await sessionToChange(worker.email)
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === 'Gerät im Zug')
    const passkeyId = passkey?.id ?? ''

    // Never released while the two run, as by a log that is busy for minutes.
    await whileHeld(admin, 'insert', 'tenant_sessions', async () => {
      const choosing = http()
        .post('/auth/tenant')
        .set('cookie', lost)
        .set('origin', origin)
        .send({ tenantId: north.id })
        .then((response) => response)

      await waitingForALock(admin, 1)

      expect(await removePasskey(instance.database, userId, passkeyId, 'none')).toEqual({
        id: passkeyId,
      })

      const answer = await choosing

      expect(answer.status).toBe(503)
      expect((answer.body as { message: string }).message).toContain('noch einmal versuchen')
    })

    expect((await passkeyRows(userId)).filter((row) => row.id === passkeyId)).toEqual([])
    await http().get('/auth/devices').set('cookie', lost).expect(401)
  }, 20_000)

  it.each([
    { how: 'by this request', name: 'Protokoll belegt', before: false },
    // Which broke off after the key and left no note.
    { how: 'by a version before', name: 'Protokoll später belegt', before: true },
  ])(
    'are confirmed as gone $how although the log of a tenant is busy',
    async (way) => {
      await addPasskey(worker.email, way.name)
      const userId = userIds.get(worker.email) ?? ''
      const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === way.name)
      const passkeyId = passkey?.id ?? ''
      const elsewhere = await signIn(worker.email)

      if (way.before) {
        await admin.query('delete from auth_passkeys where id = $1', [passkeyId])
      }

      await whileHeld(admin, 'update', 'member_passkeys', async (release) => {
        const asked = Date.now()

        expect(await removePasskey(instance.database, userId, passkeyId, 'none')).toEqual({
          id: passkeyId,
        })
        expect(Date.now() - asked).toBeLessThan(10_000)
        expect(await removalOf(passkeyId)).toEqual([])
        await http().get('/auth/passkeys').set('cookie', elsewhere).expect(401)
        await release()
        // Told all the same, and without the pass.
        await vi.waitFor(async () => {
          expect(await notesLeft()).toBe(0)
        })
      })

      expect((await removalOf(passkeyId)).map((entry) => entry.tenantId)).toEqual([
        north.id,
        south.id,
      ])
    },
    20_000,
  )

  /**
   * One moment for all of it, also where the removal has to look again or finds
   * only what is left of one before (CodeRabbit on #1420). Waited long enough
   * already, so that a way that began to wait anew would show.
   */
  describe('wait no second time for a busy log', () => {
    const gone = async (name: string) => {
      await addPasskey(worker.email, name)
      const userId = userIds.get(worker.email) ?? ''
      const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === name)
      const id = passkey?.id ?? ''

      await admin.query('delete from auth_passkeys where id = $1', [id])

      return {
        id,
        userId,
        remove: () => removePasskey(instance.database, userId, id, 'none', new Date()),
      }
    }

    /** What the account has open in a tenant, and what is noted to be closed for it. */
    const openOf = async (userId: string) => {
      const { rows } = await admin.query<{ stretches: number; notes: number }>(
        `select (select count(*)::int from tenant_sessions
                  where user_id = $1 and ended_at is null) as stretches,
                (select count(*)::int from auth_verifications
                  where id like 'stretches-to-close:%' and value like '%' || $1 || '%') as notes`,
        [userId],
      )

      return rows[0]
    }

    it('when the pass has told the tenants and only sessions are left', async () => {
      const { id, userId, remove } = await gone('Nur noch Sitzungen')
      const cookies = await signIn(worker.email)

      await instance.chooseTenant(cookies, north.id)
      await admin.query(
        `update auth_sessions set created_at = now() - interval '1 hour' where user_id = $1`,
        [userId],
      )
      expect(await aPass()).toEqual([])

      await whileHeld(admin, 'update', 'tenant_sessions', async (release) => {
        const asked = Date.now()

        expect(await remove()).toEqual({ id })
        expect(Date.now() - asked).toBeLessThan(3_000)
        await http().get('/auth/passkeys').set('cookie', cookies).expect(401)
        expect(await openOf(userId)).toEqual({ stretches: 1, notes: 1 })
        await release()
        await vi.waitFor(async () => {
          expect(await openOf(userId)).toEqual({ stretches: 0, notes: 0 })
        })
      })
    }, 20_000)

    it('when another request came first and it looks again', async () => {
      const { id, remove } = await gone('Noch einmal nachgesehen')

      await whileHeld(admin, 'update', 'member_passkeys', async (release) => {
        const reading = await admin.connect()

        try {
          await reading.query('begin; lock table member_passkeys in access exclusive mode')

          const both = Promise.all([remove(), remove()])

          await waitingForALock(admin, 2)

          const asked = Date.now()

          await reading.query('commit')
          expect(await both).toEqual([{ id }, { id }])
          expect(Date.now() - asked).toBeLessThan(3_000)
        } finally {
          // Before the table is cleared up, which would wait for the lock.
          reading.release(true)
        }

        await release()
        await vi.waitFor(async () => {
          expect(await notesLeft()).toBe(0)
        })
      })
    }, 20_000)
  })

  /** The other sessions of the account, by a factor taken away or new recovery codes. */
  it.each([
    {
      how: 'at once',
      end: (userId: string) =>
        endOtherSessions(instance.database, userId, 'none', 'passkey.remove'),
    },
    {
      how: 'after the pass was there',
      end: (userId: string) =>
        endSessionsFromBefore(
          instance.database,
          userId,
          new Date(Date.now() + 60_000),
          'none',
          'passkey.remove',
        ),
    },
  ])(
    'end the sessions $how also while a log is busy',
    async ({ end }) => {
      const userId = userIds.get(worker.email) ?? ''
      const cookies = await signIn(worker.email)
      const open = async () => {
        const { rowCount } = await admin.query(
          'select 1 from tenant_sessions where user_id = $1 and ended_at is null',
          [userId],
        )

        return rowCount
      }

      await admin.query('update auth_sessions set active_tenant_id = $1 where user_id = $2', [
        north.id,
        userId,
      ])
      await admin.query(
        `insert into tenant_sessions (id, tenant_id, user_id, session_id, sign_in_method)
       select $1, $2, user_id, id, 'password' from auth_sessions where user_id = $3 limit 1`,
        [newId<'tenant-session'>(), north.id, userId],
      )

      await whileHeld(admin, 'update', 'tenant_sessions', async (release) => {
        const asked = Date.now()

        await end(userId)
        expect(Date.now() - asked).toBeLessThan(10_000)
        await http().get('/auth/passkeys').set('cookie', cookies).expect(401)
        expect(await open()).toBe(1)
        await release()
        // Closed all the same, and without the pass.
        await vi.waitFor(async () => {
          expect(await open()).toBe(0)
        })
      })
    },
    20_000,
  )

  it('leave the entry of a reset that came before the tenant was told', async () => {
    const email = 'erst-geloescht@example.de'
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      email,
      name: 'Rita Reihenfolge',
      password,
      tenantId: north.id,
      roles: ['member'],
    })

    await joinTenant(userId, south.id)
    await addPasskey(email, 'Erst gelöscht')
    await addPasskey(email, 'Dann zurückgesetzt')

    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === 'Erst gelöscht')
    const passkeyId = passkey?.id ?? ''

    await whileRefusing(
      admin,
      'update',
      'member_passkeys',
      async () => {
        expect(await removePasskey(instance.database, userId, passkeyId, 'none')).toEqual({
          id: passkeyId,
        })
      },
      north.id,
    )
    expect(await removeSecondFactor(instance.database, userId)).not.toBeNull()
    expect(await aPass()).toEqual([])

    expect(
      (await removalOf(passkeyId)).map(({ tenantId, reason }) => ({ tenantId, reason })),
    ).toEqual([
      { tenantId: north.id, reason: 'second-factor.reset' },
      { tenantId: south.id, reason: 'passkey.remove' },
    ])
    expect(await notesLeft()).toBe(0)
  })

  /** As a version before left them, which wrote no note (opengewerk#1377). */
  it('are marked as removed by the pass where a tenant was not told', async () => {
    await addPasskey(worker.email, 'Nicht vermerkt')
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === 'Nicht vermerkt')
    const recorded = async () => {
      const { rows } = await admin.query<{ removed: boolean; reason: string | null }>(
        `select m.removed_at is not null as removed, a.reason
           from member_passkeys m
           left join audit_entries a
             on a.table_name = 'member_passkeys' and a.record_id = m.id and a.field = 'removed_at'
          where m.passkey_id = $1`,
        [passkey?.id ?? ''],
      )

      return rows
    }

    await admin.query('delete from auth_passkeys where id = $1', [passkey?.id ?? ''])

    // Also when the sessions, which come first in a pass, fail in it.
    await admin.query(
      `update auth_sessions set expires_at = now() - interval '1 hour'
        where id = (select id from auth_sessions where user_id = $1 limit 1)`,
      [userId],
    )
    await whileRefusing(admin, 'delete', 'auth_sessions', async () => {
      expect(await aPass()).toHaveLength(1)
    })

    expect(await recorded()).toEqual([
      { removed: true, reason: 'passkey.remove' },
      { removed: true, reason: 'passkey.remove' },
    ])

    // One an account still has stays as it is in every tenant.
    const { rows: kept } = await admin.query<{ marked: boolean }>(
      `select m.removed_at is not null as marked
         from member_passkeys m join auth_passkeys p on p.id = m.passkey_id`,
    )

    expect(kept).not.toEqual([])
    expect(kept.filter((row) => row.marked)).toEqual([])
  })

  it('are marked in every tenant by the pass, also after one of them failed', async () => {
    const userId = userIds.get(worker.email) ?? ''
    const forTenant = instance.database.forTenant.bind(instance.database)

    // Whichever of the two comes first in a pass, it is the one that fails once.
    for (const [index, failing] of [north, south].entries()) {
      const passkeyId = `weg-${String(index)}`

      await admin.query(
        `insert into member_passkeys (tenant_id, user_id, passkey_id, name)
         values ($1, $3, $4, 'Telefon'), ($2, $3, $4, 'Telefon')`,
        [north.id, south.id, userId, passkeyId],
      )

      const refusing = vi
        .spyOn(instance.database, 'forTenant')
        .mockImplementation(((
          identity: Parameters<Database['forTenant']>[0],
          work: Parameters<Database['forTenant']>[1],
        ) =>
          identity.tenantId === failing.id && identity.reason === 'passkey.remove'
            ? Promise.reject(new Error('record failed'))
            : forTenant(identity, work)) as unknown as Database['forTenant'])

      try {
        expect(await aPass()).toEqual([new Error('record failed')])
      } finally {
        refusing.mockRestore()
      }

      const { rows } = await admin.query<{ tenant: string }>(
        `select tenant_id as tenant from member_passkeys
          where passkey_id = $1 and removed_at is not null`,
        [passkeyId],
      )

      expect(rows).toEqual([{ tenant: failing.id === north.id ? south.id : north.id }])
    }

    // The two that failed have their turn in the next.
    expect(await aPass()).toEqual([])

    const { rows: left } = await admin.query(
      `select 1 from member_passkeys where passkey_id in ('weg-0', 'weg-1') and removed_at is null`,
    )

    expect(left).toEqual([])
  })

  it.each([
    ['the pass comes in between', async () => expect(await aPass()).toEqual([])],
    [
      'the same request comes twice',
      async (userId: string, passkeyId: string) =>
        expect(await removePasskey(instance.database, userId, passkeyId, 'none')).toEqual({
          id: passkeyId,
        }),
    ],
  ] as const)('are marked once and by their person when %s', async (when, meanwhile) => {
    await addPasskey(worker.email, when)
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === when)
    const passkeyId = passkey?.id ?? ''
    const forTenant = instance.database.forTenant.bind(instance.database)
    let passed = false
    const between = vi.spyOn(instance.database, 'forTenant').mockImplementation((async (
      identity: Parameters<Database['forTenant']>[0],
      work: Parameters<Database['forTenant']>[1],
    ) => {
      // The key is gone and no tenant knows of it yet.
      if (!passed && identity.reason === 'passkey.remove') {
        passed = true
        await meanwhile(userId, passkeyId)
      }

      return forTenant(identity, work)
    }) as unknown as Database['forTenant'])

    try {
      expect(await removePasskey(instance.database, userId, passkeyId, 'none')).toEqual({
        id: passkeyId,
      })
    } finally {
      between.mockRestore()
    }

    expect(passed).toBe(true)
    expect(await removalOf(passkeyId)).toEqual([
      { tenantId: north.id, reason: 'passkey.remove', actor: userId },
      { tenantId: south.id, reason: 'passkey.remove', actor: userId },
    ])
    expect(await notesLeft()).toBe(0)
  })

  it.each([
    [
      'was faster',
      (userId: string, passkeyId: string) => recordWithdrawn(instance.database, userId, passkeyId),
      1,
    ],
    [
      'has just begun',
      (userId: string, passkeyId: string) =>
        admin.query(
          `insert into auth_verifications (id, identifier, value, expires_at)
           values ($1, $1, $2, now() + interval '1 day')`,
          [
            removalNote(passkeyId),
            JSON.stringify({ userId, name: 'Telefon', tenants: [north.id] }),
          ],
        ),
      0,
    ],
  ] as const)('are left by the pass to a person who %s', async (when, first, entries) => {
    const userId = userIds.get(worker.email) ?? ''
    const passkeyId = `weg, ${when}`

    await admin.query(
      `insert into member_passkeys (tenant_id, user_id, passkey_id, name)
       values ($1, $2, $3, 'Telefon')`,
      [north.id, userId, passkeyId],
    )

    // After the look into the tenant and before the one at the accounts.
    const forInstance = instance.database.forInstance.bind(instance.database)
    const looking = vi.spyOn(instance.database, 'forInstance').mockImplementationOnce((async (
      ...given: Parameters<Database['forInstance']>
    ) => {
      await first(userId, passkeyId)

      return forInstance(...given)
    }) as unknown as Database['forInstance'])

    try {
      expect(await recordGonePasskeys(instance.database, [north.id], 'passkey.remove')).toBe(0)
    } finally {
      looking.mockRestore()
    }

    expect(await removalOf(passkeyId)).toEqual(
      Array.from({ length: entries }, () => ({
        tenantId: north.id,
        reason: 'passkey.remove',
        actor: userId,
      })),
    )
    // The note of the second is not one of a removal here.
    await admin.query('delete from auth_verifications where id = $1', [removalNote(passkeyId)])
  })

  it('are left alone by the pass when added while it looks', async () => {
    const userId = userIds.get(worker.email) ?? ''
    const forTenant = instance.database.forTenant.bind(instance.database)
    const looking = vi.spyOn(instance.database, 'forTenant').mockImplementationOnce((async (
      ...given: Parameters<Database['forTenant']>
    ) => {
      // The account has it and the tenant knows of it before the pass looks there.
      await addPasskey(worker.email, 'Eben erst')

      return forTenant(...given)
    }) as unknown as Database['forTenant'])

    try {
      await recordGonePasskeys(instance.database, [north.id], 'passkey.remove')
    } finally {
      looking.mockRestore()
    }

    const { rows } = await admin.query<{ removed: boolean }>(
      `select removed_at is not null as removed
         from member_passkeys where tenant_id = $1 and user_id = $2 and name = 'Eben erst'`,
      [north.id, userId],
    )

    expect(rows).toEqual([{ removed: false }])
  })

  /**
   * A removal whose record broke off after the key was gone is finished by
   * the same request again, the other sessions ended with it, and only then
   * is the answer "not there".
   */
  it('finish a removal that broke off halfway when asked again', async () => {
    await addPasskey(worker.email, 'Halb gelöscht')
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === 'Halb gelöscht')
    const id = passkey?.id ?? ''
    const elsewhere = await signIn(worker.email)

    // The key went, the tenants did not learn of it, the sessions stayed.
    await admin.query('delete from auth_passkeys where id = $1', [id])

    const cookies = await sessionToChange(worker.email)

    await http()
      .delete(`/auth/passkeys/${id}`)
      .set('cookie', cookies)
      .set('origin', origin)
      .expect(200)
    await http().get('/auth/passkeys').set('cookie', elsewhere).expect(401)

    const { rows } = await admin.query<{ removed: boolean }>(
      'select removed_at is not null as removed from member_passkeys where passkey_id = $1',
      [id],
    )

    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.removed)).toBe(true)

    await http()
      .delete(`/auth/passkeys/${id}`)
      .set('cookie', cookies)
      .set('origin', origin)
      .expect(404)
  })

  /** Both have read by then that the tenants still have it. */
  it('finish such a removal once when asked again twice at the same time', async () => {
    await addPasskey(worker.email, 'Zweimal nachgeholt')
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === 'Zweimal nachgeholt')
    const id = passkey?.id ?? ''
    const again = () => removePasskey(instance.database, userId, id, 'none')
    const reading = await admin.connect()

    await admin.query('delete from auth_passkeys where id = $1', [id])

    try {
      await reading.query('begin; lock table member_passkeys in access exclusive mode')

      const both = Promise.all([again(), again()])

      await waitingForALock(admin, 2)
      await reading.query('commit')
      expect(await both).toEqual([{ id }, { id }])
    } finally {
      reading.release(true)
    }

    expect((await removalOf(id)).map((entry) => entry.tenantId)).toEqual([north.id, south.id])
    expect(await notesLeft()).toBe(0)
  })

  it('end what is left from before once when asked twice at the same time', async () => {
    const userId = userIds.get(worker.email) ?? ''
    const before = await signIn(worker.email)
    const counted = async () => {
      const { rows } = await admin.query<{ generation: number }>(
        'select credential_generation::int as generation from auth_users where id = $1',
        [userId],
      )

      return rows[0]?.generation ?? 0
    }
    const generation = await counted()
    const end = () =>
      endSessionsFromBefore(
        instance.database,
        userId,
        new Date(Date.now() + 60_000),
        'none',
        'passkey.remove',
      )
    const holding = await admin.connect()

    try {
      await holding.query('begin')
      await holding.query('select 1 from auth_users where id = $1 for update', [userId])

      const both = Promise.all([end(), end()])

      await waitingForALock(admin, 2)
      await holding.query('commit')
      expect((await both).sort()).toEqual([false, true])
    } finally {
      holding.release(true)
    }

    expect(await counted()).toBe(generation + 1)
    await http().get('/auth/passkeys').set('cookie', before).expect(401)
  })

  /** It has read that the tenants still have it, and then takes its time (CodeRabbit). */
  it.each([
    {
      by: 'another request',
      name: 'Zweite kommt zu spät',
      finish: async (userId: string, id: string) => {
        expect(await removePasskey(instance.database, userId, id, 'none')).toEqual({ id })
      },
    },
    {
      by: 'the pass',
      name: 'Lauf kommt dazwischen',
      finish: async () => {
        expect(await aPass()).toEqual([])
      },
    },
    // Then its entry is all there is to find, from after the sign in (the review).
    {
      by: 'the pass before it read them',
      name: 'Lauf kommt vorher',
      first: true,
      finish: async () => {
        expect(await aPass()).toEqual([])
      },
    },
  ])('end no session signed in after such a removal was finished by $by', async (way) => {
    await addPasskey(worker.email, way.name)
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === way.name)
    const id = passkey?.id ?? ''
    const forTenant = instance.database.forTenant.bind(instance.database)
    const asked = vi.spyOn(instance.database, 'forTenant')
    let after = ''
    let reads = 0

    await admin.query('delete from auth_passkeys where id = $1', [id])

    const overtake = async () => {
      asked.mockRestore()

      if (way.first) {
        after = await signIn(worker.email)
      }

      await way.finish(userId, id)

      if (!way.first) {
        after = await signIn(worker.email)
      }
    }

    // Once both tenants have answered the slow one, the other does it all.
    asked.mockImplementation(async (...of: Parameters<typeof forTenant>) => {
      if (way.first) {
        await overtake()
      }

      const answer = await forTenant(...of)

      reads += 1

      if (reads === 2 && !way.first) {
        await overtake()
      }

      return answer as never
    })

    try {
      expect(await removePasskey(instance.database, userId, id, 'none')).toEqual({ id })
    } finally {
      asked.mockRestore()
    }

    expect(after).not.toBe('')
    await http().get('/auth/passkeys').set('cookie', after).expect(200)
  })

  /** The device it was done from signed in before the key went (CodeRabbit). */
  it.each([
    { where: 'every tenant had it', name: 'Fertig gelöscht', erased: false },
    // Which names nobody in the log, as the pass (the review).
    { where: 'a tenant had removed the data before', name: 'Dort schon weg', erased: true },
  ])('end no session when one that is through is asked for again, $where', async (way) => {
    await addPasskey(worker.email, way.name)
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === way.name)
    const id = passkey?.id ?? ''
    const done = await sessionToChange(worker.email)

    if (way.erased) {
      await instance.database.forTenant({ tenantId: north.id, reason: 'privacy.erase' }, (tx) =>
        tx
          .update(memberPasskeys)
          .set({ removedAt: new Date() })
          .where(eq(memberPasskeys.passkeyId, id)),
      )
    }

    const removeFrom = (cookies: string) =>
      http().delete(`/auth/passkeys/${id}`).set('cookie', cookies).set('origin', origin)

    await removeFrom(done).expect(200)
    expect(await notesLeft()).toBe(0)
    await removeFrom(await sessionToChange(worker.email)).expect(404)
    expect(await aPass()).toEqual([])
    await removeFrom(await sessionToChange(worker.email)).expect(404)

    await http().get('/auth/passkeys').set('cookie', done).expect(200)
  })

  /** The pass closes the tenants, and has nobody to ask which session stays. */
  it('finish such a removal when asked again after the pass was there', async () => {
    await addPasskey(worker.email, 'Lauf war schneller')
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === 'Lauf war schneller')
    const id = passkey?.id ?? ''
    const before = await signIn(worker.email)
    const colleague = await signIn(leader.email)
    const cookies = await sessionToChange(worker.email)
    const again = () =>
      http().delete(`/auth/passkeys/${id}`).set('cookie', cookies).set('origin', origin)

    // One tenant had removed the data of the access before, while the account
    // still had the key: what was signed in since may have come in with it.
    await admin.query(
      `update member_passkeys set removed_at = now() - interval '1 hour'
        where passkey_id = $1 and tenant_id = $2`,
      [id, south.id],
    )
    await admin.query('delete from auth_passkeys where id = $1', [id])

    // Whether the clock of the server is ahead or behind, for it is that of the
    // database that says when the pass came by.
    const between = await withTheClockOff(60_000, () => signIn(worker.email))

    expect(await aPass()).toEqual([])
    expect(await removalOf(id)).toHaveLength(2)

    const after = await withTheClockOff(-60_000, () => signIn(worker.email))

    // Somebody else learns nothing by asking, also in the tenant the pass told,
    // and ends nothing.
    const other = userIds.get(leader.email) ?? ''

    expect(await removePasskey(instance.database, other, id, 'none')).toBeNull()
    await http().get('/auth/passkeys').set('cookie', colleague).expect(200)
    await http().get('/auth/passkeys').set('cookie', before).expect(200)

    await again().expect(200)
    await http().get('/auth/passkeys').set('cookie', before).expect(401)
    // When the key went is not known, only when the pass came by.
    await http().get('/auth/passkeys').set('cookie', between).expect(401)
    // Signed in without the passkey, which was gone by then.
    await http().get('/auth/passkeys').set('cookie', after).expect(200)
    await again().expect(404)
    await http().get('/auth/passkeys').set('cookie', after).expect(200)
  })

  it.each([
    { and: 'the last was told', name: 'Süd kommt später', told: true },
    { and: 'the last still has it', name: 'Süd kommt nicht', told: false },
  ])('count as gone from the first tenant the pass told, when $and', async (way) => {
    await addPasskey(worker.email, way.name)
    const userId = userIds.get(worker.email) ?? ''
    const [passkey] = (await passkeyRows(userId)).filter((row) => row.name === way.name)
    const id = passkey?.id ?? ''
    const before = await signIn(worker.email)

    await admin.query('delete from auth_passkeys where id = $1', [id])
    await whileRefusing(
      admin,
      'update',
      'member_passkeys',
      async () => {
        expect(await aPass()).toHaveLength(1)
      },
      south.id,
    )

    const same = await signIn(worker.email)

    // Within the millisecond of that, so perhaps before it.
    await admin.query(
      `update auth_sessions
          set created_at = (select date_trunc('milliseconds', removed_at) from member_passkeys
                             where passkey_id = $2 and tenant_id = $3)
        where id = (select id from auth_sessions where user_id = $1
                     order by created_at desc limit 1)`,
      [userId, id, north.id],
    )

    const between = await signIn(worker.email)

    if (way.told) {
      expect(await aPass()).toEqual([])
    }

    expect(await removePasskey(instance.database, userId, id, 'none')).toEqual({ id })
    await http().get('/auth/passkeys').set('cookie', before).expect(401)
    await http().get('/auth/passkeys').set('cookie', same).expect(401)
    await http().get('/auth/passkeys').set('cookie', between).expect(200)
  })

  it('leave the password to sign in with when the last one is gone', async () => {
    const cookies = await sessionToChange(worker.email)
    const listed = await http().get('/auth/passkeys').set('cookie', cookies).expect(200)

    for (const passkey of listed.body as PasskeyEntry[]) {
      await http()
        .delete(`/auth/passkeys/${passkey.id}`)
        .set('cookie', cookies)
        .set('origin', origin)
        .expect(200)
    }

    expect(await passkeyRows(userIds.get(worker.email) ?? '')).toEqual([])

    await signIn(worker.email)
  })

  it('cannot be reached through the routes of the plugin, which are off', async () => {
    const cookies = await signIn(worker.email)

    await http()
      .get(`${authenticationPath}/passkey/list-user-passkeys`)
      .set('cookie', cookies)
      .expect(404)

    for (const path of ['/passkey/update-passkey', '/passkey/delete-passkey']) {
      await http()
        .post(`${authenticationPath}${path}`)
        .set('cookie', cookies)
        .set('origin', origin)
        .send({ id: 'egal', name: 'egal' })
        .expect(404)
    }

    // The list of sessions with their tokens is off as well.
    await http().get(`${authenticationPath}/list-sessions`).set('cookie', cookies).expect(404)
  })
})

/**
 * A second factor guards the second factor (N6 of the security audit). On an
 * account whose second factor is a passkey, a session of the password alone
 * sets up no app, confirms nothing and deletes no passkey, which were each a
 * way past that passkey to what a leading role and the area of the instance
 * may do. Setting up the app goes into the log of every tenant, and the
 * account is told.
 */
describe('a second factor', () => {
  it('is changed only from a session that carries it, where the account has one', async () => {
    const owner = { email: 'nur-passkey@example.de', name: 'Nora Nur-Passkey' }
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      ...owner,
      password,
      tenantId: north.id,
      roles: ['lead'],
    })

    await appointOperator(instance.database, probeAccess.sentences.instance, userId, owner.email)

    const authenticator = await addPasskey(owner.email, 'Telefon von Nora')
    const [passkey] = await passkeyRows(userId)
    const withPassword = await signIn(owner.email)
    const attempts = [
      () =>
        http()
          .post(`${authenticationPath}/two-factor/enable`)
          .set('cookie', withPassword)
          .set('origin', origin)
          .send({ password }),
      () => reconfirm(withPassword, { password }),
      () =>
        http()
          .delete(`/auth/passkeys/${passkey?.id ?? ''}`)
          .set('cookie', withPassword)
          .set('origin', origin),
    ]

    for (const attempt of attempts) {
      const refused = await attempt()

      expect(refused.status).toBe(403)
      expect((refused.body as { message: string }).message).toBe(secondFactorSessionRequired)
    }

    const { rows: apps } = await admin.query('select 1 from auth_two_factors where user_id = $1', [
      userId,
    ])

    expect(apps).toEqual([])
    expect(await passkeyRows(userId)).toHaveLength(1)

    // With the passkey, the same steps go through.
    const cookies = cookiesOf(await passkeySignIn(authenticator))

    await reconfirm(cookies, { password }).expect(200)

    const started = await http()
      .post(`${authenticationPath}/two-factor/enable`)
      .set('cookie', cookies)
      .set('origin', origin)
      .send({ password })
      .expect(200)
    const confirmed = await http()
      .post(`${authenticationPath}/two-factor/verify-totp`)
      .set('cookie', cookies)
      .set('origin', origin)
      .send({ code: await currentCode((started.body as { totpURI: string }).totpURI) })
      .expect(200)
    const replaced = cookiesOf(confirmed) || cookies

    await instance.chooseTenant(replaced, north.id)
    await http().get('/probe/members').set('cookie', replaced).expect(200)
  })

  it('goes into the log of every tenant and is told to the account when the app is set up, and not at a sign in with it', async () => {
    const owner = { email: 'neue-app@example.de', name: 'Anton App' }
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      ...owner,
      password,
      tenantId: north.id,
      roles: ['member'],
    })

    await joinTenant(userId, south.id)

    // No second factor yet: the password sets the app up, as before.
    const cookies = await signIn(owner.email)
    const started = await http()
      .post(`${authenticationPath}/two-factor/enable`)
      .set('cookie', cookies)
      .set('origin', origin)
      .send({ password })
      .expect(200)
    const totpUri = (started.body as { totpURI: string }).totpURI

    await http()
      .post(`${authenticationPath}/two-factor/verify-totp`)
      .set('cookie', cookies)
      .set('origin', origin)
      .send({ code: await currentCode(totpUri) })
      .expect(200)

    expect(changes.filter((one) => one.owner.email === owner.email)).toEqual([
      { owner: { id: userId, email: owner.email, name: owner.name }, change: 'app' },
    ])
    expect(await changesLogged(userId)).toEqual([
      { tenantId: north.id, reason: 'second-factor.app' },
      { tenantId: south.id, reason: 'second-factor.app' },
    ])

    // A sign in with the code is no new app.
    const answer = await http()
      .post(`${authenticationPath}/sign-in/email`)
      .set('origin', origin)
      .send({ email: owner.email, password })
      .expect(200)

    await http()
      .post(`${authenticationPath}/two-factor/verify-totp`)
      .set('cookie', cookiesOf(answer))
      .set('origin', origin)
      .send({ code: await currentCode(totpUri) })
      .expect(200)

    expect(changes.filter((one) => one.owner.email === owner.email)).toHaveLength(1)
    expect(await changesLogged(userId)).toHaveLength(2)
  })
})

/**
 * The way back for whoever has lost the only second factor (N6 of the
 * security audit): whoever leads the tenant takes the app and every passkey
 * away, for an account that works there and nowhere else.
 */
describe('taking a second factor away', () => {
  /**
   * The stretch of the person at work ends in the name of whoever reset the
   * second factor, with the reason of the reset (opengewerk#1048), as the
   * change of the factor itself says.
   */
  it('ends the stretch of the person at work in the name of whoever reset it', async () => {
    const working = { email: 'zuruecksetzen@example.de', name: 'Rita Rücksetzen' }
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      ...working,
      password,
      tenantId: north.id,
      roles: ['member'],
    })
    const authenticator = await addPasskey(working.email, 'Telefon')
    const theirs = cookiesOf(await passkeySignIn(authenticator))
    const lead = await sessionToChange(leader.email)

    await instance.chooseTenant(theirs, north.id)
    await instance.chooseTenant(lead, north.id)
    await http()
      .delete(`/staff/${userId}/second-factor`)
      .set('cookie', lead)
      .set('origin', origin)
      .expect(200)

    const { rows } = await admin.query<{ actor: string | null; reason: string | null }>(
      `select a.user_id as actor, a.reason from tenant_sessions t
         join audit_entries a
           on a.table_name = 'tenant_sessions' and a.record_id = t.id and a.field = 'ended_at'
        where t.user_id = $1 and t.tenant_id = $2`,
      [userId, north.id],
    )

    expect(rows).toEqual([{ actor: userIds.get(leader.email), reason: 'second-factor.reset' }])
  })

  it('leaves the account its password, signs it out everywhere and says so in the log', async () => {
    const lost = { email: 'verloren@example.de', name: 'Lisa Verloren' }
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      ...lost,
      password,
      tenantId: north.id,
      roles: ['member'],
    })
    const authenticator = await addPasskey(lost.email, 'Telefon, verloren')
    const [passkey] = await passkeyRows(userId)
    const theirs = cookiesOf(await passkeySignIn(authenticator))
    const lead = await sessionToChange(leader.email)

    await instance.chooseTenant(lead, north.id)

    // The list says that there is one to take, and afterwards that there is none.
    const listed = async () =>
      ((await http().get('/staff').set('cookie', lead).expect(200)).body as StaffEntry[]).find(
        (entry) => entry.userId === userId,
      )?.hasPasskey

    expect(await listed()).toBe(true)

    const answer = await http()
      .delete(`/staff/${userId}/second-factor`)
      .set('cookie', lead)
      .set('origin', origin)
      .expect(200)

    expect(answer.body).toEqual({ userId, reset: true })
    expect(await listed()).toBe(false)
    expect(await passkeyRows(userId)).toEqual([])
    expect((await passkeySignIn(authenticator)).status).toBe(401)
    await http().get('/auth/passkeys').set('cookie', theirs).expect(401)

    const { rows: removed } = await admin.query<{ removed: boolean }>(
      'select removed_at is not null as removed from member_passkeys where passkey_id = $1',
      [passkey?.id ?? ''],
    )

    expect(removed).toEqual([{ removed: true }])
    expect(await changesLogged(userId)).toEqual([
      { tenantId: north.id, reason: 'second-factor.reset' },
    ])
    expect(await actorsOfReset(userId)).toEqual([userIds.get(leader.email)])

    // The password signs in, and sets a new second factor up.
    const again = await signIn(lost.email)

    await http()
      .post(`${authenticationPath}/two-factor/enable`)
      .set('cookie', again)
      .set('origin', origin)
      .send({ password })
      .expect(200)

    // Nothing left to take: said, and not written down a second time.
    await admin.query('delete from auth_two_factors where user_id = $1', [userId])

    const nothing = await http()
      .delete(`/staff/${userId}/second-factor`)
      .set('cookie', lead)
      .set('origin', origin)
      .expect(200)

    expect(nothing.body).toEqual({ userId, reset: false })
    expect(await changesLogged(userId)).toHaveLength(1)
  })

  /** Somebody who works in the north alone, with a passkey, signed in with it. */
  async function withAPasskey(email: string) {
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      email,
      name: 'Rolf Rest',
      password,
      tenantId: north.id,
      roles: ['member'],
    })
    const theirs = cookiesOf(await passkeySignIn(await addPasskey(email, 'Telefon')))
    const lead = await sessionToChange(leader.email)

    await instance.chooseTenant(lead, north.id)

    const reset = () =>
      http().delete(`/staff/${userId}/second-factor`).set('cookie', lead).set('origin', origin)
    // How the tenant has the passkey on record, and what the log says of its end.
    const recorded = async () => {
      const { rows } = await admin.query<{
        removed: boolean
        reason: string | null
        actor: string | null
      }>(
        `select m.removed_at is not null as removed, a.reason, a.user_id as actor
           from member_passkeys m
           left join audit_entries a
             on a.table_name = 'member_passkeys' and a.record_id = m.id and a.field = 'removed_at'
          where m.user_id = $1`,
        [userId],
      )

      return rows
    }

    return { userId, theirs, reset, recorded }
  }

  /**
   * One transaction for all of it (opengewerk#1377). Step by step, a failure
   * left the rest for good: the page offers the reset only while there is a
   * factor, and the person was never told.
   */
  it.each([
    ['the sessions cannot be ended', 'delete', 'auth_sessions'],
    ['the log cannot take it down', 'insert', 'second_factor_changes'],
    ['the passkey cannot be marked as removed', 'update', 'member_passkeys'],
  ] as const)(
    'changes nothing when %s, and does all of it when asked again',
    async (_when, event, table) => {
      const { userId, theirs, reset, recorded } = await withAPasskey(`ganz-${table}@example.de`)

      await whileRefusing(admin, event, table, async () => {
        expect((await reset()).status).toBeGreaterThanOrEqual(400)
      })

      expect(await passkeyRows(userId)).toHaveLength(1)
      expect(await changesLogged(userId)).toEqual([])
      expect(await recorded()).toEqual([{ removed: false, reason: null, actor: null }])
      await http().get('/auth/passkeys').set('cookie', theirs).expect(200)

      expect((await reset().expect(200)).body).toEqual({ userId, reset: true })
      expect(await passkeyRows(userId)).toEqual([])
      expect(await changesLogged(userId)).toHaveLength(1)
      expect(await recorded()).toEqual([
        { removed: true, reason: 'second-factor.reset', actor: userIds.get(leader.email) },
      ])
      await http().get('/auth/passkeys').set('cookie', theirs).expect(401)
    },
  )

  /** Somebody with a passkey who works in both tenants, in the first one longer. */
  async function atWorkInBoth(email: string, first: TenantId): Promise<string> {
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      email,
      name: 'Bea Beide',
      password,
      tenantId: first,
      roles: ['member'],
    })

    await joinTenant(userId, first === north.id ? south.id : north.id)
    await addPasskey(email, 'Telefon')

    return userId
  }

  /** In how many tenants the passkeys of an account are on record, and as removed. */
  async function onRecord(userId: string): Promise<{ tenants: number; removed: number }> {
    const { rows } = await admin.query<{ tenants: number; removed: number }>(
      `select count(*)::int as tenants, count(removed_at)::int as removed
         from member_passkeys where user_id = $1`,
      [userId],
    )

    return rows[0] ?? { tenants: 0, removed: 0 }
  }

  it('is in the log of every tenant of the account, or in none', async () => {
    const userId = await atWorkInBoth('beide-ganz@example.de', north.id)

    // Whichever of the two has its turn last, the other keeps nothing of it.
    for (const tenant of [north, south]) {
      await whileRefusing(
        admin,
        'update',
        'member_passkeys',
        () => expect(removeSecondFactor(instance.database, userId)).rejects.toThrow(),
        tenant.id,
      )

      expect(await passkeyRows(userId)).toHaveLength(1)
      expect(await changesLogged(userId)).toEqual([])
      expect(await onRecord(userId)).toEqual({ tenants: 2, removed: 0 })
    }

    expect(await removeSecondFactor(instance.database, userId)).not.toBeNull()
    expect(await passkeyRows(userId)).toEqual([])
    expect(await changesLogged(userId)).toEqual([
      { tenantId: north.id, reason: 'second-factor.reset' },
      { tenantId: south.id, reason: 'second-factor.reset' },
    ])
    expect(await onRecord(userId)).toEqual({ tenants: 2, removed: 2 })

    for (const tenant of [north, south]) {
      const { rows } = await admin.query<{ broken: string | null }>(
        'select broken_at as broken from verify_audit_chain($1)',
        [tenant.id],
      )

      expect(rows).toEqual([{ broken: null }])
    }
  })

  /**
   * The session was looked at before, and the row of the passkey is written
   * after everything the account had is gone (opengewerk#1399).
   */
  it.each([
    [
      'the second factor is reset',
      (userId: string) => removeSecondFactor(instance.database, userId),
    ],
    [
      'the password is replaced',
      (userId: string) => writePassword(instance.database, userId, 'neuer-hash', undefined),
    ],
  ] as const)('leaves no passkey behind that is stored while %s', async (when, revoke) => {
    const email = `spaet-${String(when.length)}@example.de`
    const { userId } = await withAPasskey(email)
    const cookies = await sessionToChange(email)
    const late = probeAuthenticator()

    await reconfirm(cookies, { password }).expect(200)
    await whileHeld(admin, 'insert', 'auth_passkeys', async (release) => {
      const registering = register(cookies, late, { name: 'Zu spät' })

      await waitingForALock(admin, 1)
      await revoke(userId)
      await release()

      expect((await registering).status).toBe(401)
    })

    expect((await passkeyRows(userId)).filter((row) => row.name === 'Zu spät')).toEqual([])
    expect((await passkeySignIn(late)).status).toBe(401)
  })

  it('leaves no passkey behind that is stored just before a reset is through', async () => {
    const { userId } = await withAPasskey('knapp@example.de')
    const cookies = await sessionToChange('knapp@example.de')
    const late = probeAuthenticator()

    await reconfirm(cookies, { password }).expect(200)
    await whileHeld(admin, 'insert', 'auth_passkeys', async (release) => {
      const registering = register(cookies, late, { name: 'Knapp' })

      await waitingForALock(admin, 1)

      // The reset takes every passkey it sees and is not through yet, so that
      // the session looks as if it still stood when this one is stored.
      const holding = await admin.connect()

      try {
        await holding.query('begin')
        await holding.query('select 1 from member_passkeys where user_id = $1 for update', [userId])

        const resetting = removeSecondFactor(instance.database, userId)

        await waitingForALock(admin, 2)
        await release()
        await waitingForALock(admin, 2, 'transactionid')
        await holding.query('commit')

        expect(await resetting).not.toBeNull()
        expect((await registering).status).toBe(401)
      } finally {
        await holding.query('rollback')
        holding.release()
      }
    })

    expect(await passkeyRows(userId)).toEqual([])
    expect((await passkeySignIn(late)).status).toBe(401)
  })

  /** How many sessions of the account began with a passkey. */
  async function openedWithAPasskey(userId: string): Promise<number> {
    const { rows } = await admin.query(
      `select 1 from auth_sessions where user_id = $1 and sign_in_method = 'passkey'`,
      [userId],
    )

    return rows.length
  }

  it('leaves no session behind that signed in with such a passkey before it went', async () => {
    const { userId } = await withAPasskey('schnell@example.de')
    const cookies = await sessionToChange('schnell@example.de')
    const late = probeAuthenticator()

    await reconfirm(cookies, { password }).expect(200)
    await whileHeld(admin, 'insert', 'auth_passkeys', async (store) => {
      await whileHeld(admin, 'delete', 'auth_passkeys', async (takeBack) => {
        const registering = register(cookies, late, { name: 'Zu spät' })

        await waitingForALock(admin, 1)
        await writePassword(instance.database, userId, 'neuer-hash', undefined)
        await store()
        // Stored, and on its way out again: in this moment it still signs in.
        await waitingForALock(admin, 1, 'advisory')

        const signingIn = passkeySignIn(late)

        await waitingForALock(admin, 2)
        await takeBack()

        expect((await registering).status).toBe(401)
        await signingIn
      })
    })

    expect((await passkeyRows(userId)).filter((row) => row.name === 'Zu spät')).toEqual([])
    expect(await openedWithAPasskey(userId)).toBe(0)
  })

  it('ends such a session as well where the passkey goes since nobody could be told of it', async () => {
    const { userId } = await withAPasskey('stumm@example.de')
    const cookies = await sessionToChange('stumm@example.de')
    const late = probeAuthenticator()

    await reconfirm(cookies, { password }).expect(200)
    noticeFails = true

    try {
      await whileHeld(admin, 'delete', 'auth_passkeys', async (takeBack) => {
        const registering = register(cookies, late, { name: 'Ohne Mail' })

        await waitingForALock(admin, 1, 'advisory')

        const signingIn = passkeySignIn(late)

        await waitingForALock(admin, 2)
        await takeBack()

        expect((await registering).status).toBe(500)
        await signingIn
      })
    } finally {
      noticeFails = false
    }

    // Whoever asked for it stays signed in, as when one is removed, and nobody else.
    expect(await openedWithAPasskey(userId)).toBe(1)
    await http().get('/auth/passkeys').set('cookie', cookies).expect(200)
  })

  it('leaves no passkey behind where nobody could say whether its session still stands', async () => {
    const { userId } = await withAPasskey('abgebrochen@example.de')
    const cookies = await sessionToChange('abgebrochen@example.de')
    const late = probeAuthenticator()

    await reconfirm(cookies, { password }).expect(200)

    const holding = await admin.connect()

    try {
      await holding.query('begin')
      await holding.query('select 1 from auth_users where id = $1 for no key update', [userId])

      const registering = register(cookies, late, { name: 'Ungefragt' })

      await waitingForALock(admin, 1)
      await admin.query(
        `select pg_cancel_backend(pid) from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
      )
      // Gone while the account is still held: that waits for nobody.
      await vi.waitFor(async () => {
        expect((await passkeyRows(userId)).map((row) => row.name)).toEqual(['Telefon'])
      })
      await holding.query('commit')

      expect((await registering).status).toBe(500)
    } finally {
      await holding.query('rollback')
      holding.release()
    }

    expect((await passkeySignIn(late)).status).toBe(401)
  })

  it('keeps no session for such a passkey whose own credentials were taken back', async () => {
    const { userId } = await withAPasskey('veraltet@example.de')
    const sessions = async () =>
      (
        await admin.query<{ id: string; method: string }>(
          'select id, sign_in_method as method from auth_sessions where user_id = $1',
          [userId],
        )
      ).rows
    const before = await sessions()

    expect(before.map((row) => row.method).sort()).toEqual(['passkey', 'password'])

    // Counted up and the sessions not gone yet: they must not get the new count.
    await admin.query(
      'update auth_users set credential_generation = credential_generation + 1 where id = $1',
      [userId],
    )
    await takeBackPasskey(
      instance.database,
      userId,
      (await passkeyRows(userId))[0]?.id ?? '',
      before.find((row) => row.method === 'passkey')?.id ?? null,
    )

    expect(await sessions()).toEqual([])
  })

  it('ends the session that signed in with such a passkey and removed it itself', async () => {
    const { userId } = await withAPasskey('selbst-weg@example.de')
    const passkeyId = (await passkeyRows(userId))[0]?.id ?? ''
    const { rows } = await admin.query<{ id: string }>(
      `select id from auth_sessions where user_id = $1 and sign_in_method = 'passkey'`,
      [userId],
    )

    // Removing it keeps the session that does so, under the new count.
    await removePasskey(instance.database, userId, passkeyId, rows[0]?.id ?? '')
    expect(await openedWithAPasskey(userId)).toBe(1)

    await takeBackPasskey(instance.database, userId, passkeyId, null)
    expect(await openedWithAPasskey(userId)).toBe(0)
  })

  it('ends a session whatever it says it began with', async () => {
    const { userId } = await withAPasskey('ersetzt@example.de')

    // As confirming an app leaves it: the session of the passkey is replaced.
    await admin.query(`update auth_sessions set sign_in_method = 'password' where user_id = $1`, [
      userId,
    ])
    await takeBackPasskey(instance.database, userId, (await passkeyRows(userId))[0]?.id ?? '', null)

    const { rows } = await admin.query('select 1 from auth_sessions where user_id = $1', [userId])

    expect(rows).toEqual([])
  })

  it('leaves no app to confirm whose setup began under the old password', async () => {
    const { userId } = await withAPasskey('halbe-app@example.de')
    const cookies = await sessionToChange('halbe-app@example.de')
    const apps = async () =>
      (
        await admin.query<{ verified: boolean }>(
          'select verified from auth_two_factors where user_id = $1',
          [userId],
        )
      ).rows

    await http()
      .post(`${authenticationPath}/two-factor/enable`)
      .set('cookie', cookies)
      .set('origin', origin)
      .send({ password })
      .expect(200)
    expect(await apps()).toEqual([{ verified: false }])

    await writePassword(instance.database, userId, 'neuer-hash', undefined)
    expect(await apps()).toEqual([])
  })

  it.each([
    [
      'a new password',
      (userId: string) => writePassword(instance.database, userId, 'neuer-hash', undefined),
    ],
    ['a reset', (userId: string) => removeSecondFactor(instance.database, userId)],
  ])('sets no app up that %s takes while it is being confirmed', async (what, taking) => {
    const email = `mittendrin-${what.replaceAll(' ', '-')}@example.de`
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      email,
      name: 'Paula Parallel',
      password,
      tenantId: north.id,
      roles: ['member'],
    })
    const cookies = await signIn(email)
    const send = (path: string, body: object, from = cookies) =>
      http().post(path).set('cookie', from).set('origin', origin).send(body)

    await send('/auth/tenant', { tenantId: north.id }).expect(201)

    const begun = await send(`${authenticationPath}/two-factor/enable`, { password }).expect(200)
    const code = await currentCode((begun.body as { totpURI: string }).totpURI)

    // The account has the app and the new session is written, the app itself
    // is not confirmed yet: held up at what the request reads next, before it
    // comes to the logs, for which it waits no longer than a person may.
    const forInstance = instance.database.forInstance.bind(instance.database)
    const taker = new AsyncLocalStorage<true>()
    let reached = false
    let release: () => void = () => undefined
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    const reading = vi.spyOn(instance.database, 'forInstance').mockImplementation((async (
      ...asked: Parameters<Database['forInstance']>
    ) => {
      if (taker.getStore() !== true && !reached) {
        const { rowCount } = await admin.query(
          'select 1 from auth_sessions where user_id = $1 and second_factor',
          [userId],
        )

        if (rowCount === 1) {
          reached = true
          await released
        }
      }

      return forInstance(...asked)
    }) as unknown as Database['forInstance'])

    try {
      const confirming = send(`${authenticationPath}/two-factor/verify-totp`, { code }).then(
        (answer) => answer,
      )

      await vi.waitFor(() => {
        expect(reached).toBe(true)
      })
      await taker.run(true, () => taking(userId))
      release()

      const answer = await confirming

      expect(answer.status).toBe(401)
      expect((answer.body as { code?: string }).code).toBe('SESSION_REVOKED')
    } finally {
      release()
      reading.mockRestore()
    }

    const { rows } = await admin.query(
      `select two_factor_enabled as app,
              (select count(*)::int from auth_two_factors where user_id = $1) as apps
         from auth_users where id = $1`,
      [userId],
    )

    expect(rows).toEqual([{ app: false, apps: 0 }])
  })

  it('asks for no code of an app that was begun anew while it was being confirmed', async () => {
    const { userId } = await withAPasskey('von-vorn@example.de')
    const cookies = await sessionToChange('von-vorn@example.de')
    const send = (path: string, body: object) =>
      http()
        .post(`${authenticationPath}${path}`)
        .set('cookie', cookies)
        .set('origin', origin)
        .send(body)
    const begun = await send('/two-factor/enable', { password }).expect(200)
    const code = await currentCode((begun.body as { totpURI: string }).totpURI)

    // As a second setup leaves the row: unconfirmed again.
    await admin.query(
      `create function begun_anew() returns trigger language plpgsql as $$ begin
         new.verified := false; return new; end $$`,
    )
    await admin.query(
      `create trigger begun_anew before update on auth_two_factors
         for each row execute function begun_anew()`,
    )

    try {
      await send('/two-factor/verify-totp', { code }).expect(401)
    } finally {
      await admin.query('drop function begun_anew() cascade')
    }

    const { rows } = await admin.query(
      'select two_factor_enabled as app from auth_users where id = $1',
      [userId],
    )

    expect(rows).toEqual([{ app: false }])
  })

  it('leaves an app that is confirmed when the password changes', async () => {
    const { userId } = await withAPasskey('ganze-app@example.de')

    // Two rows, as two setups begun at once leave them.
    await admin.query(
      `insert into auth_two_factors (id, secret, backup_codes, user_id, verified)
       values ('ganze-app', 'geheim', '[]', $1, true), ('halbe-app', 'geheim', '[]', $1, false)`,
      [userId],
    )
    await admin.query('update auth_users set two_factor_enabled = true where id = $1', [userId])
    await writePassword(instance.database, userId, 'neuer-hash', undefined)

    const { rows } = await admin.query(
      `select u.two_factor_enabled as app, f.id from auth_users u
         join auth_two_factors f on f.user_id = u.id where u.id = $1`,
      [userId],
    )

    expect(rows).toEqual([{ app: true, id: 'ganze-app' }])
  })

  it('says in the log where the sessions could not be ended either time', async () => {
    const { userId } = await withAPasskey('geht-nicht@example.de')
    const real = instance.database.forInstance.bind(instance.database)
    const failing = vi
      .spyOn(instance.database, 'forInstance')
      .mockImplementationOnce(real)
      .mockRejectedValueOnce(new Error('weg'))
      .mockRejectedValueOnce(new Error('immer noch weg'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      await takeBackPasskey(
        instance.database,
        userId,
        (await passkeyRows(userId))[0]?.id ?? '',
        null,
      )

      expect(log).toHaveBeenCalledWith(
        'Die Anmeldungen neben einem zurückgenommenen Passkey ließen sich nicht beenden.',
        expect.objectContaining({ message: 'immer noch weg' }),
      )
    } finally {
      failing.mockRestore()
      log.mockRestore()
    }

    // The passkey is gone all the same.
    expect(await passkeyRows(userId)).toEqual([])
  })

  /** Breaks off whatever waits for a lock, as a lost connection would. */
  const breakOff = () =>
    admin.query(
      `select pg_cancel_backend(pid) from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`,
    )
  /** The one that waits for a lock, by when its statement began. */
  const waitingSince = async () => {
    const { rows } = await admin.query<{ since: string }>(
      `select query_start::text as since from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`,
    )

    return rows[0]?.since
  }

  it('takes such a passkey back when the database breaks off each step once', async () => {
    const { userId } = await withAPasskey('zweiter-versuch@example.de')
    const passkeyId = (await passkeyRows(userId))[0]?.id ?? ''
    const again = async () => {
      const first = await waitingSince()

      await breakOff()
      await vi.waitFor(async () => {
        const now = await waitingSince()

        expect(now).toBeDefined()
        expect(now).not.toBe(first)
      })
    }
    const holding = await admin.connect()

    try {
      await holding.query('begin')
      await holding.query('select 1 from auth_users where id = $1 for no key update', [userId])

      let taking: Promise<void> | undefined

      await whileHeld(admin, 'delete', 'auth_passkeys', async (release) => {
        taking = takeBackPasskey(instance.database, userId, passkeyId, null)
        await waitingForALock(admin, 1, 'advisory')
        await again()
        await release()
        // Gone, and on to the sessions, which wait for the account.
        await waitingForALock(admin, 1, 'transactionid')
      })

      expect(await passkeyRows(userId)).toEqual([])
      await again()
      await holding.query('commit')
      await taking
    } finally {
      await holding.query('rollback')
      holding.release()
    }

    expect(await openedWithAPasskey(userId)).toBe(0)
  })

  it('is done once when asked for twice at the same time', async () => {
    const { userId } = await withAPasskey('zweimal@example.de')

    await whileHeld(admin, 'delete', 'auth_passkeys', async (release) => {
      const first = removeSecondFactor(instance.database, userId)

      await waitingForALock(admin, 1)

      const second = removeSecondFactor(instance.database, userId)

      await waitingForALock(admin, 2)
      await release()

      expect(await Promise.all([first, second])).toEqual([
        expect.objectContaining({ email: 'zweimal@example.de' }),
        null,
      ])
    })

    expect(await changesLogged(userId)).toHaveLength(1)
  })

  it('counts a tenant the account came to while the reset waited', async () => {
    const { userId } = await withAPasskey('eben-dazu@example.de')
    const [passkey] = await passkeyRows(userId)
    const holding = await admin.connect()

    try {
      await holding.query('begin')
      await holding.query('select 1 from auth_users where id = $1 for no key update', [userId])

      const resetting = removeSecondFactor(instance.database, userId)

      await waitingForALock(admin, 1)
      await joinTenant(userId, south.id)
      await admin.query(
        `insert into member_passkeys (tenant_id, user_id, passkey_id, name)
         values ($1, $2, $3, 'Neues Telefon')`,
        [south.id, userId, passkey?.id ?? ''],
      )
      await holding.query('commit')

      expect(await resetting).not.toBeNull()
    } finally {
      await holding.query('rollback')
      holding.release()
    }

    expect(await changesLogged(userId)).toHaveLength(2)
    expect(await onRecord(userId)).toEqual({ tenants: 2, removed: 2 })

    // Not before the tenant had it on record at all.
    const { rows } = await admin.query(
      `select m.removed_at >= date_trunc('milliseconds', m.created_at) as removed,
              c.changed_at = m.removed_at as "sameMoment"
         from member_passkeys m
         join second_factor_changes c on c.tenant_id = m.tenant_id and c.user_id = m.user_id
        where m.user_id = $1`,
      [userId],
    )

    expect(rows).toEqual([
      { removed: true, sameMoment: true },
      { removed: true, sameMoment: true },
    ])
  })

  /** By the mail about it, which goes where the person reads it now. */
  it('answers with the address that was confirmed while the reset waited', async () => {
    const { userId } = await withAPasskey('alte-adresse@example.de')
    const holding = await admin.connect()

    try {
      await holding.query('begin')
      await holding.query(
        `update auth_users set email = 'neue-adresse@example.de', name = 'Rolf Neu' where id = $1`,
        [userId],
      )

      const resetting = removeSecondFactor(instance.database, userId)

      await waitingForALock(admin, 1)
      await holding.query('commit')

      expect(await resetting).toEqual({ email: 'neue-adresse@example.de', name: 'Rolf Neu' })
    } finally {
      await holding.query('rollback')
      holding.release()
    }
  })

  it('gives up on a busy log within seconds, and keeps no new password waiting', async () => {
    const { userId } = await withAPasskey('protokoll-belegt@example.de')
    const generation = await generationOfAccount(instance.database, userId)

    // Never released while the two run, as by a log that is busy for minutes.
    await whileHeld(admin, 'insert', 'second_factor_changes', async () => {
      const asked = Date.now()
      const resetting = removeSecondFactor(instance.database, userId).then(
        () => 'reset',
        (error: unknown) => (error as Error).message,
      )

      await waitingForALock(admin, 1)

      expect(await writePassword(instance.database, userId, 'neu', generation)).not.toBeNull()
      expect(await resetting).toContain('Geändert ist nichts')
      expect(Date.now() - asked).toBeLessThan(10_000)
    })

    expect(await passkeyRows(userId)).toHaveLength(1)
    expect(await changesLogged(userId)).toEqual([])
    expect(await onRecord(userId)).toEqual({ tenants: 1, removed: 0 })
  }, 20_000)

  /** Takes the lock of this query, and gives it back after so many milliseconds. */
  async function busyFor(
    milliseconds: number,
    query: string,
    values: unknown[],
    ending: 'rollback' | 'commit' = 'rollback',
  ): Promise<{ readonly free: Promise<void> }> {
    const holding = await admin.connect()

    await holding.query('begin')
    await holding.query(query, values)

    return {
      free: new Promise((resolve) => setTimeout(resolve, milliseconds)).then(async () => {
        await holding.query(ending)
        holding.release()
      }),
    }
  }

  /** Each of them is free in time, the two together are not. */
  async function givesUpOn(
    userId: string,
    passkeys: number,
    query: string,
    [first, second]: readonly unknown[][],
  ): Promise<void> {
    const held = [
      await busyFor(3_000, query, first ?? []),
      await busyFor(7_000, query, second ?? []),
    ]
    const asked = Date.now()

    try {
      await expect(removeSecondFactor(instance.database, userId)).rejects.toThrow(
        'Geändert ist nichts',
      )
      expect(Date.now() - asked).toBeLessThan(6_000)
    } finally {
      await Promise.all(held.map(({ free }) => free))
    }

    expect(await passkeyRows(userId)).toHaveLength(passkeys)
    expect(await onRecord(userId)).toEqual({ tenants: 2 * passkeys, removed: 0 })
  }

  it('gives up after those seconds however many logs it waits for', async () => {
    const userId = await atWorkInBoth('zwei-protokolle@example.de', north.id)

    await givesUpOn(
      userId,
      1,
      'select 1 from audit_chains where tenant_id = $1 for update',
      [north.id, south.id].sort().map((tenantId) => [tenantId]),
    )
  }, 20_000)

  it('gives up after those seconds also where one statement waits more than once', async () => {
    const email = 'zwei-zeilen@example.de'
    const userId = await atWorkInBoth(email, north.id)

    await addPasskey(email, 'Schlüsselbund')

    // In the tenant whose turn is first, in the order they were written.
    const { rows } = await admin.query<{ id: string }>(
      `select id from member_passkeys where user_id = $1 and tenant_id = $2
        order by created_at`,
      [userId, [north.id, south.id].sort()[0]],
    )

    await givesUpOn(
      userId,
      2,
      'select 1 from member_passkeys where id = $1 for update',
      rows.map((row) => [row.id]),
    )
  }, 20_000)

  it('gives up after those seconds also where the passkeys it waited for went meanwhile', async () => {
    const userId = await atWorkInBoth('zeile-und-protokoll@example.de', north.id)
    const [tenantId] = [north.id, south.id].sort()
    const removing = await busyFor(
      3_000,
      'update member_passkeys set removed_at = now() where user_id = $1 and tenant_id = $2',
      [userId, tenantId],
      'commit',
    )
    // Has the log next, before the reset gets to it.
    const saving = busyFor(4_000, 'select 1 from audit_chains where tenant_id = $1 for update', [
      tenantId,
    ])

    await waitingForALock(admin, 1)

    const asked = Date.now()

    try {
      await expect(removeSecondFactor(instance.database, userId)).rejects.toThrow(
        'Geändert ist nichts',
      )
      expect(Date.now() - asked).toBeLessThan(6_000)
    } finally {
      await removing.free
      await (
        await saving
      ).free
    }

    expect(await passkeyRows(userId)).toHaveLength(1)
  }, 20_000)

  it('is answered within seconds although the stretches of work cannot be closed', async () => {
    const { userId } = await withAPasskey('abschnitt-belegt@example.de')

    await whileHeld(admin, 'update', 'tenant_sessions', async (release) => {
      await admin.query(
        `insert into tenant_sessions (id, tenant_id, user_id, session_id, sign_in_method)
         select $1, $2, user_id, id, 'password' from auth_sessions where user_id = $3 limit 1`,
        [newId<'tenant-session'>(), north.id, userId],
      )
      await admin.query('update auth_sessions set active_tenant_id = $1 where user_id = $2', [
        north.id,
        userId,
      ])

      const asked = Date.now()

      expect(await removeSecondFactor(instance.database, userId)).not.toBeNull()
      expect(Date.now() - asked).toBeLessThan(10_000)
      await release()
    })

    // Closed all the same, and without the pass.
    await vi.waitFor(async () => {
      const { rowCount } = await admin.query(
        'select 1 from tenant_sessions where user_id = $1 and ended_at is null',
        [userId],
      )

      expect(rowCount).toBe(0)
    })
  }, 20_000)

  it('takes the tenants of two accounts in one order when both are reset at once', async () => {
    const accounts = [
      await atWorkInBoth('beide-nord@example.de', north.id),
      await atWorkInBoth('beide-sued@example.de', south.id),
    ]

    // The first to come here has the log of its tenant, its passkey being
    // marked there. In one order the other waits for that log; each in its own
    // order, it comes here as well, with the log the first one needs next.
    await whileHeld(admin, 'insert', 'second_factor_changes', async (release) => {
      const resets = Promise.all(
        accounts.map((userId) => removeSecondFactor(instance.database, userId)),
      )

      await waitingForALock(admin, 2)
      await release()

      expect((await resets).map((account) => account?.email)).toEqual([
        'beide-nord@example.de',
        'beide-sued@example.de',
      ])
    })

    for (const userId of accounts) {
      expect(await changesLogged(userId)).toHaveLength(2)
    }
  })

  /**
   * Both take the account first. A passkey taken before it, by one of the two,
   * and each had what the other waited for.
   */
  it.each([
    ['deleted', 'reset'],
    ['reset', 'deleted'],
  ] as const)(
    'goes through when a passkey is %s and the factor %s at once',
    async (first, _second) => {
      const { userId } = await withAPasskey(`zugleich-${first}@example.de`)
      const [passkey] = await passkeyRows(userId)
      const removing = () => removePasskey(instance.database, userId, passkey?.id ?? '', 'none')
      const resetting = () => removeSecondFactor(instance.database, userId)

      await whileHeld(admin, 'delete', 'auth_passkeys', async (release) => {
        const one = first === 'deleted' ? removing() : resetting()

        await waitingForALock(admin, 1)

        const other = first === 'deleted' ? resetting() : removing()

        await waitingForALock(admin, 2)
        await release()

        expect(await Promise.all([one, other])).toEqual(
          first === 'deleted'
            ? [{ id: passkey?.id }, null]
            : [expect.objectContaining({ name: 'Rolf Rest' }), null],
        )
      })

      expect(await passkeyRows(userId)).toEqual([])
      expect(await onRecord(userId)).toEqual({ tenants: 1, removed: 1 })
    },
  )

  it('lets a passkey be renamed first that somebody is at', async () => {
    const { userId, reset, recorded } = await withAPasskey('benennt@example.de')
    const [passkey] = await passkeyRows(userId)

    // The renaming holds the row and has yet to come to the log. The reset
    // comes to that row next, and must not have the log by then.
    await whileHeld(admin, 'update', 'member_passkeys', async (release) => {
      const renamed = renamePasskey(instance.database, userId, passkey?.id ?? '', 'Neues Telefon')

      await waitingForALock(admin, 1)

      const answer = reset().then((response) => response.status)

      await waitingForALock(admin, 2)
      await release()

      expect(await answer).toBe(200)
      expect(await renamed).not.toBeNull()
    })

    expect(await recorded()).toEqual([
      { removed: true, reason: 'second-factor.reset', actor: userIds.get(leader.email) },
    ])
  })

  /**
   * As where the server stops right after its answer: the pass closes what is
   * left as it would have been closed then, and not when it comes by.
   */
  it.each([
    { way: 'a reset', busy: north },
    { way: 'a reset', busy: south },
    { way: 'a passkey deleted', busy: north },
    { way: 'a passkey deleted', busy: south },
  ])('leaves the end of the work after $way to the pass in $busy.name', async ({ way, busy }) => {
    const email = `rest-${way.replaceAll(' ', '-')}-${busy.id}@example.de`
    const userId = await atWorkInBoth(email, north.id)
    const actor = way === 'a reset' ? (userIds.get(leader.email) ?? '') : userId
    const [passkey] = await passkeyRows(userId)
    const other = busy === north ? south : north

    await instance.chooseTenant(await signIn(email), other.id)
    await instance.chooseTenant(await signIn(email), busy.id)
    await instance.chooseTenant(await signIn(email), busy.id)

    // One of the two had run out by then, and ends when it did.
    const { rows: ranOut } = await admin.query<{ id: string }>(
      `update auth_sessions set expires_at = date_trunc('milliseconds', now()) - interval '1 hour'
        where id = (select id from auth_sessions where user_id = $1 and active_tenant_id = $2 limit 1)
        returning id`,
      [userId, busy.id],
    )

    await admin.query(
      `update tenant_sessions set started_at = now() - interval '2 hours' where session_id = $1`,
      [ranOut[0]?.id],
    )

    const stretches = async () => {
      const { rows } = await admin.query(
        `select t.session_id = $2 as "ranOut", a.reason, a.user_id as actor,
                case when t.session_id = $2
                     then t.ended_at < now() - interval '59 minutes'
                     else t.ended_at = (select max(removed_at) from member_passkeys where user_id = $1)
                end as "onTime"
           from tenant_sessions t
           left join audit_entries a
             on a.table_name = 'tenant_sessions' and a.record_id = t.id and a.field = 'ended_at'
          where t.user_id = $1
          order by t.tenant_id = $3 desc, t.session_id = $2`,
        [userId, ranOut[0]?.id, other.id],
      )

      return rows
    }
    const reason = way === 'a reset' ? 'second-factor.reset' : 'passkey.remove'
    const atWork = { ranOut: false, reason, actor, onTime: true }

    await whileRefusing(
      admin,
      'update',
      'tenant_sessions',
      async () => {
        expect(
          way === 'a reset'
            ? await removeSecondFactor(instance.database, userId, { actor })
            : await removePasskey(instance.database, userId, passkey?.id ?? '', 'none'),
        ).not.toBeNull()
      },
      busy.id,
    )

    // One tenant that cannot take it keeps the other from nothing.
    expect(await stretches()).toEqual([
      atWork,
      { ranOut: false, reason: null, actor: null, onTime: null },
      { ranOut: true, reason: null, actor: null, onTime: null },
    ])

    expect(await aPass()).toEqual([])

    expect(await stretches()).toEqual([
      atWork,
      atWork,
      { ranOut: true, reason: 'session.expire', actor: null, onTime: true },
    ])

    const { rowCount } = await admin.query(`select 1 from auth_verifications where value like $1`, [
      `%${userId}%`,
    ])

    expect(rowCount).toBe(0)
  })

  /** A removal that broke off, and that somebody asks for again (CodeRabbit). */
  it.each([
    { when: 'before a pass', passes: 0 },
    { when: 'after a pass', passes: 1 },
  ])('leaves the end of the work to the pass where a removal is finished $when', async (left) => {
    const email = `nachgeholt-${String(left.passes)}@example.de`
    const { userId } = await withAPasskey(email)
    const [passkey] = await passkeyRows(userId)

    await instance.chooseTenant(await signIn(email), north.id)
    await admin.query('delete from auth_passkeys where user_id = $1', [userId])

    for (let pass = 0; pass < left.passes; pass += 1) {
      expect(await aPass()).toEqual([])
    }

    await whileRefusing(admin, 'update', 'tenant_sessions', async () => {
      expect(
        await removePasskey(instance.database, userId, passkey?.id ?? '', 'none'),
      ).not.toBeNull()
    })

    const { rows: noted } = await admin.query<{ at: string }>(
      `select value::jsonb ->> 'at' as at from auth_verifications
        where id like 'stretches-to-close:%' and value like $1`,
      [`%${userId}%`],
    )

    expect(noted).toHaveLength(1)
    expect(await aPass()).toEqual([])

    const { rows } = await admin.query(
      `select t.ended_at = $2::timestamptz as "asNoted", a.reason, a.user_id as actor
         from tenant_sessions t
         left join audit_entries a
           on a.table_name = 'tenant_sessions' and a.record_id = t.id and a.field = 'ended_at'
        where t.user_id = $1`,
      [userId, noted[0]?.at],
    )

    expect(rows).toEqual([{ asNoted: true, reason: 'passkey.remove', actor: userId }])
  })

  /**
   * Whoever closes what is open in a tenant would end those at a time and for
   * a reason of its own: a pass that cannot follow the note this time and goes
   * on (CodeRabbit), and a block, the last day or the removal of the data
   * before the next pass (the review).
   */
  const northLead = () => ({ tenantId: north.id, userId: userIds.get(leader.email) ?? '' })
  const passThatCannotFollow = () =>
    whileRefusing(
      admin,
      'update',
      'tenant_sessions',
      async () => {
        expect(await aPass()).toHaveLength(1)
      },
      north.id,
      'second-factor.reset',
    )

  it.each([
    { by: 'a pass over the sessions', days: 0, close: passThatCannotFollow },
    { by: 'a pass over the last days', days: 2, close: passThatCannotFollow },
    {
      by: 'the last day of one person',
      days: 2,
      close: (userId: string) => endPastLastDayOf(instance.database, north.id, userId),
    },
    {
      by: 'a block',
      days: 0,
      close: (userId: string) =>
        setBlocked(probeAccess, instance.database, northLead(), userId, true),
    },
    {
      by: 'the removal of the data',
      days: 2,
      close: (userId: string) =>
        removeAccountData(probeAccess, instance.database, northLead(), userId),
    },
  ])('leaves a stretch with a note alone, also by $by', async ({ by, days, close }) => {
    const email = `vermerk-${by.replaceAll(' ', '-')}@example.de`
    const { userId } = await withAPasskey(email)

    await instance.chooseTenant(await signIn(email), north.id)
    await whileRefusing(admin, 'update', 'tenant_sessions', async () => {
      expect(await removeSecondFactor(instance.database, userId)).not.toBeNull()
    })

    // The reset two days ago, and the last day after that.
    const { rows } = await admin.query<{ at: string }>(
      `update auth_verifications
          set value = jsonb_set(value::jsonb, '{at}', to_jsonb(
                to_char(((value::jsonb ->> 'at')::timestamptz - make_interval(days => $2))
                          at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))::text
        where id like 'stretches-to-close:%' and value like $1
        returning value::jsonb ->> 'at' as at`,
      [`%${userId}%`, days],
    )

    expect(rows).toHaveLength(1)
    await admin.query(
      `update tenant_sessions set started_at = now() - interval '3 days' where user_id = $1`,
      [userId],
    )

    if (days > 0) {
      await admin.query('update memberships set last_day = current_date - 1 where user_id = $1', [
        userId,
      ])
    }

    const ends = async () => {
      const { rows: found } = await admin.query(
        `select t.ended_at = $2::timestamptz as "asNoted", a.reason
           from tenant_sessions t
           left join audit_entries a
             on a.table_name = 'tenant_sessions' and a.record_id = t.id and a.field = 'ended_at'
          where t.user_id = $1`,
        [userId, rows[0]?.at],
      )

      return found
    }

    await close(userId)

    expect(await ends()).toEqual([{ asNoted: null, reason: null }])
    expect(await aPass()).toEqual([])
    expect(await ends()).toEqual([{ asNoted: true, reason: 'second-factor.reset' }])
  })

  /** Whoever leads one tenant takes nothing from an account that is another's as well. */
  it('is refused where the account came to another tenant while the reset waited', async () => {
    const { userId, reset } = await withAPasskey('nebenan-dazu@example.de')
    const holding = await admin.connect()

    try {
      await holding.query('begin')
      await holding.query('select 1 from auth_users where id = $1 for no key update', [userId])

      const resetting = reset().then((response) => response)

      await waitingForALock(admin, 1)
      await joinTenant(userId, south.id)
      await holding.query('commit')

      const { status, body } = await resetting

      expect(status).toBe(409)
      expect((body as { message: string }).message).toBe(
        probeAccess.sentences.secondFactorNotOnlyHere,
      )
    } finally {
      await holding.query('rollback')
      holding.release()
    }

    expect(await passkeyRows(userId)).toHaveLength(1)
    expect(await changesLogged(userId)).toEqual([])
  })

  it('is refused for an account that works for another tenant as well, and for one’s own', async () => {
    const lead = await sessionToChange(leader.email)

    await instance.chooseTenant(lead, north.id)

    const elsewhere = await http()
      .delete(`/staff/${userIds.get(worker.email) ?? ''}/second-factor`)
      .set('cookie', lead)
      .set('origin', origin)
      .expect(409)

    expect((elsewhere.body as { message: string }).message).toBe(
      probeAccess.sentences.secondFactorNotOnlyHere,
    )

    await http()
      .delete(`/staff/${userIds.get(leader.email) ?? ''}/second-factor`)
      .set('cookie', lead)
      .set('origin', origin)
      .expect(400)

    expect(await changesLogged(userIds.get(worker.email) ?? '')).toEqual([])
    expect(await changesLogged(userIds.get(leader.email) ?? '')).toEqual([])
    expect(await passkeyRows(userIds.get(leader.email) ?? '')).not.toEqual([])
  })
})

/** The first pass of the job of an instance, and what it complained about. */
async function aPass(): Promise<unknown[]> {
  const complaints: unknown[] = []

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

  try {
    const job = startSessionSweep(instance.database, (_line, error) => complaints.push(error))

    vi.advanceTimersByTime(10 * 60 * 1000)
    vi.useRealTimers()
    await job.stop()
  } finally {
    vi.useRealTimers()
  }

  return complaints
}

/** Runs with the clock of the server off by so many milliseconds, and that of the database right. */
async function withTheClockOff<Result>(
  milliseconds: number,
  run: () => Promise<Result>,
): Promise<Result> {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + milliseconds })

  try {
    return await run()
  } finally {
    vi.useRealTimers()
  }
}

/** Whom the log of each tenant names for the end of a passkey, this tenant first. */
async function removalOf(
  passkeyId: string,
): Promise<{ tenantId: string; reason: string; actor: string | null }[]> {
  const { rows } = await admin.query<{ tenantId: string; reason: string; actor: string | null }>(
    `select m.tenant_id as "tenantId", a.reason, a.user_id as actor
       from member_passkeys m
       join audit_entries a
         on a.table_name = 'member_passkeys' and a.record_id = m.id and a.field = 'removed_at'
      where m.passkey_id = $1
      order by m.tenant_id = $2 desc, a.sequence`,
    [passkeyId, north.id],
  )

  return rows
}

/** How many passkeys are gone whose tenants are still to be told. */
async function notesLeft(): Promise<number> {
  const { rowCount } = await admin.query(
    `select 1 from auth_verifications where id like 'passkey-removed:%'`,
  )

  return rowCount ?? 0
}

/** Puts an account into a further tenant, as a member. */
async function joinTenant(userId: string, tenantId: TenantId): Promise<void> {
  await admin.query(
    `insert into memberships (tenant_id, user_id, roles) values ($1, $2, '{member}')`,
    [tenantId, userId],
  )
}

/** The changes of the second factor of an account in the logs, this tenant first. */
async function changesLogged(userId: string): Promise<{ tenantId: string; reason: string }[]> {
  const { rows } = await admin.query<{ tenantId: string; reason: string }>(
    `select c.tenant_id as "tenantId", a.reason
       from second_factor_changes c
       join audit_entries a on a.table_name = 'second_factor_changes' and a.record_id = c.id
      where c.user_id = $1 and a.field = 'user_id'
      order by c.tenant_id = $2 desc, c.changed_at`,
    [userId, north.id],
  )

  return rows
}

/** Who took the second factor of an account away, by the log. */
async function actorsOfReset(userId: string): Promise<string[]> {
  const { rows } = await admin.query<{ actor: string }>(
    `select a.user_id as actor
       from audit_entries a
       join second_factor_changes c on a.record_id = c.id
      where a.table_name = 'second_factor_changes' and a.field = 'user_id' and c.user_id = $1`,
    [userId],
  )

  return rows.map((row) => row.actor)
}
