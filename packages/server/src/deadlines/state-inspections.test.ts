import type { IsoDate, SiteStateDutyId, TenantId } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { deadlines } from '../database/schema/index.js'
import {
  applicationDatabaseUrl,
  connect,
  resetToMigrated,
  shipRoles,
} from '../database/test-database.js'
import { type DeadlineRow, runDeadlinesOf } from './engine.js'
import { lockInspectionDeadline, moveInspectionDeadline } from './state-inspection.js'

/**
 * The inspections of a state's ordinance taken over at a site as deadlines
 * (#1293), run against a database: due an interval after the last
 * inspection, or on the day taken over without one, the owner's, ninety days
 * ahead. A new last inspection moves it; the duty removed or its site or
 * customer deleted lets it drop, its installation deleted or moved does not.
 */

const north = newId<'tenant'>() as TenantId
const south = newId<'tenant'>() as TenantId

let admin: Pool
let database: Database

/** Long before the reminder, like the other tests of the engine. */
const early = new Date('2026-12-15T08:00:00Z')

const place = {
  customer: newId<'customer'>(),
  site: newId<'site'>(),
  installation: newId<'installation'>(),
}

async function aDuty(over: {
  last?: string | null
  interval?: number
  installation?: string | null
}): Promise<string> {
  const id = newId<'site-state-duty'>()

  await admin.query(
    `insert into site_state_duties
       (id, tenant_id, site_id, installation_id, state, rule_key, rule_valid_from, building_kind,
        system_kind, interval_months, interval_from_ordinance, inspector, retention_years, source,
        law, last_inspected_on, taken_over_on)
     values ($1, $2, $3, $4, 'DE-NW', 'technical_installations', '2009-12-28', 'retail',
             'fire_alarm', $5, true, 'certified_expert', 6, '§§ 1 und 2 PrüfVO NRW',
             'Prüfverordnung NRW', $6, '2026-12-15')`,
    [
      id,
      north,
      place.site,
      over.installation === undefined ? null : over.installation,
      over.interval ?? 36,
      over.last === undefined ? '2025-02-20' : over.last,
    ],
  )

  return id
}

async function kept(tenant: TenantId = north): Promise<DeadlineRow[]> {
  return database.forTenant({ tenantId: tenant }, (tx) => tx.select().from(deadlines))
}

/** The deadline moved as the route moves it when an inspection is recorded. */
async function recorded(duty: string, inspectedOn: IsoDate, dueOn: IsoDate): Promise<void> {
  await database.forTenant({ tenantId: north }, async (tx) =>
    moveInspectionDeadline(
      tx,
      await lockInspectionDeadline(tx, duty as SiteStateDutyId),
      inspectedOn,
      dueOn,
    ),
  )
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north,
    'Elektro Nord GmbH',
    south,
    'Elektro Süd GmbH',
  ])
  await shipRoles(admin, north, south)
  // The owner, whom the kind gives its deadlines and their tasks to.
  await admin.query(
    "insert into auth_users (id, name, email) values ('olga', 'Olga Inhaberin', 'olga@example.de')",
  )
  await admin.query(
    "insert into memberships (tenant_id, user_id, roles) values ($1, 'olga', '{owner}')",
    [north],
  )
  database = Database.connect(applicationDatabaseUrl())
})

beforeEach(async () => {
  await admin.query(
    `begin; set local session_replication_role = replica;
     delete from deadlines; delete from tasks; delete from site_state_duties;
     delete from installations; delete from sites; delete from customers;
     commit;`,
  )
  await admin.query(
    `insert into customers (id, tenant_id, kind, name) values ($1, $2, 'business', 'Lindenthaler Einzelhandel GmbH')`,
    [place.customer, north],
  )
  await admin.query(
    `insert into sites (id, tenant_id, customer_id, designation, postal_code, building_kind)
     values ($1, $2, $3, 'Markt Lindenthal', '50931', 'retail')`,
    [place.site, north, place.customer],
  )
  await admin.query(
    `insert into installations (id, tenant_id, site_id, kind, designation)
     values ($1, $2, $3, 'meter_cabinet', 'Hauptverteilung, Keller')`,
    [place.installation, north, place.site],
  )
})

afterAll(async () => {
  await database.close()
  await admin.end()
})

describe('an inspection of a state taken over at a site', () => {
  it('is due an interval after the last inspection, named by the installation kind and the site', async () => {
    const duty = await aDuty({})

    expect(await runDeadlinesOf({ database }, north, early)).toMatchObject({ created: 1 })
    expect(await kept()).toEqual([
      expect.objectContaining({
        kind: 'state_inspection.recurring',
        sourceId: duty,
        sourceLabel: 'Brandmeldeanlagen am Objekt Markt Lindenthal',
        customerId: place.customer,
        siteId: place.site,
        installationId: null,
        anchorOn: '2025-02-20',
        dueOn: '2028-02-20',
        naturalUserId: null,
        status: 'open',
      }),
    ])
    // Only in its own business, also when the other one runs.
    expect(await runDeadlinesOf({ database }, south, early)).toMatchObject({ created: 0 })
    expect(await kept(south)).toEqual([])
  })

  it('reminds ninety days ahead, and not a day before', async () => {
    await aDuty({})
    await runDeadlinesOf({ database }, north, early)

    // Due on the 20th of February 2028; ninety days before is the 22nd of November.
    expect(
      await runDeadlinesOf({ database }, north, new Date('2027-11-21T08:00:00Z')),
    ).toMatchObject({ reminded: 0 })
    expect(await kept()).toEqual([expect.objectContaining({ remindedFor: null })])
    expect(
      await runDeadlinesOf({ database }, north, new Date('2027-11-22T08:00:00Z')),
    ).toMatchObject({ reminded: 1 })
    expect(await kept()).toEqual([expect.objectContaining({ remindedFor: '2028-02-20' })])
  })

  it('is due on the day it was taken over without a last inspection', async () => {
    await aDuty({ last: null })
    await runDeadlinesOf({ database }, north, early)

    expect(await kept()).toEqual([
      expect.objectContaining({ anchorOn: '2026-12-15', dueOn: '2026-12-15' }),
    ])
    // Its reminder day lies ninety days back, and it is reminded of all the same.
    expect(await kept()).toEqual([expect.objectContaining({ remindedFor: '2026-12-15' })])
  })

  it('names the installation it hangs on', async () => {
    await aDuty({ installation: place.installation })
    await runDeadlinesOf({ database }, north, early)

    expect(await kept()).toEqual([
      expect.objectContaining({
        sourceLabel: 'Brandmeldeanlagen, Hauptverteilung, Keller am Objekt Markt Lindenthal',
        installationId: place.installation,
      }),
    ])
  })

  it('tells the two duties for risers in Bavaria apart (#1410)', async () => {
    const bavarian = async (key: string) => {
      const duty = await aDuty({})

      await admin.query(
        `update site_state_duties
            set state = 'DE-BY', rule_key = $2, system_kind = 'manual_extinguishing'
          where id = $1`,
        [duty, key],
      )

      return duty
    }
    const wet = await bavarian('wet_risers')
    const dry = await bavarian('dry_risers')
    // From before the two were apart: which riser it has nobody said.
    const unsaid = await bavarian('safety_installations')

    await runDeadlinesOf({ database }, north, early)

    expect(
      Object.fromEntries((await kept()).map((row) => [row.sourceId, row.sourceLabel])),
    ).toEqual({
      [wet]:
        'Nichtselbsttätige Feuerlöschanlagen mit nassen Steigleitungen am Objekt Markt Lindenthal',
      [dry]:
        'Nichtselbsttätige Feuerlöschanlagen mit trockenen Steigleitungen am Objekt Markt Lindenthal',
      [unsaid]: 'Nichtselbsttätige Feuerlöschanlagen am Objekt Markt Lindenthal',
    })
  })

  it('moves with a new last inspection', async () => {
    const duty = await aDuty({})

    await runDeadlinesOf({ database }, north, early)
    await admin.query(
      `update site_state_duties set last_inspected_on = '2026-06-01' where id = $1`,
      [duty],
    )
    await runDeadlinesOf({ database }, north, early)

    expect(await kept()).toEqual([
      expect.objectContaining({ anchorOn: '2026-06-01', dueOn: '2029-06-01', status: 'open' }),
    ])
  })

  it('waits for its day when its task is done, which only says that somebody arranged it (#1307)', async () => {
    await aDuty({ last: null })
    await runDeadlinesOf({ database }, north, early)

    const [row] = await kept()
    const done = await admin.query(
      `update tasks set status = 'done' where id = $1 returning status`,
      [row?.taskId],
    )

    expect(done.rows).toEqual([{ status: 'done' }])
    await runDeadlinesOf({ database }, north, early)
    expect(await kept()).toEqual([expect.objectContaining({ status: 'open', closedAt: null })])
  })

  it('moves to the next day at once when the inspection is recorded, with its task closed (#1307)', async () => {
    // Without a last inspection the anchor is the day taken over, which is the
    // day of this inspection as well: only the day due moves.
    const duty = await aDuty({ last: null })

    await runDeadlinesOf({ database }, north, early)

    const [before] = await kept()

    await recorded(duty, '2026-12-15', '2029-12-15')

    expect(await kept()).toEqual([
      expect.objectContaining({
        id: before?.id,
        anchorOn: '2026-12-15',
        dueOn: '2029-12-15',
        status: 'open',
      }),
    ])
    expect(
      (await admin.query('select status from tasks where id = $1', [before?.taskId])).rows,
    ).toEqual([{ status: 'done' }])

    // The next pass finds it where the duty says.
    await admin.query(
      `update site_state_duties set last_inspected_on = '2026-12-15' where id = $1`,
      [duty],
    )
    expect(await runDeadlinesOf({ database }, north, early)).toMatchObject({
      created: 0,
      moved: 0,
      reopened: 0,
      reminded: 0,
    })
  })

  it('has its task open again when an inspection recorded by mistake is taken back at the site', async () => {
    const duty = await aDuty({ last: '2023-12-01' })

    await runDeadlinesOf({ database }, north, early)

    const [before] = await kept()
    const taskOf = async () =>
      (await admin.query('select status from tasks where id = $1', [before?.taskId])).rows

    await recorded(duty, '2026-12-14', '2029-12-14')
    expect(await taskOf()).toEqual([{ status: 'done' }])

    // The duty keeps the day from before, as the office puts it right there.
    expect(await runDeadlinesOf({ database }, north, early)).toMatchObject({ moved: 1 })
    expect(await kept()).toEqual([
      expect.objectContaining({ dueOn: '2026-12-01', status: 'open', remindedFor: '2026-12-01' }),
    ])
    expect(await taskOf()).toEqual([{ status: 'open' }])
  })

  it('has the task of a day open again that an inspection recorded brings it back to', async () => {
    const duty = await aDuty({ last: '2023-12-01' })

    await runDeadlinesOf({ database }, north, early)

    const [before] = await kept()
    const taskOf = async () =>
      (await admin.query('select status from tasks where id = $1', [before?.taskId])).rows

    expect(before).toMatchObject({ dueOn: '2026-12-01', remindedFor: '2026-12-01' })
    await recorded(duty, '2023-11-20', '2026-11-20')
    expect(await taskOf()).toEqual([{ status: 'done' }])
    await recorded(duty, '2023-12-01', '2026-12-01')
    expect(await taskOf()).toEqual([{ status: 'open' }])
  })

  it('opens again when the inspection is recorded, done as it was by the version before', async () => {
    const duty = await aDuty({})

    await runDeadlinesOf({ database }, north, early)
    await admin.query(`update deadlines set status = 'done', closed_at = now()`)
    await recorded(duty, '2026-12-14', '2029-12-14')

    expect(await kept()).toEqual([
      expect.objectContaining({ dueOn: '2029-12-14', status: 'open', closedAt: null }),
    ])
  })

  it('drops when the duty is removed', async () => {
    const duty = await aDuty({})

    await runDeadlinesOf({ database }, north, early)
    await admin.query(`update site_state_duties set deleted_at = now() where id = $1`, [duty])
    await runDeadlinesOf({ database }, north, early)

    expect((await kept()).filter((row) => row.status === 'open')).toEqual([])
  })

  it('drops with its site, with its customer', async () => {
    for (const [table, id] of [
      ['sites', place.site],
      ['customers', place.customer],
    ] as const) {
      await admin.query(
        `begin; set local session_replication_role = replica;
         delete from deadlines; delete from site_state_duties;
         update sites set deleted_at = null; update customers set deleted_at = null; commit;`,
      )
      await aDuty({ installation: place.installation })
      await runDeadlinesOf({ database }, north, early)
      expect(await kept()).toHaveLength(1)

      await admin.query(`update ${table} set deleted_at = now() where id = $1`, [id])
      await runDeadlinesOf({ database }, north, early)

      expect(
        (await kept()).filter((row) => row.status === 'open'),
        table,
      ).toEqual([])
    }
  })

  it('goes on reminding without its installation, deleted or moved to another site', async () => {
    const other = newId<'site'>()

    await admin.query(
      `insert into sites (id, tenant_id, customer_id, designation) values ($1, $2, $3, 'Lager Ehrenfeld')`,
      [other, north, place.customer],
    )

    for (const change of [
      `update installations set deleted_at = now() where id = $1`,
      `update installations set site_id = '${other}' where id = $1`,
    ]) {
      await admin.query(
        `begin; set local session_replication_role = replica;
         delete from deadlines; delete from site_state_duties;
         update installations set deleted_at = null, site_id = '${place.site}'; commit;`,
      )
      const duty = await aDuty({ installation: place.installation })
      await runDeadlinesOf({ database }, north, early)
      expect(await kept()).toEqual([
        expect.objectContaining({ installationId: place.installation }),
      ])

      await admin.query(change, [place.installation])
      await runDeadlinesOf({ database }, north, early)

      expect(
        (await kept()).filter((row) => row.status === 'open'),
        change,
      ).toEqual([
        expect.objectContaining({
          sourceId: duty,
          siteId: place.site,
          installationId: null,
          sourceLabel: 'Brandmeldeanlagen am Objekt Markt Lindenthal',
        }),
      ])
    }
  })
})
