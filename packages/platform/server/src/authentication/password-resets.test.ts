import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { newId } from '../database/identifier.js'
import { authenticationPath } from './authentication.js'
import { hashToken } from './invitation.js'
import type { ResetRequester } from './notices.js'
import { waitingAfterReset, waitsAfterReset } from './password-resets.js'
import {
  type ProbeFoundation,
  probeFoundation,
  type ProbeInstance,
  probeInstance,
  probeOrigin as origin,
  waitingForALock,
  whileHeld,
  whileRefusing,
} from './probe-application.js'
import { addStaffMember, replacePassword } from './staff.js'
import { finishTelling, noteChange } from './told-tenants.js'

/**
 * Every new password stands in the log of every tenant the account works in,
 * and an account sets up no second factor for a day after one
 * (opengewerk-haustechnik#360).
 *
 * The link to a new password goes out through the mail server of the
 * instance, and whoever runs the instance sets that up. What is held here is
 * that whoever leads a tenant sees each reset, through the link or on the
 * command line, when and whose and never with the link, and that whoever
 * chose the new password does not give the account an app or a passkey of
 * their own before anybody could notice.
 */

const north = { id: newId<'tenant'>(), name: 'Mandant Nord' }
const south = { id: newId<'tenant'>(), name: 'Mandant Süd' }
const first = 'das-erste-lange-passwort'
const second = 'das-zweite-lange-passwort'

let foundation: ProbeFoundation
let admin: Pool
let instance: ProbeInstance

/** What the mail with the link got. */
const links: { requester: ResetRequester; token: string }[] = []

function http() {
  return instance.http()
}

/** Somebody who works in both tenants, and their id. */
async function person(email: string): Promise<string> {
  for (const tenantId of [north.id, south.id]) {
    await addStaffMember(instance.authentication, instance.database, {
      email,
      name: 'Paula Passwort',
      password: first,
      tenantId,
      roles: ['member'],
    })
  }

  const { rows } = await admin.query<{ id: string }>('select id from auth_users where email = $1', [
    email,
  ])

  return rows[0]?.id ?? ''
}

/** A new password through the link, as the form after the mail sends it. */
async function resetThroughTheLink(email: string): Promise<string> {
  await http()
    .post(`${authenticationPath}/request-password-reset`)
    .set('origin', origin)
    .send({ email })
    .expect(200)
  await vi.waitFor(() => {
    expect(links.at(-1)?.requester.email).toBe(email)
  })

  const token = links.at(-1)?.token ?? ''

  await http()
    .post(`${authenticationPath}/reset-password`)
    .set('origin', origin)
    .send({ token, newPassword: second })
    .expect(200)

  return token
}

/** The resets each tenant keeps of a person, by tenant. */
async function resetsOf(userId: string): Promise<Record<string, number>> {
  const { rows } = await admin.query<{ tenant_id: string; count: string }>(
    `select tenant_id, count(*) as count from password_resets where user_id = $1
      group by tenant_id`,
    [userId],
  )

  return Object.fromEntries(rows.map((row) => [row.tenant_id, Number(row.count)]))
}

/** How many changes are still to be told to a tenant. */
async function notesLeft(): Promise<number> {
  const { rows } = await admin.query<{ count: number }>(
    `select count(*)::int as count from auth_verifications
      where id like 'password-reset:%' or id like 'second-factor-app:%'`,
  )

  return rows[0]?.count ?? 0
}

function post(path: string, cookies: string) {
  return http().post(`${authenticationPath}${path}`).set('cookie', cookies).set('origin', origin)
}

beforeAll(async () => {
  foundation = await probeFoundation()
  admin = await foundation.kit.connect()
  await foundation.empty()
  await foundation.tenants(admin, [north, south])

  instance = await probeInstance(foundation.kit.applicationDatabaseUrl(), {
    secret: 'r'.repeat(64),
    passwordResetMail: (requester, token) => {
      links.push({ requester, token })

      return Promise.resolve()
    },
  })
})

afterAll(async () => {
  await instance.close()
  await foundation.kit.resetSchema(admin)
  await admin.end()
  foundation.remove()
})

describe('a NUL in what a client sends to better-auth (opengewerk#1143)', () => {
  it('is refused as a mistake of the client before the database sees it', async () => {
    // Without a NUL, better-auth looks the token up and does not find it.
    const unknown = await http()
      .post(`${authenticationPath}/reset-password`)
      .set('origin', origin)
      .send({ token: 'abcdef', newPassword: second })
      .expect(400)

    expect(unknown.body).toMatchObject({ code: 'INVALID_TOKEN' })

    const inBody = await http()
      .post(`${authenticationPath}/reset-password`)
      .set('origin', origin)
      .send({ token: 'abc\u0000def', newPassword: second })
      .expect(400)

    expect(inBody.body).toMatchObject({
      code: 'NUL_IN_TEXT',
      message: 'Die Angaben passen nicht zum Datenmodell.',
    })

    // better-auth reads the token from the query as well.
    const inQuery = await http()
      .post(`${authenticationPath}/reset-password`)
      .query({ token: 'abc\u0000def' })
      .set('origin', origin)
      .send({ newPassword: second })
      .expect(400)

    expect(inQuery.body).toMatchObject({ code: 'NUL_IN_TEXT' })
  })

  it('lets a password with a NUL through, which reaches the database only as its hash', async () => {
    // Nothing refused such a password before, and an account that has one
    // keeps signing in with it.
    const email = 'nora@nord.example.de'
    const withNul = 'ein-langes\u0000passwort'

    await addStaffMember(instance.authentication, instance.database, {
      email,
      name: 'Nora Null',
      password: withNul,
      tenantId: north.id,
      roles: ['member'],
    })

    await http()
      .post(`${authenticationPath}/sign-in/email`)
      .set('origin', origin)
      .send({ email, password: withNul })
      .expect(200)
  })
})

describe('a new password in the log of every tenant', () => {
  it('stands there once it came through the link, whose and when, and never with the token', async () => {
    const pia = await person('pia@nord.example.de')
    const token = await resetThroughTheLink('pia@nord.example.de')

    expect(await resetsOf(pia)).toEqual({ [north.id]: 1, [south.id]: 1 })

    const { rows: entries } = await admin.query<{
      tenant_id: string
      user_id: string | null
      reason: string | null
      field: string
    }>(
      `select tenant_id, user_id, reason, field from audit_entries
        where table_name = 'password_resets' and operation = 'insert'`,
    )

    expect(new Set(entries.map((entry) => entry.tenant_id))).toEqual(new Set([north.id, south.id]))
    expect(
      new Set(entries.map((entry) => `${String(entry.user_id)} ${String(entry.reason)}`)),
    ).toEqual(new Set([`${pia} password.reset`]))
    expect(entries.map((entry) => entry.field)).toContain('reset_at')

    // Neither in the rows nor anywhere in the log of either tenant.
    const everything = JSON.stringify([
      (await admin.query('select * from password_resets')).rows,
      (await admin.query('select * from audit_entries')).rows,
    ])

    expect(token).not.toBe('')
    expect(everything).not.toContain(token)
  })

  it('stands there as well once it was set on the command line', async () => {
    const otto = await person('otto@nord.example.de')

    expect(
      await replacePassword(instance.authentication, instance.database, {
        email: 'otto@nord.example.de',
        password: second,
      }),
    ).toBe(true)
    expect(await resetsOf(otto)).toEqual({ [north.id]: 1, [south.id]: 1 })
  })

  it('stands there for the first password of an account as well', async () => {
    const paul = await person('paul@nord.example.de')

    await admin.query(`delete from auth_accounts where user_id = $1`, [paul])
    await resetThroughTheLink('paul@nord.example.de')

    expect(await resetsOf(paul)).toEqual({ [north.id]: 1, [south.id]: 1 })
    expect(await notesLeft()).toBe(0)
  })

  /** Runs this with the log of a tenant held by somebody who saves something large there. */
  async function whileBusy(tenantId: string, run: () => Promise<void>): Promise<void> {
    const blocking = await admin.connect()

    try {
      await blocking.query('begin')
      await blocking.query('select 1 from audit_chains where tenant_id = $1 for update', [tenantId])
      await run()
    } finally {
      await blocking.query('rollback')
      blocking.release()
    }
  }

  it('does not keep the person waiting for a busy log, and still blocks a second factor (#1424)', async () => {
    const email = 'belegt@nord.example.de'
    const busy = await person(email)
    const uninvolved = await person('unbeteiligt@nord.example.de')

    // Three devices at work there, whose sessions the new password ends.
    for (let device = 0; device < 3; device += 1) {
      await instance.chooseTenant(await instance.signIn(email, first), north.id)
    }

    await whileBusy(north.id, async () => {
      const began = Date.now()

      await resetThroughTheLink(email)

      expect(Date.now() - began).toBeLessThan(8_000)
      // No tenant knows of it yet, and the day has begun all the same.
      expect(await resetsOf(busy)).toEqual({})
      expect(await waitsAfterReset(instance.database, busy)).toBe(true)
      expect(await waitsAfterReset(instance.database, uninvolved)).toBe(false)
      expect(await instance.signIn(email, second)).not.toBe('')
    })

    await vi.waitFor(async () => {
      expect(await resetsOf(busy)).toEqual({ [north.id]: 1, [south.id]: 1 })
    })
    await vi.waitFor(async () => {
      expect(await notesLeft()).toBe(0)
    })
  }, 30_000)

  it.each(['link', 'command line'])(
    'is made up for by the pass where a log refused it, once in each tenant: %s (#1424)',
    async (way) => {
      const email = `nachgeholt-${way === 'link' ? 'link' : 'befehl'}@nord.example.de`
      const late = await person(email)
      const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)

      try {
        await whileRefusing(
          admin,
          'insert',
          'password_resets',
          async () => {
            if (way === 'link') {
              await resetThroughTheLink(email)
            } else {
              expect(
                await replacePassword(instance.authentication, instance.database, {
                  email,
                  password: second,
                }),
              ).toBe(true)
            }

            await expect(finishTelling(instance.database)).rejects.toThrow()
          },
          north.id,
        )
        expect(said).toHaveBeenCalled()
      } finally {
        said.mockRestore()
      }

      // The other tenant has it, once, although the pass came by there again.
      expect(await resetsOf(late)).toEqual({ [south.id]: 1 })

      const joined = newId<'tenant'>()

      await foundation.tenants(admin, [{ id: joined, name: `Mandant ${way}` }])
      await addStaffMember(instance.authentication, instance.database, {
        email,
        name: 'Paula Passwort',
        password: first,
        tenantId: joined,
        roles: ['member'],
      })
      await finishTelling(instance.database)

      // Not the tenant joined after it, which it never concerned.
      expect(await resetsOf(late)).toEqual({ [north.id]: 1, [south.id]: 1 })
      expect(await notesLeft()).toBe(0)

      const { rows } = await admin.query<{ times: number }>(
        'select count(distinct reset_at)::int as times from password_resets where user_id = $1',
        [late],
      )

      expect(rows).toEqual([{ times: 1 }])
    },
  )

  it('stands there where the work began within the same millisecond before it (#1424)', async () => {
    const just = await person('eben@nord.example.de')
    const at = new Date()

    await admin.query(
      `update memberships set created_at = $2::timestamptz + interval '400 microseconds'
        where user_id = $1`,
      [just, at.toISOString()],
    )
    await instance.database.forInstance((tx) => noteChange(tx, 'password-reset', just, at), just)
    await finishTelling(instance.database)

    expect(await resetsOf(just)).toEqual({ [north.id]: 1, [south.id]: 1 })
  })

  it('does not stand there for a password changed with the old one', async () => {
    const wim = await person('wim@nord.example.de')
    const cookies = await instance.signIn('wim@nord.example.de', first)

    await post('/change-password', cookies)
      .send({ currentPassword: first, newPassword: second, revokeOtherSessions: true })
      .expect(200)

    expect(await resetsOf(wim)).toEqual({})
  })
})

describe('a second factor after a new password', () => {
  it('is refused for a day, the app and a passkey alike, with the reason', async () => {
    await person('lisa@nord.example.de')
    await resetThroughTheLink('lisa@nord.example.de')

    const cookies = await instance.signIn('lisa@nord.example.de', second)
    const app = await post('/two-factor/enable', cookies)
      .send({ password: second, method: 'totp' })
      .expect(403)

    expect(app.body).toMatchObject({ code: 'PASSWORD_RECENTLY_RESET', message: waitingAfterReset })

    await post('/reconfirm', cookies).send({ password: second }).expect(200)

    const passkey = await http()
      .get(`${authenticationPath}/passkey/generate-register-options`)
      .set('cookie', cookies)
      .set('origin', origin)
      .expect(403)

    expect(passkey.body).toMatchObject({ code: 'PASSWORD_RECENTLY_RESET' })
  })

  it('is set up again once the day is over', async () => {
    const lisa = (
      await admin.query<{ id: string }>('select id from auth_users where email = $1', [
        'lisa@nord.example.de',
      ])
    ).rows[0]?.id

    await admin.query(
      `update password_resets set reset_at = now() - interval '24 hours 1 minute'
        where user_id = $1`,
      [lisa],
    )

    const cookies = await instance.signIn('lisa@nord.example.de', second)

    await post('/two-factor/enable', cookies).send({ password: second, method: 'totp' }).expect(200)
  })

  it('waits as long as the newest reset in any tenant says', async () => {
    const lisa = (
      await admin.query<{ id: string }>('select id from auth_users where email = $1', [
        'lisa@nord.example.de',
      ])
    ).rows[0]?.id

    // One tenant has an old reset and the other a fresh one.
    await admin.query(
      `insert into password_resets (tenant_id, user_id, reset_at) values ($1, $2, now())`,
      [south.id, lisa],
    )

    const cookies = await instance.signIn('lisa@nord.example.de', second)

    await post('/two-factor/enable', cookies).send({ password: second, method: 'totp' }).expect(403)
  })

  it('waits for nobody whose own password was not reset, whoever else in the tenant it was', async () => {
    // Wim works in both tenants, where Lisa's reset is fresh, and changed his
    // password with the old one.
    const cookies = await instance.signIn('wim@nord.example.de', second)

    await post('/two-factor/enable', cookies).send({ password: second, method: 'totp' }).expect(200)
  })
})

describe('an open link to a new password (#1415)', () => {
  /** Asks for a link, and answers its value and the names better-auth keeps it by. */
  async function askedFor(email: string) {
    const userId = await person(email)

    await http()
      .post(`${authenticationPath}/request-password-reset`)
      .set('origin', origin)
      .send({ email })
      .expect(200)
    await vi.waitFor(() => {
      expect(links.at(-1)?.requester.email).toBe(email)
    })

    const { rows } = await admin.query<{ row: string; identifier: string }>(
      'select v::text as row, identifier from auth_verifications v where value = $1',
      [userId],
    )

    return { userId, token: links.at(-1)?.token ?? '', rows }
  }

  function reset(token: string, newPassword = second) {
    return http()
      .post(`${authenticationPath}/reset-password`)
      .set('origin', origin)
      .send({ token, newPassword })
  }

  it.each([
    ['of today', 'paula@nord.example.de', false],
    ['from before the hash', 'paul@nord.example.de', true],
  ])(
    '%s works for one of two at the same moment, whose password counts',
    async (_, email, before) => {
      const { userId, token } = await askedFor(email)

      if (before) {
        await admin.query('update auth_verifications set identifier = $1 where value = $2', [
          `reset-password:${token}`,
          userId,
        ])
      }

      // Through two servers on one database: better-auth lets one after the
      // other within a server. Both hold the link and are about to take it.
      const beside = await probeInstance(foundation.kit.applicationDatabaseUrl(), {
        secret: 'r'.repeat(64),
      })
      const chosen = ['eins', 'zwei'].map((each) => `ein-langes-passwort-${each}`)
      let answers: { status: number }[] = []

      try {
        await whileHeld(admin, 'delete', 'auth_verifications', async (release) => {
          const sent = Promise.all(
            [instance, beside].map((each, index) =>
              each
                .http()
                .post(`${authenticationPath}/reset-password`)
                .set('origin', origin)
                .send({ token, newPassword: chosen[index] }),
            ),
          )

          await waitingForALock(admin, 2)
          await release()
          answers = await sent
        })
      } finally {
        await beside.close()
      }

      const signedIn = await Promise.all(
        chosen.map((each) =>
          http()
            .post(`${authenticationPath}/sign-in/email`)
            .set('origin', origin)
            .send({ email, password: each }),
        ),
      )

      expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 400])
      expect(signedIn.map(({ status }) => status === 200)).toEqual(
        answers.map(({ status }) => status === 200),
      )
    },
  )

  it('is kept by its hash, as an invitation is, and works once', async () => {
    const { token, rows } = await askedFor('lena@nord.example.de')

    expect(token).not.toBe('')
    expect(rows).toHaveLength(1)

    for (const { row, identifier } of rows) {
      expect(row).not.toContain(token)
      expect(identifier).toBe(`reset-password-hash:${hashToken(token)}`)

      // What follows a colon, and the whole of it.
      for (const found of [identifier, ...identifier.split(':')]) {
        expect((await reset(found).expect(400)).body).toMatchObject({ code: 'INVALID_TOKEN' })
      }
    }

    // The link itself works, and once.
    await reset(token).expect(200)
    await reset(token).expect(400)
  })

  it('goes nowhere once the account has another address than the one it was asked for', async () => {
    const email = 'moira@nord.example.de'
    const moved = 'moira.neu@nord.example.de'
    const userId = await person(email)
    const open = async () => {
      const { rows } = await admin.query<{ id: string }>(
        `select id from auth_verifications where value = $1 and identifier like 'reset-password%'`,
        [userId],
      )

      return rows.length
    }

    // Something else kept for the account, which is none of the link's business.
    await admin.query(
      `insert into auth_verifications (id, identifier, value, expires_at)
       values ('beside-the-link', 'beside-the-link', $1, now() + interval '1 hour')`,
      [userId],
    )

    // The new address, as `confirmAddress` sets it: written, not committed.
    const confirming = await admin.connect()

    try {
      await confirming.query('begin')
      await confirming.query('update auth_users set email = $1 where id = $2', [moved, userId])
      await http()
        .post(`${authenticationPath}/request-password-reset`)
        .set('origin', origin)
        .send({ email })
        .expect(200)
      expect(await open()).toBe(1)
      await confirming.query('commit')
    } finally {
      confirming.release(true)
    }

    await vi.waitFor(async () => {
      expect(await open()).toBe(0)
    })

    const { rowCount } = await admin.query(
      `select 1 from auth_verifications where id = 'beside-the-link'`,
    )

    expect(rowCount).toBe(1)

    // The new address gets its link, and by then the old one had its chance.
    await resetThroughTheLink(moved)
    expect(links.map(({ requester }) => requester.email)).not.toContain(email)
  })

  it('works for its hour and not after', async () => {
    const { userId, token } = await askedFor('petra@nord.example.de')
    const { rowCount } = await admin.query(
      `update auth_verifications set expires_at = expires_at - interval '1 hour'
        where value = $1 and expires_at between now() + interval '59 minutes' and now() + interval '1 hour'`,
      [userId],
    )

    expect(rowCount).toBe(1)
    await reset(token).expect(400)
  })

  it('from before the hash goes on working for the hour it has', async () => {
    const userId = await person('olaf@nord.example.de')

    await admin.query(
      `insert into auth_verifications (id, identifier, value, expires_at)
       values ('from-before', 'reset-password:from-before', $1, now() + interval '1 hour'),
              ('run-out', 'reset-password:run-out', $1, now() - interval '1 minute')`,
      [userId],
    )

    // The one that ran out first: the other takes every link of the account.
    await reset('run-out').expect(400)
    await reset('from-before').expect(200)
    await reset('from-before').expect(400)
  })
})
