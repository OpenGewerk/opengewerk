import type { TenantId } from '@opengewerk/platform-domain'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { Database } from '../database/database.js'
import { newId } from '../database/identifier.js'
import type { AccountMessages } from '../instance/account-mail.js'
import { saveInstanceMailServer } from '../instance/mail-server.js'
import type { MailContext } from '../mail/context.js'
import { type FakeSmtpServer, fakeSmtpServer } from '../mail/test-smtp.js'
import { smtpTransport } from '../mail/transport.js'
import { SecretKey } from '../secrets/key.js'
import {
  addressNeedsMail,
  addressUnconfirmed,
  confirmAddress,
  requestAddress,
} from './address-confirmation.js'
import { sweepExpiredAddresses } from './address-sweep.js'
import { correctAccount } from './administration.js'
import type { AddressMail } from './notices.js'
import { changeOwnAccount } from './own-account.js'
import {
  probeAccess,
  type ProbeFoundation,
  probeFoundation,
  type ProbeInstance,
  probeInstance,
  probeOrigin as origin,
  type ProbeVisitors,
  probeVisitors,
  waitingForALock,
  whileHeld,
} from './probe-application.js'
import { addStaffMember } from './staff.js'

/**
 * An address holds only once a mail reached it (N28 of the security audit,
 * opengewerk#754), end to end through HTTP with a mail server that answers.
 *
 * What it holds: a new address, one's own or one corrected by whoever leads a
 * tenant, waits for the link in a mail to it, and the old one holds until the
 * link is opened; the link sets it, confirmed, writes it into the log of
 * every tenant as whoever asked, ends a link to a new password and tells the
 * old address; a link discarded, spent or out of time changes nothing;
 * without a mail server no address changes; and an account found through its
 * address alone, by the appointment to run the instance, an invitation by
 * link or the command line, is found only through a confirmed one.
 *
 * The tests build on each other, in the order they stand.
 */

const password = 'ein-ordentlich-langes-passwort'
const setupCode = 'K7Q4-9PXM'
const key = SecretKey.from('a'.repeat(64))

const lea = { email: 'lea@nord.example.de', name: 'Lea Leitung' }
const bea = { email: 'bea@nord.example.de', name: 'Bea Beide' }
const nina = { email: 'nina@nord.example.de', name: 'Nina Nord' }
const south = { id: newId<'tenant'>() as TenantId, name: 'Mandant Süd' }

const messages: AccountMessages = {
  senderName: 'Probewerk',
  accountPath: '/konto',
  passwordReset: ({ link }) => ({ subject: 'Passwort', body: link }),
  passkeyAdded: ({ link }) => ({ subject: 'Passkey', body: link }),
  recoveryCodesRenewed: ({ link }) => ({ subject: 'Codes', body: link }),
  secondFactorChanged: ({ link }) => ({ subject: 'Faktor', body: link }),
  operatorsChanged: ({ link }) => ({ subject: 'Verwaltung', body: link }),
  mailServerChanged: ({ link }) => ({ subject: 'Mailserver', body: link }),
  addressConfirmation: ({ address, change, link }) => ({
    subject: change ? 'Neue Adresse zum Klick' : 'Adresse zum Klick',
    body: `${address} gilt mit diesem Link: ${link}`,
  }),
  addressChanged: ({ address }) => ({
    subject: 'Neue Adresse gilt',
    body: `dein Konto gilt jetzt für ${address}.`,
  }),
}

let foundation: ProbeFoundation
let admin: Pool
let instance: ProbeInstance
let visitors: ProbeVisitors
let database: Database
let smtp: FakeSmtpServer
let north: TenantId
const ids = new Map<string, string>()

const idOf = (person: { email: string }) => ids.get(person.email) ?? ''
const message = (answer: { body: unknown }) => (answer.body as { message: string }).message

async function accountOf(userId: string): Promise<{ email: string; verified: boolean }> {
  const { rows } = await admin.query<{ email: string; verified: boolean }>(
    'select email, email_verified as verified from auth_users where id = $1',
    [userId],
  )

  return rows[0] as { email: string; verified: boolean }
}

/** The link in the last mail to an address, and the subject it came with. */
function lastMailTo(address: string): { subject: string; token: string | null } {
  const mail = [...smtp.received].reverse().find((each) => each.to.includes(address))
  const data = (mail?.data ?? '').replace(/=\r?\n/g, '')

  return {
    subject: /^Subject: (.*)$/m.exec(data)?.[1] ?? '',
    token: /\/adresse\/([A-Za-z0-9_-]{16,64})/.exec(data)?.[1] ?? null,
  }
}

function patch(path: string, cookies: string, body: object) {
  return instance.http().patch(path).set('cookie', cookies).set('origin', origin).send(body)
}

function post(path: string, cookies: string, body: object = {}) {
  return instance.http().post(path).set('cookie', cookies).set('origin', origin).send(body)
}

/** The corrections of an account as the log of a tenant has them, with reason and who. */
async function corrections(
  tenantId: TenantId,
  userId: string,
): Promise<
  {
    email_before: string | null
    email_after: string | null
    reason: string | null
    by: string | null
  }[]
> {
  const { rows } = await admin.query<{
    email_before: string | null
    email_after: string | null
    reason: string | null
    by: string | null
  }>(
    `select c.email_before, c.email_after, e.reason, e.user_id as by
       from account_corrections c
       join audit_entries e on e.record_id = c.id and e.field = 'email_after'
      where c.tenant_id = $1 and c.user_id = $2 and c.email_after is not null
      order by c.created_at`,
    [tenantId, userId],
  )

  return rows
}

beforeAll(async () => {
  foundation = await probeFoundation()
  admin = await foundation.kit.connect()
  await foundation.empty()

  const url = foundation.kit.applicationDatabaseUrl()

  smtp = await fakeSmtpServer()

  const mail: MailContext = {
    origin,
    key,
    connect: (configuration) => smtpTransport(configuration),
  }

  database = Database.connect(url)
  instance = await probeInstance(url, { setupCode, mail, accountMessages: messages })
  visitors = probeVisitors(instance, password)

  await instance
    .http()
    .post('/setup')
    .set('origin', origin)
    .send({ setupCode, company: 'Mandant Nord', name: lea.name, email: lea.email, password })
    .expect(201)

  const { rows } = await admin.query<{ id: TenantId }>('select id from tenants')

  north = rows[0]?.id as TenantId
  await foundation.tenants(admin, [south])

  for (const [person, tenantId] of [
    [bea, north],
    [bea, south.id],
    [nina, north],
  ] as const) {
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      ...person,
      password,
      tenantId,
      roles: ['member'],
    })

    ids.set(person.email, userId)
  }

  // Lea leads the tenant next door as well, to invite into it.
  await addStaffMember(instance.authentication, instance.database, {
    ...lea,
    password,
    tenantId: south.id,
    roles: ['lead'],
  })

  const { rows: leas } = await admin.query<{ id: string }>(
    'select id from auth_users where email = $1',
    [lea.email],
  )

  ids.set(lea.email, leas[0]?.id ?? '')
  await visitors.setUpSecondFactor(lea.email)
}, 60_000)

afterAll(async () => {
  await instance.close()
  await database.close()
  await smtp.close()
  await foundation.kit.resetSchema(admin)
  await admin.end()
  foundation.remove()
})

describe('a new address without a mail server of the instance', () => {
  it('is refused, the address stays, and nothing waits', async () => {
    const cookies = await visitors.signIn(bea.email)

    await visitors.reconfirm(bea.email, cookies)
    const refused = await patch('/auth/account', cookies, {
      email: 'bea.neu@nord.example.de',
    }).expect(409)

    expect(message(refused)).toBe(addressNeedsMail)
    expect(await accountOf(idOf(bea))).toEqual({ email: bea.email, verified: true })
    expect(smtp.received).toEqual([])
    expect((await admin.query('select 1 from auth_address_confirmations')).rowCount).toBe(0)
  })
})

describe('a new address of one’s own', () => {
  beforeAll(async () => {
    await saveInstanceMailServer(database, idOf(lea), key, {
      host: '127.0.0.1',
      port: smtp.port,
      security: 'none',
      username: null,
      fromAddress: 'konten@nord.example.de',
    })
  })

  it('waits for the link in the mail to it, and the old one holds until then', async () => {
    const cookies = await visitors.signIn(bea.email)

    await visitors.reconfirm(bea.email, cookies)
    const asked = await patch('/auth/account', cookies, {
      email: ' Bea.Neu@Nord.example.de ',
    }).expect(200)

    expect(asked.body).toMatchObject({
      email: bea.email,
      pending: { email: 'bea.neu@nord.example.de' },
    })
    expect(await accountOf(idOf(bea))).toEqual({ email: bea.email, verified: true })
    expect(lastMailTo('bea.neu@nord.example.de')).toMatchObject({
      subject: 'Neue Adresse zum Klick',
      token: expect.any(String) as unknown,
    })
    expect(
      (await instance.http().get('/auth/account/address').set('cookie', cookies).expect(200)).body,
    ).toMatchObject({ email: 'bea.neu@nord.example.de' })
    // Signing in goes on with the address that holds.
    await visitors.signIn(bea.email)
  })

  it('is set by the link, confirmed, into the log of every tenant, and the old address is told', async () => {
    const { token } = lastMailTo('bea.neu@nord.example.de')
    const offer = await instance
      .http()
      .get(`/auth/address/${token ?? ''}`)
      .expect(200)

    expect(offer.body).toEqual({ state: 'open', name: bea.name, email: 'bea.neu@nord.example.de' })

    // Two links to a new password that went to the old address, one of them
    // kept as before #1415. And the same two of somebody else.
    await admin.query(
      `insert into auth_verifications (id, identifier, value, expires_at)
       values ('reset-bea', 'reset-password-hash:bea', $1, now() + interval '1 hour'),
              ('reset-bea-plain', 'reset-password:bea', $1, now() + interval '1 hour'),
              ('reset-nina', 'reset-password-hash:nina', $2, now() + interval '1 hour'),
              ('reset-nina-plain', 'reset-password:nina', $2, now() + interval '1 hour')`,
      [idOf(bea), idOf(nina)],
    )

    const confirmed = await instance
      .http()
      .post(`/auth/address/${token ?? ''}`)
      .set('origin', origin)
      .expect(201)

    expect(confirmed.body).toEqual({ email: 'bea.neu@nord.example.de', changed: true })
    expect(
      (await admin.query(`select id from auth_verifications where id like 'reset-%' order by id`))
        .rows,
    ).toEqual([{ id: 'reset-nina' }, { id: 'reset-nina-plain' }])
    await admin.query(`delete from auth_verifications where id like 'reset-nina%'`)
    expect(await accountOf(idOf(bea))).toEqual({ email: 'bea.neu@nord.example.de', verified: true })

    for (const tenantId of [north, south.id]) {
      expect(await corrections(tenantId, idOf(bea))).toEqual([
        {
          email_before: bea.email,
          email_after: 'bea.neu@nord.example.de',
          reason: 'account.own',
          by: idOf(bea),
        },
      ])
    }

    await expect.poll(() => lastMailTo(bea.email).subject).toBe('Neue Adresse gilt')
    // Spent: the same link a second time changes nothing.
    await instance
      .http()
      .post(`/auth/address/${token ?? ''}`)
      .set('origin', origin)
      .expect(410)
    await visitors.signIn('bea.neu@nord.example.de')
  })

  it('changes nothing through a link that was discarded, or that is out of time', async () => {
    const cookies = await visitors.signIn('bea.neu@nord.example.de')

    await visitors.reconfirm('bea.neu@nord.example.de', cookies)
    await patch('/auth/account', cookies, { email: 'bea.weg@nord.example.de' }).expect(200)

    const discarded = lastMailTo('bea.weg@nord.example.de').token ?? ''

    await instance
      .http()
      .delete('/auth/account/address')
      .set('cookie', cookies)
      .set('origin', origin)
      .expect(200)
    await instance.http().post(`/auth/address/${discarded}`).set('origin', origin).expect(410)

    await visitors.reconfirm('bea.neu@nord.example.de', cookies)
    await patch('/auth/account', cookies, { email: 'bea.alt@nord.example.de' }).expect(200)
    await admin.query(
      `update auth_address_confirmations
          set created_at = now() - interval '2 days', expires_at = now() - interval '1 day'`,
    )

    const late = lastMailTo('bea.alt@nord.example.de').token ?? ''

    expect((await instance.http().get(`/auth/address/${late}`).expect(200)).body).toMatchObject({
      state: 'gone',
    })
    await instance.http().post(`/auth/address/${late}`).set('origin', origin).expect(410)
    expect((await accountOf(idOf(bea))).email).toBe('bea.neu@nord.example.de')
  })

  it('is refused where another account has the address, before any mail goes', async () => {
    const cookies = await visitors.signIn(nina.email)
    const before = smtp.received.length

    await visitors.reconfirm(nina.email, cookies)
    const refused = await patch('/auth/account', cookies, {
      email: 'bea.neu@nord.example.de',
    }).expect(409)

    expect(message(refused)).toBe('Diese E-Mail-Adresse gehört schon zu einem anderen Konto.')
    expect(smtp.received.length).toBe(before)
  })

  it.each(['one’s own', 'corrected'])(
    'comes back with the address that holds by then: %s',
    async (whose) => {
      const wanted = { email: 'nina.wunsch@nord.example.de' }
      const moved = 'nina.bestaetigt@nord.example.de'
      const cookies = await visitors.signIn(nina.email)
      const asLea = await visitors.workIn(lea.email, north)

      await visitors.reconfirm(nina.email, cookies)

      try {
        await whileHeld(admin, 'insert', 'auth_address_confirmations', async (release) => {
          const asking = (
            whose === 'corrected'
              ? patch(`/staff/${idOf(nina)}/account`, asLea, wanted)
              : patch('/auth/account', cookies, wanted)
          ).then((answer) => answer)

          await waitingForALock(admin, 1)
          // Another address, whose link was opened a moment before.
          await admin.query('update auth_users set email = $1 where id = $2', [moved, idOf(nina)])
          await release()

          expect((await asking).body).toMatchObject({ email: moved, pending: wanted })
        })
      } finally {
        await admin.query('update auth_users set email = $1 where id = $2', [
          nina.email,
          idOf(nina),
        ])
        await admin.query('delete from auth_address_confirmations where user_id = $1', [idOf(nina)])
      }
    },
  )

  it.each([
    { whose: 'one’s own', name: undefined },
    { whose: 'one’s own', name: 'Olga Neu' },
    { whose: 'corrected', name: undefined },
    { whose: 'corrected', name: 'Olga Neu' },
  ])(
    'waits no more in the answer once its link was opened: $whose, name $name',
    async ({ whose, name }) => {
      const person = { name: 'Olga Offen', email: `olga-${newId()}@nord.example.de` }
      const email = `neu-${person.email}`
      const { userId } = await addStaffMember(instance.authentication, instance.database, {
        ...person,
        password,
        tenantId: north,
        roles: ['member'],
      })
      // Whoever gets this mail opens the link before the answer is out.
      const mail: AddressMail = {
        ready: () => Promise.resolve(true),
        confirmation: async (_to, { token }) => {
          await confirmAddress(database, null, token)
        },
        changed: () => Promise.resolve(),
      }
      const wanted = { email, ...(name === undefined ? {} : { name }) }
      let answer: unknown

      if (whose === 'corrected') {
        answer = await correctAccount(
          probeAccess,
          database,
          { tenantId: north, userId: idOf(lea) },
          userId,
          wanted,
          mail,
        )
      } else {
        await visitors.reconfirm(person.email, await visitors.signIn(person.email))

        const { rows } = await admin.query<{ id: string }>(
          'select id from auth_sessions where user_id = $1',
          [userId],
        )

        answer = await changeOwnAccount(
          database,
          { userId, sessionId: rows[0]?.id ?? '' },
          wanted,
          mail,
        )
      }

      expect(answer).toEqual({ name: name ?? person.name, email, pending: null })
    },
  )

  it('waits although the name that came with it could not be written, and the answer says both', async () => {
    const own = await visitors.signIn(bea.email.replace('bea@', 'bea.neu@'))
    const asLea = await visitors.workIn(lea.email, north)

    await visitors.reconfirm('bea.neu@nord.example.de', own)

    // A log that is busy for longer than an answer waits.
    await whileHeld(admin, 'insert', 'account_corrections', async () => {
      const since = Date.now()
      const answers = await Promise.all([
        patch('/auth/account', own, { name: 'Bea Wartet', email: 'bea.dritte@nord.example.de' }),
        patch(`/staff/${idOf(nina)}/account`, asLea, {
          name: 'Nina Wartet',
          email: 'nina.neu@nord.example.de',
        }),
      ])

      // Five seconds are promised, and the rest is the way there and back.
      expect(Date.now() - since).toBeLessThan(8_000)

      // What the answer says of the mails is so.
      for (const address of ['bea.dritte@nord.example.de', 'nina.neu@nord.example.de']) {
        expect(lastMailTo(address)).toEqual({
          subject: 'Neue Adresse zum Klick',
          token: expect.any(String) as string,
        })
      }

      for (const answer of answers) {
        expect(answer.status).toBe(503)
        expect(message(answer)).toContain(
          'Die Mail an die neue Adresse ist verschickt, der Name ist noch der alte',
        )
      }
    })

    const { rows } = await admin.query<{ name: string; email: string }>(
      `select u.name, a.email from auth_address_confirmations a
         join auth_users u on u.id = a.user_id order by a.email`,
    )

    expect(rows).toEqual([
      { name: bea.name, email: 'bea.dritte@nord.example.de' },
      { name: nina.name, email: 'nina.neu@nord.example.de' },
    ])
    await admin.query('delete from auth_address_confirmations')
  }, 15_000)
})

describe('an address corrected by whoever leads a tenant', () => {
  it('waits for the person, and the link writes it as whoever corrected it', async () => {
    const cookies = await visitors.workIn(lea.email, north)

    const corrected = await patch(`/staff/${idOf(nina)}/account`, cookies, {
      email: 'nina.neu@nord.example.de',
    }).expect(200)

    expect(corrected.body).toMatchObject({
      email: nina.email,
      pending: { email: 'nina.neu@nord.example.de' },
    })

    const listed = (await instance.http().get('/staff').set('cookie', cookies).expect(200))
      .body as { userId: string; pendingEmail: string | null }[]

    expect(listed.find((person) => person.userId === idOf(nina))?.pendingEmail).toBe(
      'nina.neu@nord.example.de',
    )

    const { token } = lastMailTo('nina.neu@nord.example.de')

    await instance
      .http()
      .post(`/auth/address/${token ?? ''}`)
      .set('origin', origin)
      .expect(201)
    expect(await corrections(north, idOf(nina))).toEqual([
      {
        email_before: nina.email,
        email_after: 'nina.neu@nord.example.de',
        reason: 'account.address',
        by: idOf(lea),
      },
    ])
  })

  it('is taken back by whoever leads before the link is opened', async () => {
    const cookies = await visitors.workIn(lea.email, north)

    await patch(`/staff/${idOf(nina)}/account`, cookies, {
      email: 'nina.anders@nord.example.de',
    }).expect(200)
    await instance
      .http()
      .delete(`/staff/${idOf(nina)}/account/address`)
      .set('cookie', cookies)
      .set('origin', origin)
      .expect(200)

    const { token } = lastMailTo('nina.anders@nord.example.de')

    await instance
      .http()
      .post(`/auth/address/${token ?? ''}`)
      .set('origin', origin)
      .expect(410)
    expect((await accountOf(idOf(nina))).email).toBe('nina.neu@nord.example.de')
  })
})

describe('an address taken back by whoever asked for it (opengewerk#1522)', () => {
  const waitsFor = async (email: string) =>
    (
      await admin.query<{ email: string }>(
        'select email from auth_address_confirmations where user_id = $1',
        [idOf(nina)],
      )
    ).rows.some((row) => row.email === email)

  it('stays where the mail to one entered before it is refused late', async () => {
    const account = { userId: idOf(nina), name: nina.name, email: 'nina.neu@nord.example.de' }
    const ask = (email: string, confirmation: () => Promise<void>) =>
      requestAddress(
        instance.database,
        { ready: () => Promise.resolve(true), confirmation } as unknown as AddressMail,
        account,
        email,
        idOf(nina),
      )
    const refused = () => Promise.reject(new Error('refused'))

    await expect(ask('nina.eins@nord.example.de', refused)).rejects.toThrow(
      'ließ sich nicht senden',
    )
    expect(await waitsFor('nina.eins@nord.example.de')).toBe(false)

    await expect(
      ask('nina.eins@nord.example.de', async () => {
        await ask('nina.zwei@nord.example.de', () => Promise.resolve())
        await refused()
      }),
    ).rejects.toThrow('ließ sich nicht senden')
    expect(await waitsFor('nina.zwei@nord.example.de')).toBe(true)
  })

  it.each(['one’s own', 'corrected'])(
    'goes where it is the one that waits, and leaves another one: %s',
    async (whose) => {
      const own = whose !== 'corrected'
      const cookies = own
        ? await visitors.signIn('nina.neu@nord.example.de')
        : await visitors.workIn(lea.email, north)
      const path = own ? '/auth/account' : `/staff/${idOf(nina)}/account`
      const discard = (body: object, status = 200) =>
        instance
          .http()
          .delete(`${path}/address`)
          .set('cookie', cookies)
          .set('origin', origin)
          .send(body)
          .expect(status)

      if (own) {
        await visitors.reconfirm('nina.neu@nord.example.de', cookies)
      }

      await patch(path, cookies, { email: 'nina.zwei@nord.example.de' }).expect(200)

      await discard({ addresses: ['nina.eins@nord.example.de'] })
      await discard({ addresses: [] })
      await discard({ addresses: 'nina.zwei@nord.example.de' }, 400)
      expect(await waitsFor('nina.zwei@nord.example.de')).toBe(true)

      await discard({ addresses: ['nina.eins@nord.example.de', 'Nina.Zwei@nord.example.de'] })
      expect(await waitsFor('nina.zwei@nord.example.de')).toBe(false)
    },
  )
})

describe('an account found through its address alone', () => {
  it('is appointed to run the instance only through a confirmed address', async () => {
    await admin.query('update auth_users set email_verified = false where id = $1', [idOf(nina)])

    const cookies = await visitors.signIn(lea.email)

    await visitors.reconfirm(lea.email, cookies)
    const refused = await post('/instance/operators', cookies, {
      email: 'nina.neu@nord.example.de',
    }).expect(409)

    expect(message(refused)).toBe(addressUnconfirmed)
    expect(
      (await admin.query('select 1 from instance_operators where user_id = $1', [idOf(nina)]))
        .rowCount,
    ).toBe(0)
  })

  it('is given work by the command line only through a confirmed address', async () => {
    await expect(
      addStaffMember(instance.authentication, instance.database, {
        email: 'nina.neu@nord.example.de',
        name: nina.name,
        password,
        tenantId: south.id,
        roles: ['member'],
      }),
    ).rejects.toThrow(addressUnconfirmed)
    expect(
      (
        await admin.query('select 1 from memberships where tenant_id = $1 and user_id = $2', [
          south.id,
          idOf(nina),
        ])
      ).rowCount,
    ).toBe(0)
  })

  it('confirms its address with a link to itself, and is found again', async () => {
    const cookies = await visitors.signIn('nina.neu@nord.example.de')

    await post('/auth/account/address', cookies).expect(201)

    const { subject, token } = lastMailTo('nina.neu@nord.example.de')

    expect(subject).toBe('Adresse zum Klick')

    const confirmed = await instance
      .http()
      .post(`/auth/address/${token ?? ''}`)
      .set('origin', origin)
      .expect(201)

    expect(confirmed.body).toEqual({ email: 'nina.neu@nord.example.de', changed: false })
    expect(await accountOf(idOf(nina))).toEqual({
      email: 'nina.neu@nord.example.de',
      verified: true,
    })
  })
})

describe('an invitation', () => {
  async function invite(
    email: string,
    tenantId: TenantId = north,
  ): Promise<{ id: string; token: string }> {
    const cookies = await visitors.workIn(lea.email, tenantId)
    const answer = await post('/staff', cookies, {
      email,
      name: 'Jo Join',
      roles: ['member'],
    }).expect(201)
    const body = answer.body as { token: string; invitation?: { id: string } }
    const { rows } = await admin.query<{ id: string }>(
      'select id from invitations where email = $1 order by created_at desc limit 1',
      [email],
    )

    return { id: rows[0]?.id ?? body.invitation?.id ?? '', token: body.token }
  }

  it('handed over as a link makes an account whose address is not confirmed', async () => {
    const { token } = await invite('jo@nord.example.de')

    await instance
      .http()
      .post(`/invitation/${token}`)
      .set('origin', origin)
      .send({ password: 'was-nur-jo-kennt-123' })
      .expect(201)

    const { rows } = await admin.query<{ verified: boolean }>(
      `select email_verified as verified from auth_users where email = 'jo@nord.example.de'`,
    )

    expect(rows[0]?.verified).toBe(false)
  })

  it('by link joins an account there only through a confirmed address, by mail without confirming it', async () => {
    const jo = await visitors.signIn('jo@nord.example.de', 'was-nur-jo-kennt-123')
    const byLink = await invite('jo@nord.example.de', south.id)
    const refused = await instance
      .http()
      .post(`/invitation/${byLink.token}`)
      .set('cookie', jo)
      .set('origin', origin)
      .send({})
      .expect(409)

    expect(message(refused)).toBe(addressUnconfirmed)

    // The same link, as a mail had brought it to the address.
    await admin.query(
      `insert into mail_outbox (tenant_id, kind, cause, invitation_id, sender_name,
                                recipient_address, subject, body, status, sent_at)
       values ($1, 'guest_invited', $2, $3, 'Probewerk', 'jo@nord.example.de', 'Einladung', 'Link',
               'sent', now())`,
      [south.id, `invitation:${byLink.id}`, byLink.id],
    )
    await instance
      .http()
      .post(`/invitation/${byLink.token}`)
      .set('cookie', jo)
      .set('origin', origin)
      .send({})
      .expect(201)

    // The mail went through the mail server of the tenant, which its lead
    // can read: it shows nothing about who holds the mailbox.
    const { rows } = await admin.query<{ verified: boolean }>(
      `select email_verified as verified from auth_users where email = 'jo@nord.example.de'`,
    )

    expect(rows[0]?.verified).toBe(false)
  })

  it('by mail makes an account whose address is not confirmed either', async () => {
    const mailed = await invite('kai@nord.example.de')

    await admin.query(
      `insert into mail_outbox (tenant_id, kind, cause, invitation_id, sender_name,
                                recipient_address, subject, body, status, sent_at)
       values ($1, 'guest_invited', $2, $3, 'Probewerk', 'kai@nord.example.de', 'Einladung', 'Link',
               'sent', now())`,
      [north, `invitation:${mailed.id}`, mailed.id],
    )
    await instance
      .http()
      .post(`/invitation/${mailed.token}`)
      .set('origin', origin)
      .send({ password: 'was-nur-kai-kennt-123' })
      .expect(201)

    const { rows } = await admin.query<{ verified: boolean }>(
      `select email_verified as verified from auth_users where email = 'kai@nord.example.de'`,
    )

    expect(rows[0]?.verified).toBe(false)
  })
})

describe('an address whose link ran out (#862)', () => {
  it('goes with the sweep, and one whose link still works stays', async () => {
    await admin.query('delete from auth_address_confirmations')
    await admin.query(
      `insert into auth_address_confirmations
              (user_id, email, token_hash, requested_by, created_at, expires_at)
       values ($1, 'nina.alt@nord.example.de', $3, $1, now() - interval '1 day 1 minute',
               now() - interval '1 minute'),
              ($2, 'bea.bald@nord.example.de', $4, $2, now(), now() + interval '1 hour')`,
      [idOf(nina), idOf(bea), 'a'.repeat(64), 'b'.repeat(64)],
    )

    expect(await sweepExpiredAddresses(database)).toBe(1)

    const { rows } = await admin.query<{ email: string }>(
      'select email from auth_address_confirmations',
    )

    expect(rows.map((row) => row.email)).toEqual(['bea.bald@nord.example.de'])
  })
})

describe('an address corrected by whoever leads a tenant, after the account moved on', () => {
  it('holds no longer once the account works in another tenant as well', async () => {
    const cookies = await visitors.workIn(lea.email, north)

    await patch(`/staff/${idOf(nina)}/account`, cookies, {
      email: 'nina.fremd@nord.example.de',
    }).expect(200)

    // Before the link is opened, Nina joins the tenant next door, whose
    // address it is no longer Lea's to change.
    await addStaffMember(instance.authentication, instance.database, {
      ...nina,
      email: 'nina.neu@nord.example.de',
      password,
      tenantId: south.id,
      roles: ['member'],
    })

    const { token } = lastMailTo('nina.fremd@nord.example.de')

    await instance
      .http()
      .post(`/auth/address/${token ?? ''}`)
      .set('origin', origin)
      .expect(410)
    expect((await accountOf(idOf(nina))).email).toBe('nina.neu@nord.example.de')
  })
})

describe('an address corrected by whoever leads a tenant, after the tenant moved on', () => {
  async function corrected(email: string, name: string, wanted: string): Promise<string> {
    const { userId } = await addStaffMember(instance.authentication, instance.database, {
      email,
      name,
      password,
      tenantId: north,
      roles: ['member'],
    })
    const cookies = await visitors.workIn(lea.email, north)

    await patch(`/staff/${userId}/account`, cookies, { email: wanted }).expect(200)

    return userId
  }

  it('holds no longer once whoever corrected it may not manage the people there any more', async () => {
    const userId = await corrected('ole@nord.example.de', 'Ole Ost', 'ole.fremd@nord.example.de')

    await admin.query(
      'update memberships set blocked_at = now() where user_id = $1 and tenant_id = $2',
      [idOf(lea), north],
    )

    try {
      const { token } = lastMailTo('ole.fremd@nord.example.de')

      await instance
        .http()
        .post(`/auth/address/${token ?? ''}`)
        .set('origin', origin)
        .expect(410)
      expect((await accountOf(userId)).email).toBe('ole@nord.example.de')
    } finally {
      await admin.query(
        'update memberships set blocked_at = null where user_id = $1 and tenant_id = $2',
        [idOf(lea), north],
      )
    }
  })

  it('holds no longer once the last day of whoever corrected it is past', async () => {
    const userId = await corrected('tim@nord.example.de', 'Tim Tal', 'tim.fremd@nord.example.de')

    await admin.query(
      'update memberships set last_day = current_date - 1 where user_id = $1 and tenant_id = $2',
      [idOf(lea), north],
    )

    try {
      const { token } = lastMailTo('tim.fremd@nord.example.de')

      await instance
        .http()
        .post(`/auth/address/${token ?? ''}`)
        .set('origin', origin)
        .expect(410)
      expect((await accountOf(userId)).email).toBe('tim@nord.example.de')
    } finally {
      await admin.query(
        'update memberships set last_day = null where user_id = $1 and tenant_id = $2',
        [idOf(lea), north],
      )
    }
  })

  it('holds for whoever leads, whatever the row of the role says', async () => {
    const { rows } = await admin.query<{ rights: string[] }>(
      'select rights from tenant_roles where tenant_id = $1 and leads',
      [north],
    )

    await admin.query("update tenant_roles set rights = '{}' where tenant_id = $1 and leads", [
      north,
    ])

    try {
      const userId = await corrected('ute@nord.example.de', 'Ute Ufer', 'ute.neu@nord.example.de')
      const { token } = lastMailTo('ute.neu@nord.example.de')

      await instance
        .http()
        .post(`/auth/address/${token ?? ''}`)
        .set('origin', origin)
        .expect(201)
      expect((await accountOf(userId)).email).toBe('ute.neu@nord.example.de')
    } finally {
      await admin.query('update tenant_roles set rights = $2 where tenant_id = $1 and leads', [
        north,
        rows[0]?.rights ?? [],
      ])
    }
  })

  it('holds no longer once the account runs the instance', async () => {
    const userId = await corrected('uwe@nord.example.de', 'Uwe Umbach', 'uwe.fremd@nord.example.de')

    await admin.query('insert into instance_operators (user_id) values ($1)', [userId])

    const { token } = lastMailTo('uwe.fremd@nord.example.de')

    await instance
      .http()
      .post(`/auth/address/${token ?? ''}`)
      .set('origin', origin)
      .expect(410)
    expect((await accountOf(userId)).email).toBe('uwe@nord.example.de')
  })
})
