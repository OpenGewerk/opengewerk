import type { InstanceLegalTextsView, TenantId } from '@opengewerk/platform-domain'
import pg, { type Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  type ProbeFoundation,
  probeFoundation,
  type ProbeInstance,
  probeInstance,
  probeOrigin as origin,
  type ProbeVisitors,
  probeVisitors,
} from '../authentication/probe-application.js'
import { addStaffMember } from '../authentication/staff.js'
import { readInstanceLegalTexts } from './legal-texts.js'

/**
 * The legal texts of the instance (opengewerk-haustechnik#129), end to end
 * and through HTTP, with people who really signed in.
 *
 * What it holds: anybody reads the two texts, signed in or not, and learns
 * nothing else of the instance with them; only whoever runs the instance
 * changes them; an empty text is no text, so that no link leads to nothing;
 * and every change stands in the log of the instance with person and way.
 *
 * The tests build on each other, in the order they stand: an instance has one
 * row of settings.
 */

const password = 'ein-ordentlich-langes-passwort'
const setupCode = 'K7Q4-9PXM'

/** Sets the instance up, and so runs it. */
const lea = { email: 'lea@nord.example.de', name: 'Lea Leitung' }
/** Leads the first tenant as well, with a second factor, and runs nothing. */
const otto = { email: 'otto@nord.example.de', name: 'Otto Zweitleitung' }

let foundation: ProbeFoundation
let admin: Pool
let instance: ProbeInstance
let visitors: ProbeVisitors

const signedIn = new Map<string, string>()
const as = (person: { email: string }) => signedIn.get(person.email) ?? ''

function get(path: string, person?: { email: string }) {
  const asking = instance.http().get(path)

  return person ? asking.set('cookie', as(person)) : asking
}

function put(path: string, body: object, person?: { email: string }) {
  const asking = instance.http().put(path).set('origin', origin)

  return (person ? asking.set('cookie', as(person)) : asking).send(body)
}

const message = (answer: { body: unknown }) => (answer.body as { message: string }).message

async function forAnybody(): Promise<unknown> {
  return (await get('/legal-texts').expect(200)).body
}

async function forTheirScreen(): Promise<InstanceLegalTextsView> {
  return (await get('/instance/legal-texts', lea).expect(200)).body as InstanceLegalTextsView
}

beforeAll(async () => {
  foundation = await probeFoundation()
  admin = await foundation.kit.connect()
  await foundation.empty()

  instance = await probeInstance(foundation.kit.applicationDatabaseUrl(), { setupCode })
  visitors = probeVisitors(instance, password)

  await instance
    .http()
    .post('/setup')
    .set('origin', origin)
    .send({ setupCode, company: 'Mandant Nord', name: lea.name, email: lea.email, password })
    .expect(201)

  const { rows: tenants } = await admin.query<{ id: TenantId }>('select id from tenants')

  await addStaffMember(instance.authentication, instance.database, {
    ...otto,
    password,
    tenantId: tenants[0]?.id as TenantId,
    roles: ['lead'],
  })

  await visitors.setUpSecondFactor(lea.email)
  await visitors.setUpSecondFactor(otto.email)

  for (const person of [lea, otto]) {
    signedIn.set(person.email, await visitors.signIn(person.email))
  }
}, 60_000)

afterAll(async () => {
  await instance.close()
  await foundation.kit.resetSchema(admin)
  await admin.end()
  foundation.remove()
})

describe('the legal texts for anybody', () => {
  it('answer without a session, and with no text while none is kept', async () => {
    expect(await forAnybody()).toEqual({ imprint: null, privacy: null })
  })
})

describe('the legal texts on their screen', () => {
  it('are there before the log knows a change of either', async () => {
    const none = { text: null, changedAt: null, changedBy: null }

    expect(await forTheirScreen()).toEqual({ imprint: none, privacy: none })
  })
})

describe('who keeps the legal texts', () => {
  it('is nobody who is not signed in, and nobody who leads a tenant and does not run the instance', async () => {
    await get('/instance/legal-texts').expect(401)
    await put('/instance/legal-texts', { imprint: 'Nord GmbH' }).expect(401)
    await get('/instance/legal-texts', otto).expect(403)
    await put('/instance/legal-texts', { imprint: 'Nord GmbH' }, otto).expect(403)

    expect(await forAnybody()).toEqual({ imprint: null, privacy: null })
  })

  it('is whoever runs the instance: the text as typed, without the spaces around it', async () => {
    const saved = await put(
      '/instance/legal-texts',
      { imprint: '  # Impressum\r\n\r\n**Nord GmbH**\r\nAm Probehang 4  \n' },
      lea,
    ).expect(200)

    expect((saved.body as InstanceLegalTextsView).imprint.text).toBe(
      '# Impressum\n\n**Nord GmbH**\nAm Probehang 4',
    )
    expect(await forAnybody()).toEqual({
      imprint: '# Impressum\n\n**Nord GmbH**\nAm Probehang 4',
      privacy: null,
    })
  })

  it('changes one text and leaves the other as it was', async () => {
    await put(
      '/instance/legal-texts',
      { privacy: 'Verantwortlich ist die Nord GmbH.' },
      lea,
    ).expect(200)

    expect(await forAnybody()).toEqual({
      imprint: '# Impressum\n\n**Nord GmbH**\nAm Probehang 4',
      privacy: 'Verantwortlich ist die Nord GmbH.',
    })
  })

  it('removes a text that is left empty, so that no link leads to nothing', async () => {
    await put('/instance/legal-texts', { privacy: '   \n ' }, lea).expect(200)

    expect(await forAnybody()).toEqual({
      imprint: '# Impressum\n\n**Nord GmbH**\nAm Probehang 4',
      privacy: null,
    })
  })

  it('refuses what is no text, a text that is too long, and a request without either', async () => {
    await put('/instance/legal-texts', { imprint: 5 }, lea).expect(400)

    const tooLong = await put('/instance/legal-texts', { imprint: 'x'.repeat(40_001) }, lea).expect(
      400,
    )

    expect(message(tooLong)).toBe('Höchstens 40.000 Zeichen.')
    expect(message(await put('/instance/legal-texts', {}, lea).expect(400))).toBe(
      'Es fehlt der Text, der gespeichert werden soll.',
    )
    // The longest text that may be is kept.
    await put('/instance/legal-texts', { privacy: 'ä'.repeat(40_000) }, lea).expect(200)
    expect((await forTheirScreen()).privacy.text).toHaveLength(40_000)
  })
})

describe('a change of the legal texts', () => {
  it('stands in the log of the instance, with person and way', async () => {
    const { rows } = await admin.query<{
      field: string
      new_value: string | null
      user_id: string | null
      reason: string | null
    }>(
      `select field, new_value, user_id, reason from instance_changes
        where table_name = 'instance_settings' and field in ('imprint', 'privacy_notice')
        order by id`,
    )
    const { rows: accounts } = await admin.query<{ id: string }>(
      'select id from auth_users where email = $1',
      [lea.email],
    )

    expect(rows.map((row) => [row.field, row.reason, row.user_id])).toEqual([
      ['imprint', 'instance.legal', accounts[0]?.id],
      ['privacy_notice', 'instance.legal', accounts[0]?.id],
      ['privacy_notice', 'instance.legal', accounts[0]?.id],
      ['privacy_notice', 'instance.legal', accounts[0]?.id],
    ])
    expect(rows[0]?.new_value).toBe('# Impressum\n\n**Nord GmbH**\nAm Probehang 4')
  })

  it('tells the screen when and by whom each text was last changed', async () => {
    const view = await forTheirScreen()

    expect(view.imprint).toMatchObject({
      text: '# Impressum\n\n**Nord GmbH**\nAm Probehang 4',
      changedBy: lea.name,
    })
    expect(view.privacy.changedBy).toBe(lea.name)
    expect(Date.parse(view.imprint.changedAt ?? '')).toBeLessThanOrEqual(
      Date.parse(view.privacy.changedAt ?? ''),
    )
  })

  it('never puts its moment beside the words from before it', async () => {
    const { rows } = await admin.query<{ id: string }>(
      'select id from auth_users where email = $1',
      [lea.email],
    )
    const userId = rows[0]?.id ?? ''
    const before = await forTheirScreen()
    const { query } = pg.Client.prototype
    let changed = false

    // Changed right after the first statement that asks for the texts or for their
    // log, whether the next one would be in the same transaction or not.
    const asked = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
      this: pg.Client,
      ...statement: unknown[]
    ) {
      const found: unknown = Reflect.apply(query, this, statement)

      if (changed || !/instance_(settings|changes)/.test(JSON.stringify(statement[0]))) {
        return found
      }

      changed = true

      return (found as Promise<unknown>).then(async (rows) => {
        await admin.query('update instance_settings set privacy_notice = $1 where id = 1', [
          'Inzwischen geändert.',
        ])

        return rows
      })
    } as typeof query)

    try {
      expect(await readInstanceLegalTexts(instance.database, userId)).toEqual(before)
    } finally {
      asked.mockRestore()
    }

    expect(changed).toBe(true)

    const after = await forTheirScreen()

    expect(after.privacy.text).toBe('Inzwischen geändert.')
    expect(after.privacy.changedAt).not.toBe(before.privacy.changedAt)
  })

  it('names its moment as exactly as the log has it', async () => {
    const { rows } = await admin.query<{ moment: string }>(
      `select extract(epoch from changed_at)::text as moment from instance_changes
        where table_name = 'instance_settings' and field = 'privacy_notice'
        order by id desc limit 1`,
    )
    const { changedAt } = (await forTheirScreen()).privacy

    // Down to the microsecond, which a date of JavaScript does not hold.
    expect(changedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/)
    expect(changedAt?.slice(20, 26)).toBe(rows[0]?.moment.split('.')[1])
    expect(Date.parse(changedAt ?? '')).toBe(Math.floor(Number(rows[0]?.moment) * 1000))
  })
})
