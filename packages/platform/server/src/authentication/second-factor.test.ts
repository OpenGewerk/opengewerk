import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { Database } from '../database/database.js'
import { newId } from '../database/identifier.js'
import { appointOperator } from '../instance/operators.js'
import type { PasskeyOwner } from './notices.js'
import { noteChange } from './told-tenants.js'
import { InstanceSettingsCache } from '../instance/settings.js'
import { authenticationPath } from './authentication.js'
import {
  cookiesOf,
  probeAccess,
  type ProbeFoundation,
  probeFoundation,
  type ProbeInstance,
  probeInstance,
  probeOrigin as origin,
} from './probe-application.js'
import { sweepSignIns } from './session-sweep.js'
import { addStaffMember } from './staff.js'
import { currentCode } from './test-authenticator.js'
import { databaseTime } from './test-time.js'

/**
 * The second factor belongs to the session, not to the account (found in the
 * security review, opengewerk-haustechnik#360).
 *
 * Two places ask for it on every request: a role that leads a tenant, and the
 * area of the instance. Both used to read it off the account, so a session
 * that began with the password alone counted as one with a second factor from
 * the moment the account got the app, wherever that happened. Now a session
 * has it when it began with one, with the code, a recovery code or a passkey,
 * when the app was set up in it, or when it took the place of a session that
 * had it; and setting the app up ends the sessions of the account that have
 * none.
 *
 * Everybody here leads the tenant and runs the instance, so that each session
 * is asked both questions. A passkey session is asked them in
 * `passkeys.test.ts`, where the authenticator is.
 */

const north = { id: newId<'tenant'>(), name: 'Mandant Nord' }
const password = 'ein-ordentlich-langes-passwort'

let foundation: ProbeFoundation
let admin: Pool
let database: Database
let instance: ProbeInstance
/** Who was told of new recovery codes, in order. */
const told: PasskeyOwner[] = []

function post(path: string, cookies?: string) {
  const sending = instance.http().post(`${authenticationPath}${path}`).set('origin', origin)

  return cookies ? sending.set('cookie', cookies) : sending
}

/** Somebody who leads the tenant and runs the instance; both ask for a second factor. */
async function leader(email: string): Promise<string> {
  const { userId } = await addStaffMember(instance.authentication, instance.database, {
    email,
    name: 'Lena Leitung',
    password,
    tenantId: north.id,
    roles: ['lead'],
  })

  await appointOperator(database, probeAccess.sentences.instance, userId, email)

  return userId
}

/** Signs in with the password alone, on an account without the app a whole session. */
async function withPassword(email: string): Promise<string> {
  const answer = await post('/sign-in/email').send({ email, password }).expect(200)

  expect((answer.body as { twoFactorRedirect?: boolean }).twoFactorRedirect).toBeUndefined()

  return cookiesOf(answer)
}

/** The step a sign in stops at on an account with the app, before the code. */
async function codeAsked(email: string): Promise<string> {
  const answer = await post('/sign-in/email').send({ email, password }).expect(200)

  expect((answer.body as { twoFactorRedirect?: boolean }).twoFactorRedirect).toBe(true)

  return cookiesOf(answer)
}

/** Signs in with the password and the code from the app. */
async function withCode(email: string, totpUri: string): Promise<string> {
  const verified = await post('/two-factor/verify-totp', await codeAsked(email))
    .send({ code: await currentCode(totpUri) })
    .expect(200)

  return cookiesOf(verified)
}

/**
 * Sets the app up as "Konto" and the gate do: in a session that began with the
 * password, which the confirmation with the first code replaces. Hands back
 * what the app was fed, the recovery codes and the cookies of the new session.
 */
async function setUpApp(
  email: string,
): Promise<{ totpUri: string; backupCodes: string[]; cookies: string }> {
  const signedIn = await withPassword(email)
  const started = await post('/two-factor/enable', signedIn).send({ password }).expect(200)
  const { totpURI, backupCodes } = started.body as { totpURI: string; backupCodes: string[] }
  const confirmed = await post('/two-factor/verify-totp', signedIn)
    .send({ code: await currentCode(totpURI) })
    .expect(200)

  return { totpUri: totpURI, backupCodes, cookies: cookiesOf(confirmed) }
}

/**
 * What a session gets: choosing the tenant, which asks for no second factor,
 * then the area of the instance and a page of the tenant, which both do.
 * Status and sentence, so that "the same answer" means the same answer.
 */
async function reach(cookies: string) {
  const chosen = await instance
    .http()
    .post('/auth/tenant')
    .set('cookie', cookies)
    .set('origin', origin)
    .send({ tenantId: north.id })
  const area = await instance.http().get('/instance/operators').set('cookie', cookies)
  const tenant = await instance.http().get('/probe/members').set('cookie', cookies)
  const said = (answer: { status: number; body: unknown }) =>
    answer.status === 200 ? null : (answer.body as { message?: string }).message

  return {
    chosen: chosen.status,
    area: [area.status, said(area)],
    tenant: [tenant.status, said(tenant)],
  }
}

const allowed = { chosen: 201, area: [200, null], tenant: [200, null] }
const signedOut = {
  chosen: 401,
  area: [401, expect.any(String)],
  tenant: [401, expect.any(String)],
}

beforeAll(async () => {
  foundation = await probeFoundation()
  admin = await foundation.kit.connect()
  await foundation.empty()
  await foundation.tenants(admin, [north])

  const url = foundation.kit.applicationDatabaseUrl()

  database = Database.connect(url)
  instance = await probeInstance(url, {
    instanceSettings: await InstanceSettingsCache.load(database),
    recoveryCodesNotice: (owner) => {
      told.push(owner)

      return Promise.resolve()
    },
  })
})

afterAll(async () => {
  await instance.close()
  await database.close()
  await foundation.kit.resetSchema(admin)
  await admin.end()
  foundation.remove()
})

describe('the second factor of a session', () => {
  it('is not given to a session of the password alone when its account gets the app', async () => {
    const userId = await leader('ohne-app@nord.example.de')
    const session = await withPassword('ohne-app@nord.example.de')
    const before = await reach(session)

    expect(before).toEqual({
      chosen: 201,
      area: [403, expect.stringContaining('zweiter Faktor Pflicht')],
      tenant: [403, expect.stringContaining('zweiter Faktor Pflicht')],
    })

    // The account has the app now, and the session from before still stands,
    // as one did on an instance when the account was given the app before
    // this fix.
    await admin.query('update auth_users set two_factor_enabled = true where id = $1', [userId])

    expect(await reach(session)).toEqual(before)
  })

  it('ends the sessions of the account without one when the app is set up, and the session it was set up in has it', async () => {
    await leader('einrichten@nord.example.de')
    const before = await withPassword('einrichten@nord.example.de')
    const elsewhere = await withPassword('einrichten@nord.example.de')

    const { cookies } = await setUpApp('einrichten@nord.example.de')

    expect(await reach(before)).toEqual(signedOut)
    expect(await reach(elsewhere)).toEqual(signedOut)
    expect(await reach(cookies)).toEqual(allowed)
  })

  it('is given at the sign in by the code from the app, and by a recovery code', async () => {
    await leader('code@nord.example.de')
    const { totpUri, backupCodes } = await setUpApp('code@nord.example.de')

    expect(await reach(await withCode('code@nord.example.de', totpUri))).toEqual(allowed)

    const recovered = await post(
      '/two-factor/verify-backup-code',
      await codeAsked('code@nord.example.de'),
    )
      .send({ code: backupCodes[0] })
      .expect(200)

    expect(await reach(cookiesOf(recovered))).toEqual(allowed)
  })

  it('stays with a session whose password changes, while the other sessions end as before', async () => {
    await leader('wechsel@nord.example.de')
    const { totpUri } = await setUpApp('wechsel@nord.example.de')
    const here = await withCode('wechsel@nord.example.de', totpUri)
    const elsewhere = await withCode('wechsel@nord.example.de', totpUri)

    const changed = await post('/change-password', here)
      .send({
        currentPassword: password,
        newPassword: 'ein-anderes-langes-passwort',
        revokeOtherSessions: true,
      })
      .expect(200)

    expect(await reach(cookiesOf(changed))).toEqual(allowed)
    expect(await reach(elsewhere)).toEqual(signedOut)
  })
})

/**
 * The one limit of the sign in that counts per account and not per address
 * (opengewerk-haustechnik#360): ten wrong codes in a row hold the account for
 * a quarter of an hour, wherever they come from. It holds where the limits per
 * address cannot, behind a proxy that names nobody or for somebody with many
 * addresses. The instance here counts nothing per address at all.
 */
describe('the code from the app at a sign in', () => {
  it('is refused after ten wrong ones in a row, the right one included, from any address', async () => {
    const userId = await leader('gesperrt@nord.example.de')
    const { totpUri } = await setUpApp('gesperrt@nord.example.de')

    for (let attempt = 1; attempt <= 10; attempt += 1) {
      await post('/two-factor/verify-totp', await codeAsked('gesperrt@nord.example.de'))
        .set('x-forwarded-for', `203.0.113.${String(100 + attempt)}`)
        .send({ code: '000000' })
        .expect(401)
    }

    const held = await post('/two-factor/verify-totp', await codeAsked('gesperrt@nord.example.de'))
      .set('x-forwarded-for', '198.51.100.200')
      .send({ code: await currentCode(totpUri) })

    expect(held.status).toBe(429)

    await admin.query(
      'update auth_two_factors set failed_verification_count = 0, locked_until = null where user_id = $1',
      [userId],
    )
  })

  /**
   * Guesses sent together. better-auth looked at the hold before the code
   * and counted after it, so every guess of a run got as far as the code.
   * Each is counted before now, and only the first ten are looked at.
   */
  it('looks at no more than ten codes of a run sent at once', async () => {
    const email = 'zugleich@nord.example.de'
    const userId = await leader(email)
    const { totpUri } = await setUpApp(email)
    const asked = await Promise.all(Array.from({ length: 25 }, () => codeAsked(email)))
    const answers = await Promise.all(
      asked.map((cookies, index) =>
        post('/two-factor/verify-totp', cookies)
          .set('x-forwarded-for', `203.0.113.${String(index + 1)}`)
          .send({ code: '000000' }),
      ),
    )
    const statuses = answers.map((answer) => answer.status)

    expect(statuses.filter((status) => status === 401)).toHaveLength(10)
    expect(statuses.filter((status) => status === 429)).toHaveLength(15)

    const right = await post('/two-factor/verify-totp', await codeAsked(email)).send({
      code: await currentCode(totpUri),
    })

    expect(right.status).toBe(429)

    // For a quarter of an hour.
    const { rows } = await admin.query<{ held: boolean }>(
      `select locked_until between now() + interval '14 minutes' and now() + interval '16 minutes' as held
         from auth_two_factors where user_id = $1`,
      [userId],
    )

    expect(rows).toEqual([{ held: true }])
  })

  it('looks at no code past the tenth the confirmation counted beside it', async () => {
    const email = 'nebenher@nord.example.de'
    const userId = await leader(email)
    const { totpUri } = await setUpApp(email)

    // Ten guesses at the confirmation, the last of them still being looked at.
    await admin.query(
      'update auth_two_factors set failed_verification_count = 10, locked_until = null where user_id = $1',
      [userId],
    )

    const answer = await post('/two-factor/verify-totp', await codeAsked(email)).send({
      code: await currentCode(totpUri),
    })

    expect(answer.status).toBe(429)
  })

  it('counts from nothing again after a right code', async () => {
    const email = 'wieder-null@nord.example.de'
    const userId = await leader(email)
    const { totpUri } = await setUpApp(email)

    for (let attempt = 1; attempt <= 9; attempt += 1) {
      await post('/two-factor/verify-totp', await codeAsked(email))
        .send({ code: '000000' })
        .expect(401)
    }

    await post('/two-factor/verify-totp', await codeAsked(email))
      .send({ code: await currentCode(totpUri) })
      .expect(200)

    const { rows } = await admin.query<{ count: number; locked_until: Date | null }>(
      'select failed_verification_count as count, locked_until from auth_two_factors where user_id = $1',
      [userId],
    )

    expect(rows).toEqual([{ count: 0, locked_until: null }])
  })

  it('holds the account after ten wrong recovery codes in a row as well', async () => {
    const email = 'falsche-codes@nord.example.de'

    await leader(email)

    const { backupCodes } = await setUpApp(email)

    for (let attempt = 1; attempt <= 10; attempt += 1) {
      await post('/two-factor/verify-backup-code', await codeAsked(email))
        .send({ code: 'falsch-0000' })
        .expect(401)
    }

    const held = await post('/two-factor/verify-backup-code', await codeAsked(email)).send({
      code: backupCodes[0],
    })

    expect(held.status).toBe(429)
  })
})

/**
 * The second factor itself, past the sign in (opengewerk-haustechnik#360):
 * whoever has a session and knows the password, but not the phone, gets no
 * copy of the app, cannot switch it off and makes no recovery codes of their
 * own. The codes are new only after the password and the code from the app,
 * as a sign in asks for both, and the account is told.
 */
describe('the second factor of an account', () => {
  it('is not read, switched off or renewed with a session and the password alone', async () => {
    const email = 'nur-passwort@nord.example.de'

    await leader(email)
    const { totpUri, backupCodes } = await setUpApp(email)
    const cookies = await withCode(email, totpUri)
    const before = told.length

    await post('/two-factor/get-totp-uri', cookies).send({ password }).expect(404)
    await post('/two-factor/disable', cookies).send({ password }).expect(404)

    const refused = await post('/two-factor/generate-backup-codes', cookies)
      .send({ password })
      .expect(403)

    expect((refused.body as { code?: string }).code).toBe('RECONFIRMATION_REQUIRED')
    expect(told).toHaveLength(before)

    // The app still asks at the sign in, and the codes of before still open.
    await codeAsked(email)
    await post('/two-factor/verify-backup-code', await codeAsked(email))
      .send({ code: backupCodes[0] })
      .expect(200)
  })

  it('makes new recovery codes after the password and the code, once, and tells the account', async () => {
    const email = 'neue-codes@nord.example.de'
    const userId = await leader(email)
    const { totpUri, backupCodes } = await setUpApp(email)
    const cookies = await withCode(email, totpUri)
    const before = told.length

    await post('/reconfirm', cookies)
      .send({ password, code: await currentCode(totpUri) })
      .expect(200)

    const renewed = await post('/two-factor/generate-backup-codes', cookies)
      .send({ password })
      .expect(200)
    const fresh = (renewed.body as { backupCodes: string[] }).backupCodes

    expect(fresh).toHaveLength(backupCodes.length)
    await waitForTold(before + 1)
    expect(told.slice(before)).toEqual([{ id: userId, email, name: 'Lena Leitung' }])

    // The confirmation is spent with the first set.
    await post('/two-factor/generate-backup-codes', cookies).send({ password }).expect(403)

    // The old codes are gone, the new ones open.
    await post('/two-factor/verify-backup-code', await codeAsked(email))
      .send({ code: backupCodes[1] })
      .expect(401)
    await post('/two-factor/verify-backup-code', await codeAsked(email))
      .send({ code: fresh[0] })
      .expect(200)
  })

  /**
   * A session says it carries a second factor, not which code gave it, so
   * one opened with a code of the old set would keep the leading role for as
   * long as it is used. With the new set every other session of the account
   * ends, and what it had open in a tenant is closed.
   */
  it('ends every other session of the account with new recovery codes, the one an old code opened included', async () => {
    const email = 'alte-codes@nord.example.de'
    const userId = await leader(email)
    const { totpUri, backupCodes } = await setUpApp(email)
    const recovered = cookiesOf(
      await post('/two-factor/verify-backup-code', await codeAsked(email))
        .send({ code: backupCodes[0] })
        .expect(200),
    )

    expect(await reach(recovered)).toEqual(allowed)

    const here = await withCode(email, totpUri)

    await post('/reconfirm', here)
      .send({ password, code: await currentCode(totpUri) })
      .expect(200)
    await post('/two-factor/generate-backup-codes', here).send({ password }).expect(200)

    expect(await reach(recovered)).toEqual(signedOut)
    expect(await reach(here)).toEqual(allowed)

    const { rows } = await admin.query<{ open: number; renewed: number }>(
      `select count(*) filter (where t.ended_at is null)::int as open,
              count(*) filter (where exists (
                select 1 from audit_entries a
                 where a.table_name = 'tenant_sessions' and a.record_id = t.id
                   and a.field = 'ended_at' and a.reason = 'recovery-codes.renew'))::int as renewed
         from tenant_sessions t
        where t.user_id = $1`,
      [userId],
    )

    // The one of `here`, chosen after the renewal, is the only one open.
    expect(rows).toEqual([{ open: 1, renewed: 1 }])
  })

  /**
   * Setting the app up ends the sessions of the account that began with the
   * password alone (opengewerk-haustechnik#360), and what one of them had open
   * in a tenant ends with it, at once and under the reason of the app
   * (opengewerk#1029). Until then it stayed open, and the sweep of sessions
   * would later have closed it as one that ran out. One that had run out
   * already ends when it did and as run out, as the sweep would have closed
   * it (opengewerk#1030).
   */
  it('ends the work of a session the app ends, at once and named after the app, and of one that ran out when it did', async () => {
    const email = 'app-ende@nord.example.de'
    const userId = await leader(email)
    const other = await withPassword(email)

    await instance.chooseTenant(other, north.id)

    const running = await withPassword(email)

    await instance.chooseTenant(running, north.id)
    await admin.query(
      `update tenant_sessions set started_at = now() - interval '90 minutes' where user_id = $1`,
      [userId],
    )

    // The first ran out half an hour ago, after its stretch began an hour
    // before, and its stretch ends then, not now.
    const ran = await admin.query<{ expires_at: Date }>(
      `update auth_sessions set expires_at = now() - interval '30 minutes'
        where id = (select id from auth_sessions
                     where user_id = $1 and active_tenant_id is not null
                     order by created_at limit 1)
       returning expires_at`,
      [userId],
    )

    await setUpApp(email)

    const { rows } = await admin.query<{ reason: string | null; ended: Date | null }>(
      `select a.reason, t.ended_at as ended
         from tenant_sessions t
         left join audit_entries a
           on a.table_name = 'tenant_sessions' and a.record_id = t.id and a.field = 'ended_at'
        where t.user_id = $1
        order by t.ended_at`,
      [userId],
    )

    expect(rows.map((row) => row.reason)).toEqual(['session.expire', 'second-factor.app'])
    expect(rows[0]?.ended).toEqual(ran.rows[0]?.expires_at)
  })

  /**
   * Set up in a session that works in a tenant, the app makes better-auth
   * write a new session in its place that takes the tenant along. The work
   * goes on in it, so it opens a stretch of its own as the old one's closes,
   * and signing out closes that one (opengewerk#1029).
   */
  it('keeps the work going in the session that takes over when the app is set up in a tenant', async () => {
    const email = 'app-im-betrieb@nord.example.de'
    const userId = await leader(email)
    const signedIn = await withPassword(email)

    await instance.chooseTenant(signedIn, north.id)

    const started = await post('/two-factor/enable', signedIn).send({ password }).expect(200)
    const { totpURI } = started.body as { totpURI: string }
    const confirmed = cookiesOf(
      await post('/two-factor/verify-totp', signedIn)
        .send({ code: await currentCode(totpURI) })
        .expect(200),
    )
    const open = async () =>
      (
        await admin.query<{ alive: boolean }>(
          `select exists (select 1 from auth_sessions s where s.id = t.session_id) as alive
             from tenant_sessions t
            where t.user_id = $1 and t.ended_at is null`,
          [userId],
        )
      ).rows

    expect(await open()).toEqual([{ alive: true }])

    await instance
      .http()
      .post('/auth/sign-out')
      .set('cookie', confirmed)
      .set('origin', origin)
      .expect(201)

    expect(await open()).toEqual([])
  })

  /**
   * Choosing the tenant asks whether the person still works there; the stretch
   * a session that takes over opens asks the same, or a session kept past the
   * last day would write a new start of work into the tenant's log.
   */
  it('opens no stretch for the session that takes over once the access has ended', async () => {
    const email = 'app-nach-ende@nord.example.de'
    const userId = await leader(email)
    const signedIn = await withPassword(email)

    await instance.chooseTenant(signedIn, north.id)
    await admin.query(
      `update memberships set last_day = current_date - 1 where user_id = $1 and tenant_id = $2`,
      [userId, north.id],
    )

    const started = await post('/two-factor/enable', signedIn).send({ password }).expect(200)
    const { totpURI } = started.body as { totpURI: string }

    await post('/two-factor/verify-totp', signedIn)
      .send({ code: await currentCode(totpURI) })
      .expect(200)

    const { rows } = await admin.query<{ open: number }>(
      'select count(*) filter (where ended_at is null)::int as open from tenant_sessions where user_id = $1',
      [userId],
    )

    expect(rows).toEqual([{ open: 0 }])
  })

  it('makes no new recovery codes for a day after a reset of the password', async () => {
    const email = 'zurueckgesetzt@nord.example.de'
    const userId = await leader(email)
    const { totpUri } = await setUpApp(email)
    const cookies = await withCode(email, totpUri)

    await database.forInstance((tx) => noteChange(tx, 'password-reset', userId, new Date()), userId)
    await post('/reconfirm', cookies)
      .send({ password, code: await currentCode(totpUri) })
      .expect(200)

    const refused = await post('/two-factor/generate-backup-codes', cookies)
      .send({ password })
      .expect(403)

    expect((refused.body as { code?: string }).code).toBe('PASSWORD_RECENTLY_RESET')
  })
})

/** The notice is not awaited by the route; it has arrived once the list is this long. */
async function waitForTold(length: number): Promise<void> {
  for (let tries = 0; tries < 50 && told.length < length; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

describe('work that cannot be closed when the app is set up', () => {
  /**
   * Makes every close of work under one reason fail while `run` runs, and hands
   * back what the server logged meanwhile.
   */
  async function whileClosingFails(
    reason: string,
    run: () => Promise<unknown>,
  ): Promise<unknown[][]> {
    const forTenant = instance.database.forTenant.bind(instance.database)
    const logged: unknown[][] = []
    const failing = vi
      .spyOn(instance.database, 'forTenant')
      .mockImplementation(((
        identity: Parameters<Database['forTenant']>[0],
        work: Parameters<Database['forTenant']>[1],
      ) =>
        identity.reason === reason
          ? Promise.reject(new Error('closing failed'))
          : forTenant(identity, work)) as unknown as Database['forTenant'])
    const said = vi.spyOn(console, 'error').mockImplementation((...line: unknown[]) => {
      logged.push(line)
    })

    try {
      await run()
    } finally {
      failing.mockRestore()
      said.mockRestore()
    }

    return logged
  }

  /** Each stretch of work of the account that ended: why, by whom, and whether between the two times. */
  async function endedBy(userId: string, before: string, done: string): Promise<unknown[]> {
    const { rows } = await admin.query(
      `select a.reason, a.user_id as by, t.ended_at between date_trunc('milliseconds', $2::timestamptz) and $3 as "whenItEnded"
         from tenant_sessions t
         join audit_entries a
           on a.table_name = 'tenant_sessions' and a.record_id = t.id and a.field = 'ended_at'
        where t.user_id = $1`,
      [userId, before, done],
    )

    return rows
  }

  it('still sets the app up, and the pass closes it as what ended it (#1403)', async () => {
    const email = 'app-schliessen@nord.example.de'
    const userId = await leader(email)

    const other = await withPassword(email)

    await instance.chooseTenant(other, north.id)

    const before = await databaseTime(admin)
    // `setUpApp` expects every step to answer 200.
    const logged = await whileClosingFails('second-factor.app', () => setUpApp(email))
    const done = await databaseTime(admin)

    expect(logged).not.toHaveLength(0)
    expect(await endedBy(userId, before, done)).toEqual([])

    await sweepSignIns(instance.database)

    expect(await endedBy(userId, before, done)).toEqual([
      { reason: 'second-factor.app', by: userId, whenItEnded: true },
    ])
  })

  it.each([
    ['the password alone', false],
    // As with a passkey. better-auth ends that one itself, in a hook of its own.
    ['a second factor', true],
  ])(
    'answers in time while the log is busy, and tells it later, signed in with %s (#1424)',
    async (_, secondFactor) => {
      const email = `app-belegt-${secondFactor ? 'zwei' : 'eins'}@nord.example.de`
      const userId = await leader(email)
      const signedIn = await withPassword(email)

      await instance.chooseTenant(signedIn, north.id)
      await admin.query('update auth_sessions set second_factor = $2 where user_id = $1', [
        userId,
        secondFactor,
      ])

      const { totpURI } = (
        await post('/two-factor/enable', signedIn).send({ password }).expect(200)
      ).body as { totpURI: string }
      const code = await currentCode(totpURI)
      const inTheLog = async () =>
        (
          await admin.query<{ open: number; changes: number }>(
            `select (select count(*)::int from tenant_sessions
                    where user_id = $1 and ended_at is null) as open,
                  (select count(*)::int from second_factor_changes where user_id = $1) as changes`,
            [userId],
          )
        ).rows[0]
      const blocking = await admin.connect()
      let took: number
      let goesOn: string

      try {
        await blocking.query('begin')
        await blocking.query('select 1 from audit_chains where tenant_id = $1 for update', [
          north.id,
        ])

        const began = Date.now()

        const answer = await post('/two-factor/verify-totp', signedIn).send({ code }).expect(200)

        took = Date.now() - began
        goesOn = /session_token=([^.;]+)/.exec(cookiesOf(answer))?.[1] ?? ''
        // The stretch of the old session, and nothing of the new one yet.
        expect(await inTheLog()).toEqual({ open: 1, changes: 0 })
      } finally {
        await blocking.query('rollback')
        blocking.release()
      }

      // Ten seconds where each hook of the request took a time of its own.
      expect(took).toBeLessThan(8_000)
      await vi.waitFor(async () => {
        expect(await inTheLog()).toEqual({ open: 1, changes: 1 })

        // The one that is open is of the session the answer signed in. Until
        // it is, that may be the one of the session before.
        const { rows } = await admin.query(
          `select 1 from tenant_sessions t join auth_sessions s on s.id = t.session_id
          where t.user_id = $1 and t.ended_at is null and s.token = $2`,
          [userId, goesOn],
        )

        expect(rows).toHaveLength(1)
      })
    },
    30_000,
  )

  it('still signs in with the code from the app, and the pass closes what that ended (#1403)', async () => {
    const email = 'code-schliessen@nord.example.de'
    const userId = await leader(email)
    const { totpUri } = await setUpApp(email)
    const old = await withCode(email, totpUri)

    await instance.chooseTenant(old, north.id)
    // As one from before the account had the app.
    await admin.query('update auth_sessions set second_factor = false where user_id = $1', [userId])

    const before = await databaseTime(admin)
    const logged = await whileClosingFails('session.second-factor', () => withCode(email, totpUri))
    const done = await databaseTime(admin)

    expect(logged).not.toHaveLength(0)
    expect(await endedBy(userId, before, done)).toEqual([])

    await sweepSignIns(instance.database)

    expect(await endedBy(userId, before, done)).toEqual([
      { reason: 'session.second-factor', by: userId, whenItEnded: true },
    ])
  })
})
