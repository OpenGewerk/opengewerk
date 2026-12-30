import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { berlinClock, type RoleKey, type TenantId } from '@opengewerk/domain'
import { Database, newId, type PrintJob, type Renderer } from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { migrationsFolder } from '../database/migrations.js'
import { applicationDatabaseUrl, connect, resetToMigrated } from '../database/test-database.js'
import { runDeadlineCycle } from '../deadlines/engine.js'
import { compareProceduresOfTheDay } from '../procedures/procedures.js'
import { ApiModule } from './api.module.js'
import { holdQuery, waitingForProcess } from './test-hold.js'
import { testIdentities as identities } from './test-identity.js'

/**
 * The documentation of the procedures (#346), through HTTP: a setting that
 * changed makes a new version, the old one stays, and what the business wrote
 * is in every one after it.
 */

const north = newId<'tenant'>() as TenantId
const south = newId<'tenant'>() as TenantId
const somebody = (userId: string, tenantId: TenantId, ...roles: RoleKey[]) =>
  JSON.stringify({ userId, tenantId, roles })
const owner = somebody('moritz', north, 'owner')
const office = somebody('britta', north, 'office')
const technician = somebody('toni', north, 'technician')
const elsewhere = somebody('moritz', south, 'owner')
const today = berlinClock(new Date()).day

interface Version {
  readonly id: string
  readonly number: number
  readonly changed: readonly string[]
  readonly program: string | null
}

let admin: Pool
let database: Database
let app: INestApplication
let backups: string
let printed: PrintJob[]

const standIn: Renderer = (job) => {
  printed.push(job)

  return Promise.resolve(new TextEncoder().encode('%PDF-1.7 Probedruck'))
}

const http = () => request(app.getHttpServer())
const read = async (who = owner) =>
  (await http().get('/procedure-documentation').set('x-test-identity', who).expect(200)).body as {
    notes: Record<string, string | null>
    versions: Version[]
  }
const compare = async (who = owner) =>
  (
    (await http().post('/procedure-documentation/versions').set('x-test-identity', who).expect(201))
      .body as { number: number | null }
  ).number
const write = (notes: object, who = owner) =>
  http().put('/procedure-documentation/notes').set('x-test-identity', who).send(notes)
const textOf = async (id: string, who = owner) => {
  printed = []
  await http()
    .get(`/procedure-documentation/versions/${id}/pdf`)
    .set('x-test-identity', who)
    .expect(200)
    .expect('content-type', 'application/pdf')

  return printed[0]?.html ?? ''
}
const term = (days: number, from = today) =>
  http()
    .post('/settings/parameters')
    .set('x-test-identity', owner)
    .send({ key: 'invoice.payment_term_days', value: days, from })
    .expect(201)

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  backups = mkdtempSync(join(tmpdir(), 'backups-'))
  writeFileSync(
    join(backups, 'last.json'),
    JSON.stringify({
      finished: new Date().toISOString(),
      archive: 'sicherung.tar',
      bytes: 10,
      encrypted: true,
    }),
  )
  database = Database.connect(applicationDatabaseUrl())

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        renderer: standIn,
        version: '0.12.0',
        backupStatus: backups,
      }),
    ],
  }).compile()

  app = built.createNestApplication()
  await app.init()
  await admin.query(
    `insert into auth_users (id, name, email) values
       ('moritz', 'Moritz Meister', 'moritz@nord.example.de'), ('britta', 'Britta Büro', 'britta@nord.example.de'),
       ('toni', 'Toni Trupp', 'toni@nord.example.de')`,
  )

  for (const [id, name] of [
    [north, 'Elektro Nord GmbH'],
    [south, 'Elektro Süd GmbH'],
  ] as const) {
    await admin.query('insert into tenants (id, name) values ($1, $2)', [id, name])
    await admin.query(
      `insert into tenant_roles (tenant_id, key, label, rights, leads, second_factor) values
         ($1, 'owner', 'Inhaber', '{document.issue,journal.write}', true, true),
         ($1, 'office', 'Büro', '{document.issue}', false, false),
         ($1, 'technician', 'Monteur', '{document.write}', false, false)`,
      [id],
    )
    await admin.query(
      "insert into memberships (tenant_id, user_id, roles) values ($1, 'moritz', '{owner}')",
      [id],
    )
  }
})

beforeEach(async () => {
  await admin.query(
    `begin; set local session_replication_role = replica;
     delete from procedure_versions; delete from procedure_notes; delete from tenant_parameters;
     commit;`,
  )
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(backups, { recursive: true, force: true })
})

describe('the documentation of the procedures', () => {
  it('gets a new version with a setting that changed, and the old one stays', async () => {
    await term(14, '2026-01-01')
    expect(await compare()).toBe(1)
    expect(await compare()).toBeNull()
    await term(30)
    expect(await compare()).toBe(2)

    const { versions } = await read()

    expect(versions).toMatchObject([
      { number: 2, changed: ['Einstellungen für Steuern und Belege'], program: '0.12.0' },
      { number: 1, changed: [], program: '0.12.0' },
    ])
    expect(await textOf(versions[0]?.id ?? '')).toContain('30 Tage')

    const first = await textOf(versions[1]?.id ?? '')

    expect(first).toContain('14 Tage')
    expect(first).not.toContain('30 Tage')
    expect(first).toContain('Fassung 1 vom')
  })

  it('names the roles somebody has, the program, the backup and only what is used', async () => {
    await compare()

    const text = await textOf((await read()).versions[0]?.id ?? '')

    // Nobody is in the office yet, so the role says nothing about the business.
    expect(text).toContain('<td>Belege festschreiben</td><td>Inhaber</td>')
    expect(text).not.toContain('Büro</td>')
    expect(text).toContain('OpenGewerk 0.12.0')
    expect(text).toContain('Die Sicherung ist verschlüsselt.')
    expect(text).not.toMatch(/<h3>(Kassenbuch|Bankkonto|Eingangsrechnungen|Mahnwesen)</)

    await admin.query(
      `begin; set local app.user_id = 'moritz'; set local session_replication_role = replica;
       insert into cash_entries (tenant_id, number, kind, "on", amount_cents, text, created_by)
         values ('${north}', 1, 'contribution', '${today}', 1000, 'Wechselgeld', 'moritz');
       commit;`,
    )
    expect(await compare()).toBe(2)
    expect((await read()).versions[0]?.changed).toEqual([
      'Was der Betrieb mit OpenGewerk erledigt',
      'Kassenbuch',
    ])
    await admin.query(
      `begin; set local session_replication_role = replica; delete from cash_entries; commit;`,
    )
  })

  it('keeps what the business wrote in the version of that day and in those after it', async () => {
    await write({ paper: ' Ordner im Büro ', controls: '' }).expect(204)
    expect((await read()).notes).toEqual({
      paper: 'Ordner im Büro',
      controls: null,
      outside: null,
      operation: null,
    })
    expect((await read()).versions).toMatchObject([{ number: 1 }])
    await term(30)
    await compare()

    const { versions } = await read()

    expect(versions).toHaveLength(2)
    expect(await textOf(versions[0]?.id ?? '')).toContain('Ordner im Büro')
    await write({ paper: 'Regal im Lager' }).expect(204)

    const later = await read()
    const now = await textOf(later.versions[0]?.id ?? '')

    expect(later.versions).toHaveLength(3)
    expect(now).toContain('Regal im Lager')
    expect(now).not.toContain('Ordner im Büro')

    for (const { id } of versions) {
      const then = await textOf(id)

      expect(then).toContain('Ordner im Büro')
      expect(then).not.toContain('Regal im Lager')
    }

    await write({ paper: 'x'.repeat(2_001) }).expect(400)
    // One text alone leaves the others, and what is no object takes nothing away.
    await write({ controls: 'Jeden Freitag' }).expect(204)
    await write([]).expect(400)
    expect((await read()).notes).toMatchObject({
      paper: 'Regal im Lager',
      controls: 'Jeden Freitag',
    })
  })

  it('heads an old version with the name the business had then', async () => {
    await compare()
    await admin.query("update tenants set name = 'Elektro Nord AG' where id = $1", [north])

    const [first] = (await read()).versions

    const paper = await textOf(first?.id ?? '')

    expect(paper).toContain('<div class="keeper-name">Elektro Nord GmbH</div>')
    expect(paper).not.toContain('Elektro Nord AG')
    await admin.query("update tenants set name = 'Elektro Nord GmbH' where id = $1", [north])
  })

  it('is compared once a day by itself, in the name of nobody', async () => {
    let asked = 0
    const instance = () => {
      asked += 1

      return Promise.resolve({ program: '0.12.0', backup: null })
    }
    const at = (hour: string) => new Date(`2026-12-20T${hour}:00Z`)

    await compareProceduresOfTheDay(database, north, instance, at('08:00'))
    await compareProceduresOfTheDay(database, north, instance, at('09:00'))
    expect(asked).toBe(1)
    await term(30, '2026-12-21')
    await compareProceduresOfTheDay(database, north, instance, new Date('2026-12-21T08:00:00Z'))
    expect(asked).toBe(2)

    const { versions } = await read()

    expect(versions).toMatchObject([
      { number: 2, changed: ['Einstellungen für Steuern und Belege'] },
      { number: 1 },
    ])

    const { rows } = await admin.query<{ user_id: string | null; reason: string | null }>(
      `select distinct user_id, reason from audit_entries
        where table_name = 'procedure_versions' and tenant_id = $1 and record_id::text = $2`,
      [north, versions[0]?.id],
    )

    expect(rows).toEqual([{ user_id: null, reason: 'procedures.compared' }])
  })

  it('is compared by the cycle of the deadlines, for every business, and again where it failed', async () => {
    let asked = 0
    const instance = () => {
      asked += 1

      return asked === 1
        ? Promise.reject(new Error('Die Sicherung ist gerade nicht zu lesen.'))
        : Promise.resolve({ program: '0.12.0', backup: null })
    }
    const cycle = () =>
      runDeadlineCycle({ database, now: () => new Date('2027-01-05T08:00:00Z'), instance })
    const count = async () => [
      (await read()).versions.length,
      (await read(elsewhere)).versions.length,
    ]
    const told = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await cycle()
    expect((await count()).sort()).toEqual([0, 1])
    expect(told).toHaveBeenCalledTimes(1)
    told.mockRestore()
    await cycle()
    await cycle()
    expect(await count()).toEqual([1, 1])
    expect(asked).toBe(3)
  })

  it('names a report and a delivery note that were signed on site and have no number yet', async () => {
    const ways = async () => {
      await compare()

      const text = await textOf((await read()).versions[0]?.id ?? '')

      return ['Regieberichte', 'Lieferscheine'].filter((way) => text.includes(`<h3>${way}</h3>`))
    }
    const papers = async (status: string, ...kinds: string[]) => {
      await admin.query(
        `begin; set local app.user_id = 'moritz'; set local session_replication_role = replica;
         delete from documents;
         insert into documents (tenant_id, customer_id, kind, status, document_date, created_by)
           select '${north}', gen_random_uuid(), kind::document_kind, '${status}', '${today}', 'moritz'
             from unnest('{${kinds.join(',')}}'::text[]) as kind;
         commit;`,
      )
    }

    await papers('draft', 'time_and_material_report', 'delivery_note')
    expect(await ways()).toEqual([])
    await papers('signed', 'time_and_material_report')
    expect(await ways()).toEqual(['Regieberichte'])
    await papers('signed', 'delivery_note')
    expect(await ways()).toEqual(['Lieferscheine'])
    await papers('draft')
  })

  it('says how the mailbox works from the day it is set up, before an invoice has come', async () => {
    await admin.query(
      `begin; set local app.user_id = 'moritz';
       insert into invoice_mailboxes (tenant_id, host, port, security, username, folder)
         values ('${north}', 'imap.example.de', 993, 'tls', 'rechnung', 'INBOX');
       commit;`,
    )
    await compare()

    const text = await textOf((await read()).versions[0]?.id ?? '')

    expect(text).toContain('<h3>Eingangsrechnungen</h3>')
    expect(text).toContain('Aus dem Rechnungspostfach holt OpenGewerk')
    await admin.query(
      "begin; set local app.user_id = 'moritz'; delete from invoice_mailboxes; commit;",
    )
  })

  it('takes settings that are saved together from one moment', async () => {
    const set = (months: number, extension: number) =>
      admin.query(
        `begin; set local app.user_id = 'moritz'; set local session_replication_role = replica;
         delete from tenant_parameters;
         insert into tenant_parameters (tenant_id, key, value, unit, valid_from) values
           ('${north}', 'vat_return.months', ${String(months)}, 'months', '2026-01-01'),
           ('${north}', 'vat_return.extension', ${String(extension)}, 'flag', '2026-01-01');
         commit;`,
      )

    await set(3, 1)

    const reading = holdQuery((_, values) => values.includes('vat_return.extension'))
    const comparing = compare()

    await reading.reached
    await set(1, 0)
    reading.release()
    await comparing

    const text = await textOf((await read()).versions[0]?.id ?? '')

    expect(text).toContain('Jeden Monat')
    expect(text).not.toContain('Dauerfristverlängerung')
  })

  it('writes one version where two compare at once', async () => {
    const insert = holdQuery((text) => text.startsWith('insert into "procedure_versions"'))
    const first = compare()

    await insert.reached

    const second = compare()

    await waitingForProcess(admin, insert.holder(), second)
    insert.release()
    expect([await first, await second]).toEqual([1, null])
    expect((await read()).versions).toHaveLength(1)
  })

  it('saves a text while somebody compares, one after the other', async () => {
    await write({ paper: 'Ordner' }).expect(204)
    await term(30)

    // Held with the lock of the business, before it reads the texts.
    const reading = holdQuery((text) => text.includes('from "procedure_notes"'))
    const comparing = compare()

    await reading.reached

    const saving = write({ paper: 'Regal' }).then((answer) => answer.status)

    await waitingForProcess(admin, reading.holder(), saving)
    reading.release()
    expect([await comparing, await saving]).toEqual([2, 204])
    expect((await read()).versions).toMatchObject([
      { number: 3, changed: ['Belege auf Papier'] },
      { number: 2 },
      { number: 1 },
    ])
  })

  it('names no role whose only access is blocked, and what goes out by itself', async () => {
    const { rows } = await admin.query<{ id: string }>(
      "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Familie Berg') returning id",
      [north],
    )

    await admin.query(
      "insert into memberships (tenant_id, user_id, roles, blocked_at) values ($1, 'britta', '{office}', now())",
      [north],
    )
    await admin.query(
      "insert into memberships (tenant_id, user_id, roles, last_day) values ($1, 'toni', '{technician}', current_date - 2)",
      [north],
    )
    await admin.query(
      "insert into customer_dunning (tenant_id, customer_id, mode) values ($1, $2, 'automatic')",
      [north, rows[0]?.id],
    )
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into dunning_notices (tenant_id, document_id, level_position, level_name, pay_until, text)
         values ('${north}', gen_random_uuid(), 1, 'Erinnerung', '${today}', 'Bitte zahlen');
       commit;`,
    )
    await compare()

    const text = await textOf((await read()).versions[0]?.id ?? '')

    expect(text).not.toMatch(/(Büro|Monteur)<\/td>/)
    expect(text).toContain('schreibt OpenGewerk die Mahnung selbst fest')
    await admin.query(
      `begin; set local session_replication_role = replica;
       delete from dunning_notices; delete from customer_dunning; delete from memberships where user_id in ('britta', 'toni');
       commit;`,
    )
  })

  it('is read in the office and written by whoever changes the settings, in the own business', async () => {
    await compare()

    const { versions } = await read(office)

    expect(versions).toHaveLength(1)
    expect(await textOf(versions[0]?.id ?? '', office)).toContain('Fassung 1 vom')
    await http()
      .get(`/procedure-documentation/versions/${versions[0]?.id ?? ''}/pdf`)
      .set('x-test-identity', technician)
      .expect(403)
    await write({ paper: 'Ordner' }, office).expect(403)
    await http()
      .post('/procedure-documentation/versions')
      .set('x-test-identity', office)
      .expect(403)
    await http().get('/procedure-documentation').set('x-test-identity', technician).expect(403)
    await write({ paper: 'Ordner Nord', controls: 'c', outside: 'o', operation: 'b' }).expect(204)
    expect(await read(elsewhere)).toMatchObject({
      notes: { paper: null, controls: null, outside: null, operation: null },
      versions: [],
    })
    await http()
      .get(`/procedure-documentation/versions/${versions[0]?.id ?? ''}/pdf`)
      .set('x-test-identity', elsewhere)
      .expect(404)
  })

  it('refuses to change or delete a version, whoever asks', async () => {
    await compare()

    for (const statement of [
      "update procedure_versions set content = 'anders'",
      'delete from procedure_versions',
    ]) {
      await expect(admin.query(statement)).rejects.toThrow(/weder geändert noch gelöscht/)
    }
  })
})

describe('the rollback of 0216', () => {
  const rollback = readFileSync(
    join(migrationsFolder, 'down', '0216_procedure_documentation.sql'),
    'utf8',
  )
  /** Whether the tables are gone after it, in a transaction thrown away, as the owner of the tables. */
  const gone = async (): Promise<boolean> => {
    const client = await admin.connect()

    try {
      await client.query('begin; set local role opengewerk_owner')
      await client.query(rollback)

      const { rowCount } = await client.query(
        "select 1 from information_schema.tables where table_name like 'procedure\\_%'",
      )

      return rowCount === 0
    } finally {
      await client.query('rollback')
      client.release()
    }
  }

  it('takes the tables while nothing stands in them', async () => {
    expect(await gone()).toBe(true)
  })

  it.each([
    [
      'a version, also the first of today',
      async () => {
        await compare()
      },
    ],
    [
      'something the business wrote, though no version has it',
      async () => {
        await write({ paper: 'Ordner' }).expect(204)
        await admin.query(
          `begin; set local session_replication_role = replica;
           delete from procedure_versions; commit;`,
        )
      },
    ],
  ])('stops where there is %s', async (_what, prepare) => {
    await prepare()
    await expect(gone()).rejects.toThrow(/die Rücknahme von 0216 bricht ab/)
  })
})
