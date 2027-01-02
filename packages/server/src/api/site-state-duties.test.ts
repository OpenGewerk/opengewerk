import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { TenantId } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import { asSomebodyElse } from '@opengewerk/platform-server/testing'
import { sql } from 'drizzle-orm'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { runDeadlinesOf } from '../deadlines/engine.js'
import { deadlineSourceQueries } from '../deadlines/sources.js'
import { todayInGermany } from '../today.js'
import { ApiModule } from './api.module.js'
import { as, testIdentities as identities } from './test-identity.js'

/**
 * The inspections of a state's ordinance taken over at a site (#1293): the
 * owner and the office take one over for the state and the kind of the site,
 * judged against the package of the day; whoever may see the site reads
 * them; a duty hangs on an installation of the same site or on none.
 */

const north = { id: newId<'tenant'>() as TenantId, name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>() as TenantId, name: 'Elektro Süd GmbH' }

let admin: Pool
let database: Database
let app: INestApplication

const office = (tenant: TenantId = north.id) => as(tenant, 'office')
const technician = (tenant: TenantId = north.id) => as(tenant, 'technician')

function http() {
  return request(app.getHttpServer())
}

async function post(path: string, body: Record<string, unknown>, who = office()) {
  const answer = await http().post(path).set('x-test-identity', who).send(body).expect(201)

  return String((answer.body as { id: string }).id)
}

function refusal(answer: { body: unknown }): string {
  return String((answer.body as { message?: string }).message)
}

/** Until a session waits for a lock the one with this process holds. */
async function behind(pid: number): Promise<void> {
  for (let tries = 0; tries < 250; tries += 1) {
    const waiting = await admin.query(
      `select 1 from pg_stat_activity
        where wait_event_type = 'Lock' and $1 = any(pg_blocking_pids(pid))`,
      [pid],
    )

    if ((waiting.rowCount ?? 0) > 0) {
      return
    }

    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  throw new Error('No session came to wait')
}

/** What the dialog shows for the market in Cologne, a shop in North Rhine-Westphalia. */
const shownInCologne = { state: 'DE-NW', ruleValidFrom: '2019-01-01', buildingKind: 'retail' }
/** What the dialog shows for a site in Bavaria of a kind the ordinance names. */
const shownInBavaria = (buildingKind: string) => ({
  state: 'DE-BY',
  ruleValidFrom: '2018-09-01',
  buildingKind,
})
const fireAlarm = {
  ruleKey: 'technical_installations',
  systemKind: 'fire_alarm',
  ...shownInCologne,
}

let customer = ''
let market = ''
let cabinet = ''
let elsewhere = ''
let foreignCabinet = ''

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north.id,
    north.name,
    south.id,
    south.name,
  ])

  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [ApiModule.create(database, identities)],
  }).compile()

  app = built.createNestApplication()
  await app.listen(0, '127.0.0.1')

  customer = await post('/customers', { kind: 'business', name: 'Lindenthaler Einzelhandel GmbH' })
  elsewhere = await post('/sites', {
    customerId: customer,
    designation: 'Lager',
    postalCode: '50931',
  })
  foreignCabinet = await post('/installations', {
    siteId: elsewhere,
    kind: 'meter_cabinet',
    designation: 'Zählerschrank, Lager',
  })
})

beforeEach(async () => {
  await admin.query(
    `begin; set local session_replication_role = replica; delete from site_state_duties; commit;`,
  )
  market = await post('/sites', {
    customerId: customer,
    designation: 'Markt Lindenthal',
    postalCode: '50931',
    city: 'Köln',
    buildingKind: 'retail',
  })
  cabinet = await post('/installations', {
    siteId: market,
    kind: 'meter_cabinet',
    designation: 'Hauptverteilung, Keller',
  })
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
})

describe('taking an inspection of a state over at a site', () => {
  it('keeps what the ordinance of the state of the postal code says, due an interval after the last inspection', async () => {
    const answer = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...fireAlarm, installationId: cabinet, lastInspectedOn: '2024-06-18' })
      .expect(201)

    expect(answer.body).toMatchObject({
      siteId: market,
      installationId: cabinet,
      installation: 'Hauptverteilung, Keller',
      state: 'DE-NW',
      buildingKind: 'retail',
      systemKind: 'fire_alarm',
      intervalMonths: 36,
      intervalFromOrdinance: true,
      inspector: 'certified_expert',
      source: '§§ 1 und 2 PrüfVO NRW',
      lastInspectedOn: '2024-06-18',
      takenOverOn: todayInGermany(),
      dueOn: '2027-06-18',
    })

    const listed = await http()
      .get(`/sites/${market}/state-duties`)
      .set('x-test-identity', technician())
      .expect(200)

    expect(listed.body).toEqual([expect.objectContaining({ systemKind: 'fire_alarm' })])
  })

  it('keeps what the ordinance adds about the installation, for whoever reads the duty later (#1308)', async () => {
    const systemNote =
      'im Krankenhaus nur die dem Krankenhausbetrieb dienenden, im Hochhaus wiederkehrend nur außerhalb der Wohnungen, in Garagen nur in geschlossenen Großgaragen'
    const taking = { ...fireAlarm, systemKind: 'electrical_installation' }

    // A dialog that showed no note, or another one, showed another duty.
    for (const shown of [{}, { systemNote: null }, { systemNote: 'nur im Krankenhaus' }]) {
      const stale = await http()
        .post(`/sites/${market}/state-duties`)
        .set('x-test-identity', office())
        .send({ ...taking, ...shown })
        .expect(409)

      expect(refusal(stale)).toContain('seit der Vorschlag angezeigt wurde')
    }

    const answer = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...taking, systemNote })
      .expect(201)

    expect(answer.body).toMatchObject({ systemNote })

    // As it was taken over: what the package says later does not reach it.
    await admin.query("update site_state_duties set system_note = 'Stand von damals'")

    const listed = await http()
      .get(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .expect(200)

    expect(listed.body).toEqual([expect.objectContaining({ systemNote: 'Stand von damals' })])
  })

  it('is due at once without a last inspection', async () => {
    const answer = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send(fireAlarm)
      .expect(201)

    expect(answer.body).toMatchObject({
      lastInspectedOn: null,
      dueOn: todayInGermany(),
      systemNote: null,
    })
  })

  it('follows the state the office chose over the postal code', async () => {
    await http()
      .patch(`/sites/${market}`)
      .set('x-test-identity', office())
      .send({ federalState: 'DE-BY' })
      .expect(200)

    // A dialog still showing North Rhine-Westphalia is told the site changed.
    const stale = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send(fireAlarm)
      .expect(409)

    expect(refusal(stale)).toContain('Lade die Seite neu')

    const answer = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...fireAlarm, ...shownInBavaria('retail') })
      .expect(422)

    expect(refusal(answer)).toBe('Diese Verordnung gilt in diesem Land heute nicht.')

    await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({
        ruleKey: 'safety_installations',
        systemKind: 'fire_alarm',
        ...shownInBavaria('retail'),
      })
      .expect(201)
    await http()
      .patch(`/sites/${market}`)
      .set('x-test-identity', office())
      .send({ federalState: null })
      .expect(200)
  })

  it('takes over nothing for a site without a state', async () => {
    const nowhere = await post('/sites', {
      customerId: customer,
      designation: 'Ohne Postleitzahl',
      buildingKind: 'retail',
    })
    const answer = await http()
      .post(`/sites/${nowhere}/state-duties`)
      .set('x-test-identity', office())
      .send(fireAlarm)
      .expect(422)

    expect(refusal(answer)).toContain('kein Bundesland')
  })

  it('refuses a kind of building the ordinance does not name, and an installation it does not list', async () => {
    // The ordinance of North Rhine-Westphalia names no escape stairway.
    const stairway = await post('/sites', {
      customerId: customer,
      designation: 'Treppenhaus Lindenthal',
      postalCode: '50931',
      buildingKind: 'escape_stairway',
    })

    const kind = await http()
      .post(`/sites/${stairway}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...fireAlarm, buildingKind: 'escape_stairway' })
      .expect(422)
    expect(refusal(kind)).toBe('Die Verordnung nennt diese Gebäudeart nicht.')

    const system = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...fireAlarm, systemKind: 'portable_extinguisher' })
      .expect(422)
    expect(refusal(system)).toBe('Die Verordnung nennt diese Anlage nicht.')
  })

  it('wants the interval in Bavaria, where the ordinance names none, and refuses another one elsewhere', async () => {
    const munich = await post('/sites', {
      customerId: customer,
      designation: 'Schule',
      postalCode: '80331',
      buildingKind: 'school',
    })
    const lightning = {
      ruleKey: 'safety_installations',
      systemKind: 'lightning_protection',
      ...shownInBavaria('school'),
    }

    await http()
      .post(`/sites/${munich}/state-duties`)
      .set('x-test-identity', office())
      .send(lightning)
      .expect(422)

    const answer = await http()
      .post(`/sites/${munich}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...lightning, intervalMonths: 48 })
      .expect(201)

    expect(answer.body).toMatchObject({ intervalMonths: 48, intervalFromOrdinance: false })

    await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...fireAlarm, intervalMonths: 12 })
      .expect(422)
  })

  it('refuses the same duty twice while it lives, and takes it over again once removed', async () => {
    const id = await post(`/sites/${market}/state-duties`, fireAlarm)

    const twice = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send(fireAlarm)
      .expect(409)

    expect(refusal(twice)).toBe('Diese Prüfpflicht ist am Objekt schon übernommen.')

    await http()
      .delete(`/sites/${market}/state-duties/${id}`)
      .set('x-test-identity', office())
      .expect(200)
    await post(`/sites/${market}/state-duties`, fireAlarm)

    const listed = await http()
      .get(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .expect(200)

    expect(listed.body).toHaveLength(1)
  })

  it('is taken over once for each installation where the office asks for a further one (#1304)', async () => {
    const second = await post('/installations', {
      siteId: market,
      kind: 'meter_cabinet',
      designation: 'Unterverteilung, Lager',
    })

    await post(`/sites/${market}/state-duties`, { ...fireAlarm, installationId: cabinet })

    // Two people had the suggestion open: the second one is told, whatever it names.
    for (const installationId of [second, null]) {
      const twice = await http()
        .post(`/sites/${market}/state-duties`)
        .set('x-test-identity', office())
        .send({ ...fireAlarm, installationId })
        .expect(409)

      expect(refusal(twice)).toBe('Diese Prüfpflicht ist am Objekt schon übernommen.')
    }

    const unnamed = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...fireAlarm, further: true })
      .expect(422)

    expect(refusal(unnamed)).toContain('Wähle die weitere Anlage')

    const further = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({
        ...fireAlarm,
        installationId: second,
        lastInspectedOn: '2025-02-20',
        further: true,
      })
      .expect(201)

    expect(further.body).toMatchObject({
      installation: 'Unterverteilung, Lager',
      dueOn: '2028-02-20',
    })

    const again = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...fireAlarm, installationId: second, further: true })
      .expect(409)

    expect(refusal(again)).toBe('Für diese Anlage ist die Prüfpflicht schon übernommen.')
  })

  it('takes a suggestion over once, however many ask at the same moment', async () => {
    const answers = await Promise.all(
      [cabinet, null, cabinet, null].map((installationId) =>
        http()
          .post(`/sites/${market}/state-duties`)
          .set('x-test-identity', office())
          .send({ ...fireAlarm, installationId }),
      ),
    )

    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409, 409, 409])
  })

  it('hangs a duty on an installation of the same site only', async () => {
    await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...fireAlarm, installationId: foreignCabinet })
      .expect(422)

    const id = await post(`/sites/${market}/state-duties`, fireAlarm)

    await http()
      .patch(`/sites/${market}/state-duties/${id}`)
      .set('x-test-identity', office())
      .send({ installationId: foreignCabinet })
      .expect(422)
  })

  it('refuses a taking over that does not say what the dialog showed', async () => {
    for (const field of ['state', 'ruleValidFrom', 'buildingKind'] as const) {
      const { [field]: _left, ...without } = fireAlarm
      const answer = await http()
        .post(`/sites/${market}/state-duties`)
        .set('x-test-identity', office())
        .send(without)
        .expect(422)

      expect(refusal(answer), field).toContain('angezeigt wurde')
    }

    // Missing comes before changed.
    const { buildingKind: _kind, ...partly } = fireAlarm
    await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...partly, state: 'DE-HH' })
      .expect(422)
  })

  it('refuses what the dialog showed once the site has changed since', async () => {
    const shown = {
      ...fireAlarm,
      state: 'DE-NW',
      ruleValidFrom: '2019-01-01',
      buildingKind: 'retail',
    }

    await http()
      .patch(`/sites/${market}`)
      .set('x-test-identity', office())
      .send({ federalState: 'DE-HH' })
      .expect(200)
    const answer = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send(shown)
      .expect(409)
    expect(refusal(answer)).toContain('seit der Vorschlag angezeigt wurde')

    await http()
      .patch(`/sites/${market}`)
      .set('x-test-identity', office())
      .send({ federalState: null, buildingKind: 'assembly' })
      .expect(200)
    // The kind changed too: a place of assembly is not the shop it showed.
    await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send(shown)
      .expect(409)
    // A kind the entry does not name at all: still a changed site, not a wrong request.
    await http()
      .patch(`/sites/${market}`)
      .set('x-test-identity', office())
      .send({ buildingKind: 'escape_stairway' })
      .expect(200)
    const unnamed = await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send(shown)
      .expect(409)
    expect(refusal(unnamed)).toContain('Lade die Seite neu')
    // And a version that is not the one in force.
    await http()
      .patch(`/sites/${market}`)
      .set('x-test-identity', office())
      .send({ buildingKind: 'retail' })
      .expect(200)
    await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...shown, ruleValidFrom: '2001-01-01' })
      .expect(409)
    await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send(shown)
      .expect(201)
  })

  it('waits for a change of the site under way, and judges the site after it', async () => {
    // Like a change of the site's kind that has not committed yet.
    const holder = await admin.connect()

    try {
      await holder.query('begin')
      await holder.query(`update sites set building_kind = 'assembly' where id = $1`, [market])
      const { rows } = await holder.query<{ pid: number }>('select pg_backend_pid() as pid')
      const answer = http()
        .post(`/sites/${market}/state-duties`)
        .set('x-test-identity', office())
        .send(fireAlarm)
        .then((response) => response)

      await behind(rows[0]?.pid ?? 0)
      await holder.query('commit')
      // It judges the site as it is after the change, not the shop it read before.
      expect((await answer).status).toBe(409)
      const stored = await admin.query('select 1 from site_state_duties where site_id = $1', [
        market,
      ])
      expect(stored.rowCount).toBe(0)
    } finally {
      holder.release()
    }
  })

  it('refuses a last inspection in the future', async () => {
    await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office())
      .send({ ...fireAlarm, lastInspectedOn: '2999-01-01' })
      .expect(422)
  })
})

describe('changing a duty taken over', () => {
  it('is saved as it stands once its installation is deleted or moved, and leaves it behind', async () => {
    for (const away of [
      () => http().delete(`/installations/${cabinet}`).set('x-test-identity', office()),
      () =>
        http()
          .patch(`/installations/${cabinet}`)
          .set('x-test-identity', office())
          .send({ siteId: elsewhere }),
    ]) {
      await admin.query(
        `begin; set local session_replication_role = replica; delete from site_state_duties; commit;`,
      )
      cabinet = await post('/installations', {
        siteId: market,
        kind: 'meter_cabinet',
        designation: 'Hauptverteilung, Keller',
      })
      const id = await post(`/sites/${market}/state-duties`, {
        ...fireAlarm,
        installationId: cabinet,
      })

      expect((await away()).status).toBeLessThan(300)

      const listed = await http()
        .get(`/sites/${market}/state-duties`)
        .set('x-test-identity', office())
        .expect(200)
      expect(listed.body).toEqual([
        expect.objectContaining({ id, installationId: null, installation: null }),
      ])

      // What the dialog sends back unchanged, the old installation included.
      const changed = await http()
        .patch(`/sites/${market}/state-duties/${id}`)
        .set('x-test-identity', office())
        .send({ installationId: cabinet, lastInspectedOn: '2025-01-10' })
        .expect(200)
      expect(changed.body).toMatchObject({ lastInspectedOn: '2025-01-10', installationId: null })

      // None chosen is stored as none: the installation coming back hangs nothing on it.
      await http()
        .patch(`/sites/${market}/state-duties/${id}`)
        .set('x-test-identity', office())
        .send({ installationId: null })
        .expect(200)
      const stored = await admin.query<{ installation_id: string | null }>(
        'select installation_id from site_state_duties where id = $1',
        [id],
      )
      expect(stored.rows).toEqual([{ installation_id: null }])
    }
  })

  it('moves its next day with the last inspection', async () => {
    const id = await post(`/sites/${market}/state-duties`, fireAlarm)
    const answer = await http()
      .patch(`/sites/${market}/state-duties/${id}`)
      .set('x-test-identity', office())
      .send({ lastInspectedOn: '2025-02-20', installationId: cabinet })
      .expect(200)

    expect(answer.body).toMatchObject({
      lastInspectedOn: '2025-02-20',
      dueOn: '2028-02-20',
      installation: 'Hauptverteilung, Keller',
    })
  })

  it('keeps the interval of the ordinance, and changes one the office set', async () => {
    const id = await post(`/sites/${market}/state-duties`, fireAlarm)

    await http()
      .patch(`/sites/${market}/state-duties/${id}`)
      .set('x-test-identity', office())
      .send({ intervalMonths: 12 })
      .expect(422)

    const munich = await post('/sites', {
      customerId: customer,
      designation: 'Schule',
      postalCode: '80331',
      buildingKind: 'school',
    })
    const own = await post(`/sites/${munich}/state-duties`, {
      ruleKey: 'safety_installations',
      systemKind: 'fire_door',
      intervalMonths: 12,
      ...shownInBavaria('school'),
    })
    const answer = await http()
      .patch(`/sites/${munich}/state-duties/${own}`)
      .set('x-test-identity', office())
      .send({ intervalMonths: 24 })
      .expect(200)

    expect(answer.body).toMatchObject({ intervalMonths: 24 })
  })

  it('hangs no two duties of a kind on one installation, and leaves one without (#1304)', async () => {
    const second = await post('/installations', {
      siteId: market,
      kind: 'meter_cabinet',
      designation: 'Unterverteilung, Lager',
    })
    const first = await post(`/sites/${market}/state-duties`, fireAlarm)
    const other = await post(`/sites/${market}/state-duties`, {
      ...fireAlarm,
      installationId: second,
      further: true,
    })
    const hang = (id: string, installationId: string | null) =>
      http()
        .patch(`/sites/${market}/state-duties/${id}`)
        .set('x-test-identity', office())
        .send({ installationId })

    expect(refusal(await hang(first, second).expect(409))).toBe(
      'Für diese Anlage ist die Prüfpflicht schon übernommen.',
    )
    expect(refusal(await hang(other, null).expect(409))).toContain('Ohne bestimmte Anlage')
    await hang(first, cabinet).expect(200)
    await hang(other, null).expect(200)
  })

  it('finds no duty through another site', async () => {
    const id = await post(`/sites/${market}/state-duties`, fireAlarm)

    await http()
      .patch(`/sites/${elsewhere}/state-duties/${id}`)
      .set('x-test-identity', office())
      .send({ lastInspectedOn: '2025-02-20' })
      .expect(404)
    await http()
      .delete(`/sites/${elsewhere}/state-duties/${id}`)
      .set('x-test-identity', office())
      .expect(404)
  })
})

describe('an inspection made (#1307)', () => {
  const inspected = (id: string, body: Record<string, unknown>, who = office()) =>
    http()
      .post(`/sites/${market}/state-duties/${id}/inspections`)
      .set('x-test-identity', who)
      .send(body)

  it('becomes the last one, from which the next counts', async () => {
    const id = await post(`/sites/${market}/state-duties`, {
      ...fireAlarm,
      lastInspectedOn: '2023-06-18',
    })

    expect(
      (await inspected(id, { inspectedOn: '2026-05-04', dueOn: '2026-06-18' }).expect(201)).body,
    ).toMatchObject({ lastInspectedOn: '2026-05-04', dueOn: '2029-05-04' })

    // Somebody else had the dialog open for the same inspection.
    expect(
      refusal(await inspected(id, { inspectedOn: '2026-05-05', dueOn: '2026-06-18' }).expect(409)),
    ).toContain('hat sich seitdem etwas geändert')
  })

  it('counts from the day it was made, also where that is the day the duty was taken over', async () => {
    const id = await post(`/sites/${market}/state-duties`, fireAlarm)
    const today = todayInGermany()
    // The 29th of February has no like three years later.
    const next = `${String(Number(today.slice(0, 4)) + 3)}${today.slice(4).replace('-02-29', '-02-28')}`

    const answer = await inspected(id, { inspectedOn: today, dueOn: today }).expect(201)

    expect(answer.body).toMatchObject({ lastInspectedOn: today, dueOn: next })
  })

  it('ends its deadline in place of "Erledigt", which then shows the next day at once', async () => {
    const id = await post(`/sites/${market}/state-duties`, {
      ...fireAlarm,
      lastInspectedOn: '2023-06-18',
    })
    const inList = async () => {
      const answer = await http()
        .get('/deadlines?status=open')
        .set('x-test-identity', office())
        .expect(200)

      return (
        answer.body as {
          rows: { id: string; dueOn: string; source: { stateDutyId: string | null } }[]
        }
      ).rows.find((row) => row.source.stateDutyId === id)
    }

    await runDeadlinesOf({ database }, north.id, new Date('2026-12-19T08:00:00Z'))

    const deadline = await inList()

    expect(deadline).toMatchObject({ dueOn: '2026-06-18', siteId: market })

    const done = await http()
      .post(`/deadlines/${String(deadline?.id)}/done`)
      .set('x-test-identity', office())
      .send({ dueOn: '2026-06-18' })
      .expect(422)

    expect(refusal(done)).toContain('mit dem Tag der Prüfung erledigt')

    await inspected(id, { inspectedOn: '2026-05-04', dueOn: '2026-06-18' }).expect(201)
    expect(await inList()).toMatchObject({ id: deadline?.id, dueOn: '2029-05-04' })
  })

  // A pass holds the deadlines it writes before it waits for the write locks
  // of the business, so the route may not take those first.
  it('waits for a pass of the engine that is about to write its deadline, and neither fails', async () => {
    const id = await post(`/sites/${market}/state-duties`, {
      ...fireAlarm,
      lastInspectedOn: '2023-06-18',
    })
    const now = new Date('2026-12-19T08:00:00Z')

    await runDeadlinesOf({ database }, north.id, now)
    // Another name at the site: the next pass writes it into the deadline.
    await admin.query(`update sites set designation = 'Markt Lindenthal Nord' where id = $1`, [
      market,
    ])

    let asked = 0
    let answer: Promise<request.Response> | undefined
    const whilePlanning = {
      ...deadlineSourceQueries,
      state_inspection: async (
        ...[tx, only]: Parameters<typeof deadlineSourceQueries.state_inspection>
      ) => {
        // Planned once more under the locks: the inspection is recorded then.
        if (only === undefined && (asked += 1) === 2) {
          const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)

          answer = asSomebodyElse(() =>
            inspected(id, { inspectedOn: '2026-05-04', dueOn: '2026-06-18' }).then(
              (response) => response,
            ),
          )
          await behind(rows[0]?.pid ?? 0)
        }

        return deadlineSourceQueries.state_inspection(tx, only)
      },
    }

    await runDeadlinesOf({ database, sources: whilePlanning }, north.id, now)
    expect((await answer)?.status).toBe(201)

    const { rows } = await admin.query(
      'select due_on::text as due, source_label as label from deadlines where source_id = $1',
      [id],
    )

    expect(rows).toEqual([
      { due: '2029-05-04', label: 'Brandmeldeanlagen am Objekt Markt Lindenthal Nord' },
    ])
  })

  it('is refused without a day, without what was due, and not after the last one', async () => {
    const id = await post(`/sites/${market}/state-duties`, {
      ...fireAlarm,
      lastInspectedOn: '2023-06-18',
    })
    const due = { dueOn: '2026-06-18' }

    for (const [body, said] of [
      [due, 'Es fehlt der Tag der Prüfung.'],
      [{ ...due, inspectedOn: '2999-01-01' }, 'liegt in der Zukunft'],
      [{ ...due, inspectedOn: '2023-06-18' }, 'schon eine Prüfung vom 18.06.2023'],
      [{ inspectedOn: '2026-05-04' }, 'Lade die Seite neu'],
    ] as const) {
      expect(refusal(await inspected(id, body).expect(422))).toContain(said)
    }

    await inspected(id, { ...due, inspectedOn: '2026-05-04' }, technician()).expect(403)
    await inspected(id, { ...due, inspectedOn: '2026-05-04' }, office(south.id)).expect(404)
  })
})

describe('who may keep the duties of a state', () => {
  it('lets the technician read them, but not take one over, change or remove one', async () => {
    const id = await post(`/sites/${market}/state-duties`, fireAlarm)

    await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', technician())
      .send({ ...fireAlarm, systemKind: 'alarm' })
      .expect(403)
    await http()
      .patch(`/sites/${market}/state-duties/${id}`)
      .set('x-test-identity', technician())
      .send({ lastInspectedOn: '2025-02-20' })
      .expect(403)
    await http()
      .delete(`/sites/${market}/state-duties/${id}`)
      .set('x-test-identity', technician())
      .expect(403)
  })

  it('shows another business neither the site nor its duties', async () => {
    await post(`/sites/${market}/state-duties`, fireAlarm)

    await http()
      .get(`/sites/${market}/state-duties`)
      .set('x-test-identity', office(south.id))
      .expect(404)
    await http()
      .post(`/sites/${market}/state-duties`)
      .set('x-test-identity', office(south.id))
      .send({ ...fireAlarm, systemKind: 'alarm' })
      .expect(404)
  })
})

describe('the state and the kind of a site', () => {
  it('refuses a state or a kind that does not exist', async () => {
    await http()
      .patch(`/sites/${market}`)
      .set('x-test-identity', office())
      .send({ federalState: 'DE-XX' })
      .expect(400)
    await http()
      .patch(`/sites/${market}`)
      .set('x-test-identity', office())
      .send({ buildingKind: 'any' })
      .expect(400)
  })
})
