import type { TenantId } from '@opengewerk/platform-domain'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { newId } from '../database/identifier.js'
import { addressNeedsMail } from './address-confirmation.js'
import { authenticationPath, disabledPaths } from './authentication.js'
import {
  cookiesOf,
  type ProbeFoundation,
  probeFoundation,
  type ProbeInstance,
  probeInstance,
  probeOrigin as origin,
  waitingForALock,
  whileHeld,
  whileRefusing,
} from './probe-application.js'
import { addStaffMember } from './staff.js'

/**
 * Name and address of one's own account, under "Konto"
 * (opengewerk-haustechnik#128): changed only after confirming again with the
 * password, written into the log of every tenant the account works in, and a
 * link to a new password ends with the address it went to.
 */

const north = { id: newId<'tenant'>(), name: 'Mandant Nord' }
const south = { id: newId<'tenant'>(), name: 'Mandant Süd' }

const password = 'ein-ordentlich-langes-passwort'

/** In both tenants: an account nobody but the person corrects. */
const both = { email: 'beide@example.de', name: 'Bea Beide' }
/** Somebody else, whose address the first may not take. */
const other = { email: 'andere@example.de', name: 'Anna Andere' }

let foundation: ProbeFoundation
let admin: Pool
let instance: ProbeInstance
const userIds = new Map<string, string>()

function http() {
  return instance.http()
}

function idOf(person: { readonly email: string }): string {
  return userIds.get(person.email) ?? ''
}

async function signIn(email: string): Promise<string> {
  const answer = await http()
    .post(`${authenticationPath}/sign-in/email`)
    .set('origin', origin)
    .send({ email, password })
    .expect(200)

  return cookiesOf(answer)
}

function reconfirm(cookies: string) {
  return http()
    .post(`${authenticationPath}/reconfirm`)
    .set('cookie', cookies)
    .set('origin', origin)
    .send({ password })
    .expect(200)
}

function change(cookies: string, body: object) {
  return http().patch('/auth/account').set('cookie', cookies).set('origin', origin).send(body)
}

async function accountOf(userId: string): Promise<{ name: string; email: string }> {
  const { rows } = await admin.query<{ name: string; email: string }>(
    'select name, email from auth_users where id = $1',
    [userId],
  )

  return rows[0] as { name: string; email: string }
}

/** What the log of a tenant says about the corrections of an account, with the reason. */
async function logged(
  tenantId: TenantId,
  field: string,
): Promise<{ new_value: string | null; reason: string | null }[]> {
  const { rows } = await admin.query<{ new_value: string | null; reason: string | null }>(
    `select new_value, reason
       from audit_entries
      where tenant_id = $1 and table_name = 'account_corrections' and field = $2
      order by sequence`,
    [tenantId, field],
  )

  return rows
}

async function openResetsOf(userId: string): Promise<number> {
  const { rows } = await admin.query<{ count: number }>(
    `select count(*)::int as count from auth_verifications
      where value = $1 and identifier like 'reset-password%'`,
    [userId],
  )

  return rows[0]?.count ?? 0
}

beforeAll(async () => {
  foundation = await probeFoundation()
  admin = await foundation.kit.connect()
  await foundation.empty()
  await foundation.tenants(admin, [north, south])
  instance = await probeInstance(foundation.kit.applicationDatabaseUrl())

  for (const [person, tenantId] of [
    [both, north.id],
    [both, south.id],
    [other, north.id],
  ] as const) {
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      ...person,
      password,
      tenantId,
      roles: ['member'],
    })

    userIds.set(person.email, userId)
  }
})

afterAll(async () => {
  await instance.close()
  await foundation.kit.resetSchema(admin)
  await admin.end()
  foundation.remove()
})

describe('changing the own account', () => {
  it('is refused without confirming again, and changes nothing', async () => {
    const cookies = await signIn(both.email)

    const refused = await change(cookies, { name: 'Bea Ohne-Bestätigung' }).expect(403)

    expect((refused.body as { message: string }).message).toBe(
      'Eigene Angaben ändern sich erst nach der Bestätigung mit Passwort und Code.',
    )
    expect(await accountOf(idOf(both))).toEqual({ name: both.name, email: both.email })
    expect(await logged(north.id, 'name_after')).toEqual([])
  })

  it('works after confirming, and goes into the log of every tenant of the account', async () => {
    const cookies = await signIn(both.email)

    await reconfirm(cookies)
    const changed = await change(cookies, { name: '  Bea Neuname  ' }).expect(200)

    expect(changed.body).toEqual({ name: 'Bea Neuname', email: both.email, pending: null })
    expect(await accountOf(idOf(both))).toEqual({ name: 'Bea Neuname', email: both.email })

    // In both tenants, as the person, with the reason of the route. A new
    // address waits for its link and is written by it (`address-confirmation`).
    for (const tenantId of [north.id, south.id]) {
      expect(await logged(tenantId, 'name_after')).toEqual([
        { new_value: 'Bea Neuname', reason: 'account.own' },
      ])
    }

    // And the confirmation is spent: the next change needs the password again.
    await change(cookies, { name: 'Bea Zweimal' }).expect(403)
    expect((await accountOf(idOf(both))).name).toBe('Bea Neuname')
  })

  it('needs no confirmation for what changes nothing, and writes no entry', async () => {
    const cookies = await signIn(both.email)
    const before = await logged(north.id, 'name_after')

    await change(cookies, { name: 'Bea Neuname' }).expect(200)

    expect(await logged(north.id, 'name_after')).toEqual(before)
  })

  it('keeps its address without a mail server of the instance, and says why', async () => {
    const cookies = await signIn(other.email)

    await reconfirm(cookies)
    const refused = await change(cookies, { email: 'anna.neu@example.de' }).expect(409)

    expect((refused.body as { message: string }).message).toBe(addressNeedsMail)
    expect(await accountOf(idOf(other))).toEqual({ name: other.name, email: other.email })
    expect(await logged(north.id, 'email_before')).not.toContainEqual(
      expect.objectContaining({ new_value: other.email }),
    )
  })

  it('takes no empty name and no address without an at sign', async () => {
    const cookies = await signIn(other.email)

    await reconfirm(cookies)
    await change(cookies, { name: '   ' }).expect(400)
    await change(cookies, { email: 'keine-adresse' }).expect(400)
    await change(cookies, {}).expect(400)
    await change(cookies, { name: 7 }).expect(400)

    // Refused before the confirmation was looked at, so it still holds.
    await change(cookies, { name: 'Anna Anders' }).expect(200)
    expect((await accountOf(idOf(other))).name).toBe('Anna Anders')
  })

  it('leaves an address confirmed at the same moment as it is (#1447)', async () => {
    const cookies = await signIn(other.email)

    await reconfirm(cookies)

    const moved = 'anna.umgezogen@example.de'
    // The new address, as `confirmAddress` sets it: written, not committed.
    const confirming = await admin.connect()

    try {
      await confirming.query('begin')
      await confirming.query('update auth_users set email = $1 where id = $2', [moved, idOf(other)])

      const changing = change(cookies, { name: 'Anna Umgezogen' }).then((answer) => answer)

      await waitingForALock(admin, 1)
      await confirming.query('commit')

      const answer = await changing

      expect(answer.status).toBe(200)
      expect(answer.body).toMatchObject({ name: 'Anna Umgezogen', email: moved })
      expect(await accountOf(idOf(other))).toEqual({ name: 'Anna Umgezogen', email: moved })
    } finally {
      confirming.release(true)
      await admin.query('update auth_users set email = $1 where id = $2', [
        other.email,
        idOf(other),
      ])
    }
  })

  it('leaves the same name standing that somebody else wrote while the log refused it', async () => {
    const cookies = await signIn(other.email)

    await reconfirm(cookies)

    const answers: Promise<unknown>[] = []

    await whileRefusing(admin, 'insert', 'account_corrections', () =>
      whileHeld(admin, 'insert', 'account_corrections', async (release) => {
        const refused = change(cookies, { name: 'Anna Zugleich' }).then((answer) => answer)

        await waitingForALock(admin, 1)

        const theirs = admin.query('update auth_users set name = $1 where id = $2', [
          'Anna Zugleich',
          idOf(other),
        ])

        answers.push(refused, theirs)
        await waitingForALock(admin, 2)
        await release()
        expect((await refused).status).toBe(500)
        await theirs
      }),
    )
    await Promise.allSettled(answers)

    expect((await accountOf(idOf(other))).name).toBe('Anna Zugleich')
  })

  it('is written nowhere when the log of one of several tenants refuses it', async () => {
    const cookies = await signIn(both.email)
    const before = await accountOf(idOf(both))
    const written = [await logged(north.id, 'name_after'), await logged(south.id, 'name_after')]

    // The one that comes last, so that the other has its entry by then.
    const [, last] = [north.id, south.id].sort()

    await reconfirm(cookies)
    await whileRefusing(
      admin,
      'insert',
      'account_corrections',
      async () => {
        expect((await change(cookies, { name: 'Bea Halb' })).status).toBe(500)
      },
      last,
    )

    expect(await accountOf(idOf(both))).toEqual(before)
    expect([await logged(north.id, 'name_after'), await logged(south.id, 'name_after')]).toEqual(
      written,
    )
  })

  it('gives up on a busy log within seconds, and changes nothing', async () => {
    const cookies = await signIn(other.email)
    const before = await accountOf(idOf(other))

    await reconfirm(cookies)
    await whileHeld(admin, 'insert', 'account_corrections', async () => {
      const since = Date.now()

      expect((await change(cookies, { name: 'Anna Wartet' })).status).toBe(503)
      // Five are promised, and the rest is the way there and back.
      expect(Date.now() - since).toBeLessThan(8_000)
    })

    expect(await accountOf(idOf(other))).toEqual(before)
  }, 15_000)

  it('ends no link to a new password with a name', async () => {
    await http()
      .post(`${authenticationPath}/request-password-reset`)
      .set('origin', origin)
      .send({ email: other.email })
      .expect(200)
    await vi.waitFor(async () => {
      expect(await openResetsOf(idOf(other))).toBe(1)
    })

    const cookies = await signIn(other.email)

    await reconfirm(cookies)
    await change(cookies, { name: 'Anna Nochmal' }).expect(200)
    expect(await openResetsOf(idOf(other))).toBe(1)
  })

  it('cannot be reached without a session', async () => {
    await change('', { name: 'Niemand' }).expect(401)
  })
})

/**
 * better-auth brings routes of its own for much of what an account is, and
 * each that is reachable is a way past the confirmation and the log of the
 * routes of ours (opengewerk-haustechnik#360). So every route it still
 * answers stands in a list here, and a new one, from an update or a plugin,
 * makes this test red until somebody has looked at it.
 */
describe('the routes of better-auth', () => {
  it('rename nobody: /update-user is not there, and the name and the log stay', async () => {
    // The address as the tests above left it.
    const before = await accountOf(idOf(other))
    const cookies = await signIn(before.email)
    const entries = (await logged(north.id, 'name_after')).length

    await http()
      .post(`${authenticationPath}/update-user`)
      .set('cookie', cookies)
      .set('origin', origin)
      .send({ name: 'Unter falschem Namen' })
      .expect(404)

    expect(await accountOf(idOf(other))).toEqual(before)
    expect(await logged(north.id, 'name_after')).toHaveLength(entries)
  })

  it('answer for none of the paths switched off, with a session or without', async () => {
    const cookies = await signIn((await accountOf(idOf(other))).email)

    for (const path of disabledPaths) {
      for (const method of ['get', 'post'] as const) {
        await http()
          [method](`${authenticationPath}${path}`)
          .set('cookie', cookies)
          .set('origin', origin)
          .send(method === 'post' ? { password } : undefined)
          .expect(404)
      }
    }
  })

  it('are reachable only as far as the list says', () => {
    const reachable = Object.values(
      instance.authentication.api as Record<
        string,
        {
          path?: string
          options?: { method?: string | string[]; metadata?: { SERVER_ONLY?: boolean } }
        }
      >,
    )
      .filter((endpoint) => endpoint.path && !endpoint.options?.metadata?.SERVER_ONLY)
      .filter((endpoint) => !disabledPaths.includes(endpoint.path ?? ''))
      .flatMap((endpoint) => {
        const methods = endpoint.options?.method ?? []

        return (Array.isArray(methods) ? methods : [methods]).map(
          (method) => `${method} ${endpoint.path ?? ''}`,
        )
      })
      .sort()

    // The two with a parameter, which better-auth cannot switch off by name,
    // are on the list of the switched off as well: the handler in front of it
    // answers them (`authenticationHandler`).
    expect(reachable).toEqual([
      'GET /error',
      'GET /get-session',
      'GET /ok',
      'GET /passkey/generate-authenticate-options',
      'GET /passkey/generate-register-options',
      'POST /change-password',
      'POST /get-session',
      'POST /passkey/verify-authentication',
      'POST /passkey/verify-registration',
      'POST /reconfirm',
      'POST /request-password-reset',
      'POST /reset-password',
      'POST /sign-in/email',
      'POST /two-factor/enable',
      'POST /two-factor/generate-backup-codes',
      'POST /two-factor/verify-backup-code',
      'POST /two-factor/verify-totp',
    ])
  })
})
