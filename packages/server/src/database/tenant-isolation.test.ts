import { createHash } from 'node:crypto'

import { defaultLetterPaperLayout, type TenantId } from '@opengewerk/domain'
import { Database, newId } from '@opengewerk/platform-server'
import { type SQL, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import * as schema from './schema/index.js'
import {
  applicationDatabaseUrl,
  checkViolation,
  connect,
  foreignKeyViolation,
  foundationDefinerFunctions,
  insufficientPrivilege,
  keysBetweenTenantTables,
  readDefinerFunctions,
  readPolicies,
  refusedBy,
  resetToMigrated,
  tableProtections,
  unprotected,
  withoutTheTenant,
} from './test-database.js'

/**
 * Row level security is a property of the database, not of the ORM, so these
 * tests talk to a real PostgreSQL through the role the application uses. A
 * superuser walks past every policy, which is exactly why the application must
 * never be one, and why a test run as superuser would prove nothing.
 */

let admin: Pool
let database: Database

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()

  // Creating a tenant is not something the application role does: it has no
  // tenant context yet, and the policy on `tenants` would refuse it. This is
  // the job of whoever sets up the instance.
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north.id,
    north.name,
    south.id,
    south.name,
  ])

  // The same data on both sides, so that nothing can pass by accident: if a
  // query returned the wrong tenant's rows, the count alone would not show it.
  for (const tenant of [north, south]) {
    const customerId = newId<'customer'>()
    await admin.query('insert into customers (id, tenant_id, kind, name) values ($1, $2, $3, $4)', [
      customerId,
      tenant.id,
      'business',
      'Gleicher Name GmbH',
    ])
    await admin.query(
      'insert into sites (tenant_id, customer_id, designation) values ($1, $2, $3)',
      [tenant.id, customerId, 'Gleiche Bezeichnung'],
    )
  }

  database = Database.connect(applicationDatabaseUrl())
})

afterAll(async () => {
  await database.close()
  await admin.end()
})

describe('the tables', () => {
  it('all have row level security enabled and forced, with a policy and a grant', async () => {
    // The check that keeps this working. A table added by a later migration
    // that forgets any of the three is a leak nobody would notice, because
    // everything still works: the rows are simply visible to everyone.
    //
    // The question itself is the foundation's (ADR 0010): every application
    // asks it of its own catalogue.
    const tables = await tableProtections(admin)

    // The floor moves with the schema and is only here so that a query which
    // returns nothing cannot pass as "no table unprotected". It stood at 14,
    // the count right after the first migration, while five migrations have
    // been added since.
    expect(tables.length).toBeGreaterThanOrEqual(21)
    // The one exception, decided on 30.10.2026 (#461, ADR 0015): the search
    // over the catalogue, which the application has no right on and reaches
    // only through `article_search_hits`. Not forced, so that its owner reads
    // it with the trigram index; held here in exactly that state, and a right
    // for the application or a lost policy turns this red.
    expect(unprotected(tables)).toEqual([
      {
        table: 'article_search',
        enabled: true,
        forced: false,
        policies: 1,
        granted: false,
        openToEveryRole: false,
      },
    ])
  })

  /**
   * The test above asks whether a table has a policy, not what the policy
   * says. A later one with `using (true)`, or one that compares against the
   * wrong setting, would have passed it and opened the table to every
   * business (#148). So this reads the expression of every policy the
   * application falls under and holds it against the one comparison that is
   * allowed: the tenant of the row against the tenant of the transaction.
   *
   * A restrictive policy with that comparison covers a table on its own,
   * because it is ANDed with whatever else there is; that is how the audit log
   * and the change sequence let their trigger write while nobody else can.
   * Anything else that opens a table outside a business is on a list with its
   * reason, and the list is checked against the catalogue as well, so an entry
   * cannot outlive its policy.
   *
   * Since the foundation was taken out (ADR 0010) the reading and the list are
   * its own. The open policy the first run inserts through is no longer on
   * that list: the restrictive one beside it fences it, the reading sees that,
   * and listed it would have been excused whether the fence stands or not.
   */
  it('let the application reach a row only through the tenant of the transaction', async () => {
    // The exceptions are the two of the foundation, the chooser after a sign
    // in, which reads its memberships and the names of its businesses outside
    // any business. This application has added none of its own.
    const reading = await readPolicies(admin)

    // Floor, for the same reason as above: 37 tables carried a tenant on
    // 23.09.2026, and a query that finds none must not pass as "all fenced".
    expect(reading.tables).toBeGreaterThanOrEqual(37)
    expect(reading.violations).toEqual([])
    expect(reading.stale).toEqual([])
  })

  /**
   * A function that runs as its definer runs as the owner of the tables,
   * whoever calls it, and so walks past every policy above. Each is a way
   * that was opened on purpose for one question, and each is on a list with
   * its reason: the ones of the foundation there, the one of this application
   * here. A migration that adds one, or leaves one behind it meant to
   * replace, turns this red.
   *
   * And none of them is open to every role. The counter of the sync was,
   * from 0004 until 0068 (#471): created without a word about who may call
   * it, which means everybody.
   */
  it('let a function past them only where a list says why, and no role call one that has no business to', async () => {
    const reading = await readDefinerFunctions(admin, {
      ...foundationDefinerFunctions,
      'reserve_sync_sequences(amount integer)':
        'an import takes its block of change numbers at its very end, in one step (#297)',
      'article_search_hits(pattern text)':
        'the search over the catalogue reads its table with the trigram index and asks for the tenant itself (#461)',
      'article_search_of_articles()':
        'an article writes its row of the search, which the application has no right on (#461)',
      'article_search_of_supplier_articles()':
        "a supplier's number writes its row of the search, which the application has no right on (#461)",
      'supplier_deletion_begins()':
        'only the deletion of a supplier itself says that it is under way, the application has no right to (#1443)',
      'supplier_deletion_ends()':
        'takes back what supplier_deletion_begins() said, at the end of the same statement (#1443)',
      'tax_firm_for(hash text)':
        'a tax firm asks without a session, and only its code or token names the tenant (#351)',
      'calendar_feed_for(hash text)':
        'a calendar asks without a session, and only the token in its address names the tenant (#291)',
      'document_file_takes_its_file()':
        'the file of a document goes with its customer, and the application may not delete files (#845)',
      'bank_statement_takes_its_file()':
        'the file of a bank statement goes with it, and the application may not delete files (#1331)',
      'mailbox_file_takes_its_file()':
        'the file of a mail goes with its row, and the application may not delete files (#339)',
      'qualification_takes_its_certificate()':
        'the certificate of a qualification goes with the file of its person, and the application may not delete files (#846)',
      'replaced_certificate_takes_its_file()':
        'a certificate a qualification named before goes with the file of its person, and the application may not delete files (#802)',
      'conflict_of_erased_record_kept_empty()':
        'a conflict waits for a deletion that runs and keeps no value of a record it emptied, and the application has no right on the counters (GHSA-6c73-4mm5-wv3m)',
    })

    expect(reading).toEqual({ unexplained: [], stale: [], openToEveryRole: [] })
  })
})

describe('a tenant', () => {
  it('sees only its own rows, even without a where clause', async () => {
    const seenByNorth = await database.forTenant({ tenantId: north.id }, (tx) =>
      tx.select().from(schema.customers),
    )
    const seenBySouth = await database.forTenant({ tenantId: south.id }, (tx) =>
      tx.select().from(schema.customers),
    )

    expect(seenByNorth).toHaveLength(1)
    expect(seenBySouth).toHaveLength(1)
    expect(seenByNorth[0]?.tenantId).toBe(north.id)
    expect(seenBySouth[0]?.tenantId).toBe(south.id)
    expect(seenByNorth[0]?.id).not.toBe(seenBySouth[0]?.id)
  })

  it('sees nothing of the other tenant through a join either', async () => {
    const rows = await database.forTenant({ tenantId: north.id }, (tx) =>
      tx
        .select({ site: schema.sites.id, customer: schema.customers.id })
        .from(schema.sites)
        .innerJoin(schema.customers, sql`true`),
    )

    // A join without a sensible condition is a mistake, and it still must not
    // reach across: one site and one customer, both from this tenant.
    expect(rows).toHaveLength(1)
  })

  it('cannot read a row of the other tenant by its id', async () => {
    const foreign = await database.forTenant({ tenantId: south.id }, (tx) =>
      tx.select().from(schema.customers),
    )
    const foreignId = foreign[0]?.id
    if (!foreignId) {
      throw new Error('The other tenant has no customer to try')
    }

    const found = await database.forTenant({ tenantId: north.id }, (tx) =>
      tx
        .select()
        .from(schema.customers)
        .where(sql`${schema.customers.id} = ${foreignId}`),
    )

    expect(found).toEqual([])
  })

  it('cannot write a row into the other tenant', async () => {
    const refused = await refusedBy(
      database.forTenant({ tenantId: north.id }, (tx) =>
        tx.insert(schema.customers).values({
          tenantId: south.id,
          kind: 'business',
          name: 'Untergeschoben',
        }),
      ),
    )
    // The WITH CHECK half of the policy. Without it a tenant could write rows
    // it would then not be able to see, which is the worst of both worlds.
    expect(refused.code).toBe(insufficientPrivilege)

    const stillOne = await database.forTenant({ tenantId: south.id }, (tx) =>
      tx.select().from(schema.customers),
    )
    expect(stillOne).toHaveLength(1)
  })

  it('cannot update a row of the other tenant', async () => {
    const changed = await database.forTenant({ tenantId: north.id }, (tx) =>
      tx
        .update(schema.customers)
        .set({ name: 'Umbenannt' })
        .where(sql`true`)
        .returning(),
    )

    // Its own row, and only that one. The other tenant is not visible, so the
    // update does not reach it rather than being refused: invisible rows are
    // not updated.
    expect(changed).toHaveLength(1)
    expect(changed[0]?.tenantId).toBe(north.id)

    const untouched = await database.forTenant({ tenantId: south.id }, (tx) =>
      tx.select().from(schema.customers),
    )
    expect(untouched[0]?.name).toBe('Gleicher Name GmbH')
  })

  it('cannot delete a row of the other tenant', async () => {
    const deleted = await database.forTenant({ tenantId: north.id }, (tx) =>
      tx
        .delete(schema.sites)
        .where(sql`true`)
        .returning(),
    )
    expect(deleted).toHaveLength(1)
    expect(deleted[0]?.tenantId).toBe(north.id)

    const stillThere = await database.forTenant({ tenantId: south.id }, (tx) =>
      tx.select().from(schema.sites),
    )
    expect(stillThere).toHaveLength(1)
  })
})

/**
 * The table the policy sits on rather than points at. Everywhere else the
 * tenant is a foreign key; here it is the primary key, and that is a different
 * enough case to be worth its own run with two tenants in the database.
 */
describe('the tenants table', () => {
  it('shows a tenant its own row and no other', async () => {
    const seenByNorth = await database.forTenant({ tenantId: north.id }, (tx) =>
      tx.select().from(schema.tenants),
    )
    const seenBySouth = await database.forTenant({ tenantId: south.id }, (tx) =>
      tx.select().from(schema.tenants),
    )

    expect(seenByNorth).toHaveLength(1)
    expect(seenBySouth).toHaveLength(1)
    expect(seenByNorth[0]?.id).toBe(north.id)
    expect(seenBySouth[0]?.id).toBe(south.id)
  })

  it('cannot be created, deleted or given another id by the application role', async () => {
    // Reading was never the hole. The policy narrowed that to the session
    // tenant from the first migration on. What stood open was the blanket
    // grant from 0001: a tenant could delete its own row, which the foreign
    // keys would follow all the way down. Since 0047 it may change its name,
    // and that is all (#276).
    const inserted = await refusedBy(
      database.forTenant({ tenantId: north.id }, (tx) =>
        tx.insert(schema.tenants).values({ name: 'Selbst angelegt' }),
      ),
    )
    expect(inserted.code).toBe(insufficientPrivilege)

    const moved = await refusedBy(
      database.forTenant({ tenantId: north.id }, (tx) =>
        tx
          .update(schema.tenants)
          .set({ id: newId<'tenant'>() })
          .where(sql`true`),
      ),
    )
    expect(moved.code).toBe(insufficientPrivilege)

    const removed = await refusedBy(
      database.forTenant({ tenantId: north.id }, (tx) =>
        tx.delete(schema.tenants).where(sql`true`),
      ),
    )
    expect(removed.code).toBe(insufficientPrivilege)

    const { rows } = await admin.query<{ count: string }>('select count(*) from tenants')
    expect(rows[0]?.count).toBe('2')
  })

  it('renames its own business and no other (#276)', async () => {
    const { rows: before } = await admin.query<{ id: string; name: string }>(
      'select id, name from tenants order by id',
    )

    // No condition at all: the policy alone decides which row that reaches.
    await database.forTenant({ tenantId: north.id }, (tx) =>
      tx
        .update(schema.tenants)
        .set({ name: 'Nord umbenannt', updatedAt: new Date() })
        .where(sql`true`),
    )

    const { rows: after } = await admin.query<{ id: string; name: string }>(
      'select id, name from tenants order by id',
    )

    expect(after).toEqual(
      before.map((row) => (row.id === north.id ? { ...row, name: 'Nord umbenannt' } : row)),
    )

    await admin.query('update tenants set name = $2 where id = $1', [
      north.id,
      before.find((row) => row.id === north.id)?.name,
    ])
  })
})

describe('without a tenant', () => {
  it('refuses before it even takes a connection', async () => {
    await expect(
      database.forTenant({ tenantId: '' as TenantId }, async (tx) =>
        tx.select().from(schema.customers),
      ),
    ).rejects.toThrow(/Not a tenant id/)

    await expect(
      database.forTenant({ tenantId: 'kein-mandant' as TenantId }, async (tx) =>
        tx.select().from(schema.customers),
      ),
    ).rejects.toThrow(/Not a tenant id/)
  })

  it('shows nothing when the setting is missing on the connection itself', async () => {
    // The layer above is one guard; this is the other. Even a query that gets
    // past the application somehow sees an empty database without the setting,
    // because the policy compares against null and null matches no row.
    const bare = await connectAsApplication()

    try {
      const { rows } = await bare.query('select * from customers')
      expect(rows).toEqual([])

      await expect(
        bare.query("insert into customers (tenant_id, kind, name) values ($1, 'business', 'X')", [
          north.id,
        ]),
      ).rejects.toThrow(/row-level security/i)
    } finally {
      await bare.end()
    }
  })

  it('does not inherit the tenant of the previous transaction', async () => {
    // The setting is local to the transaction. If it were not, a pooled
    // connection would hand the last tenant's rows to whoever gets it next,
    // and that is the kind of leak that only shows up under load.
    await database.forTenant({ tenantId: north.id }, (tx) => tx.select().from(schema.customers))

    const leaked = await database.forTenant({ tenantId: south.id }, (tx) =>
      tx.select().from(schema.customers),
    )
    expect(leaked).toHaveLength(1)
    expect(leaked[0]?.tenantId).toBe(south.id)

    const setting = await database.forTenant({ tenantId: south.id }, async (tx) => {
      const result = await tx.execute(sql`select current_setting('app.tenant_id', true) as value`)

      return (result.rows[0] as { value: string | null }).value
    })
    expect(setting).toBe(south.id)
  })
})

/** The key of the lines, which the trigger in front of it keeps from the list. */
const lineKey = 'document_lines_document_in_tenant'

/** The key of the photo of a defect (#311), behind the trigger that holds where the photo lies. */
const defectPhotoKey = 'attachments_defect_in_tenant'

/** The key of the own account of a line of the journal (#321), behind the trigger that sets it. */
const journalOwnAccountKey = 'journal_lines_own_account_in_tenant'

/** The key of the booking a reversal cancels (#321), behind the trigger that finds it. */
const journalReversalKey = 'journal_entries_reverses_in_tenant'

/** The key of the booking of a line of the journal (#321), behind the trigger that looks for it. */
const journalLineEntryKey = 'journal_lines_entry_in_tenant'

/**
 * The keys of the search over the catalogue (#461, ADR 0015), which the
 * application cannot write at all: its triggers write it as the owner, from
 * the rows of an article or a link of the same business.
 */
const searchKeys = [
  { key: 'article_search_article_in_tenant', column: 'article_id', target: 'article' },
  {
    key: 'article_search_link_in_tenant',
    column: 'supplier_article_id',
    target: 'supplierArticle',
  },
] as const

/**
 * The keys of a link to a PV system (#300), which the trigger holding the link
 * stands in front of: they have a case of their own below, as the line has.
 */
const pvLinks = [
  { key: 'installations_pv_system_in_tenant', column: 'pv_system_id', target: 'installation' },
  { key: 'installations_inverter_in_tenant', column: 'inverter_id', target: 'inverter' },
] as const

/**
 * Every key between two records of a business, with the write that tries it.
 * An update where the application may change the row, an insert where it may
 * only add one: snapshots, files and signatures are written once and never
 * again.
 */
const crossings: readonly {
  readonly key: string
  readonly write: (own: Planted, other: Planted) => SQL
}[] = [
  {
    key: 'contacts_customer_in_tenant',
    write: (own, other) => repoint('contacts', 'customer_id', own.customerContact, other.customer),
  },
  {
    key: 'contacts_site_in_tenant',
    write: (own, other) => repoint('contacts', 'site_id', own.siteContact, other.site),
  },
  {
    key: 'sites_customer_in_tenant',
    write: (own, other) => repoint('sites', 'customer_id', own.site, other.customer),
  },
  {
    key: 'installations_site_in_tenant',
    write: (own, other) => repoint('installations', 'site_id', own.installation, other.site),
  },
  {
    key: 'appliances_site_in_tenant',
    write: (own, other) => repoint('appliances', 'site_id', own.appliance, other.site),
  },
  {
    key: 'jobs_customer_in_tenant',
    write: (own, other) => repoint('jobs', 'customer_id', own.job, other.customer),
  },
  {
    key: 'jobs_site_in_tenant',
    write: (own, other) => repoint('jobs', 'site_id', own.job, other.site),
  },
  {
    key: 'jobs_installation_in_tenant',
    write: (own, other) => repoint('jobs', 'installation_id', own.job, other.installation),
  },
  {
    // The contract whose deadline made a service job (#294), with its day and
    // the kind its check asks for, so that only the key is left to refuse.
    key: 'jobs_maintenance_contract_in_tenant',
    write: (own, other) =>
      sql`update jobs set kind = 'service', maintenance_due_on = '2026-11-15',
            maintenance_contract_id = ${other.maintenanceContract} where id = ${own.job}`,
  },
  {
    // The contract a recurring invoice bills a period of (#295), with the kind
    // and the period its check asks for.
    key: 'documents_maintenance_contract_in_tenant',
    write: (own, other) =>
      sql`update documents set kind = 'recurring_invoice', service_from = '2026-11-01',
            maintenance_contract_id = ${other.maintenanceContract} where id = ${own.document}`,
  },
  {
    // Inserts, since an entry in the history is written once (#313).
    key: 'communications_customer_in_tenant',
    write: (own, other) =>
      sql`insert into communications (tenant_id, customer_id, kind, text, happened_at)
            values (${own.tenant}, ${other.customer}, 'note', 'Schlüssel beim Hausmeister.', now())`,
  },
  {
    key: 'communications_site_in_tenant',
    write: (own, other) =>
      sql`insert into communications (tenant_id, customer_id, site_id, kind, text, happened_at)
            values (${own.tenant}, ${own.customer}, ${other.site}, 'note', 'Schlüssel beim Hausmeister.', now())`,
  },
  {
    // Inserts, since a request is recorded once; with a person, whom the
    // trigger takes from the transaction (#845).
    key: 'erasure_requests_customer_in_tenant',
    write: (own, other) =>
      sql`with person as (select set_config('app.user_id', 'lena', true))
          insert into erasure_requests (tenant_id, customer_id, received_on, channel, answer_due_on, created_by)
          select ${own.tenant}, ${other.customer}, '2026-11-02', 'email', '2026-12-02', 'lena' from person`,
  },
  // A request for access (#318), recorded once as well: about a customer, a
  // lead or a file of another business.
  ...(
    [
      ['access_requests_customer_in_tenant', 'customer', 'customer_id'],
      ['access_requests_prospect_in_tenant', 'prospect', 'prospect_id'],
      ['access_requests_person_in_tenant', 'person', 'person_id'],
    ] as const
  ).map(([key, subject, column]) => ({
    key,
    write: (own: Planted, other: Planted) =>
      sql`with person as (select set_config('app.user_id', 'lena', true))
          insert into access_requests (tenant_id, subject, ${sql.identifier(column)}, received_on, channel, answer_due_on, created_by)
          select ${own.tenant}, ${subject}, ${other[subject]}, '2026-11-02', 'email', '2026-12-02', 'lena' from person`,
  })),
  {
    key: 'offer_declines_document_in_tenant',
    write: (own, other) =>
      repoint('offer_declines', 'document_id', own.offerDecline, other.document),
  },
  {
    key: 'prospects_customer_in_tenant',
    write: (own, other) => repoint('prospects', 'customer_id', own.prospect, other.customer),
  },
  {
    key: 'prospects_site_in_tenant',
    write: (own, other) => repoint('prospects', 'site_id', own.prospect, other.site),
  },
  {
    key: 'maintenance_contracts_customer_in_tenant',
    write: (own, other) =>
      repoint('maintenance_contracts', 'customer_id', own.maintenanceContract, other.customer),
  },
  {
    key: 'maintenance_contracts_site_in_tenant',
    write: (own, other) =>
      repoint('maintenance_contracts', 'site_id', own.maintenanceContract, other.site),
  },
  {
    key: 'maintenance_contracts_quote_in_tenant',
    write: (own, other) =>
      repoint('maintenance_contracts', 'quote_id', own.maintenanceContract, other.document),
  },
  {
    key: 'jobs_parent_in_tenant',
    write: (own, other) => repoint('jobs', 'parent_job_id', own.job, other.job),
  },
  {
    // Who is on a job (#140). Inserts, because the application may only mark
    // an assignment deleted and never move one.
    key: 'job_assignments_job_in_tenant',
    write: (own, other) =>
      sql`insert into job_assignments (tenant_id, job_id, user_id)
            values (${own.tenant}, ${other.job}, ${own.user})`,
  },
  {
    key: 'job_assignments_person_works_here',
    write: (own, other) =>
      sql`insert into job_assignments (tenant_id, job_id, user_id)
            values (${own.tenant}, ${own.job}, ${other.user})`,
  },
  {
    // The tags of a customer and a site (#314). Inserts, because the
    // application may only mark one deleted and never move it.
    key: 'customer_tags_customer_in_tenant',
    write: (own, other) =>
      sql`insert into customer_tags (tenant_id, customer_id, tag_id)
            values (${own.tenant}, ${other.customer}, ${own.tag})`,
  },
  {
    key: 'customer_tags_tag_in_tenant',
    write: (own, other) =>
      sql`insert into customer_tags (tenant_id, customer_id, tag_id)
            values (${own.tenant}, ${own.customer}, ${other.tag})`,
  },
  {
    key: 'site_tags_site_in_tenant',
    write: (own, other) =>
      sql`insert into site_tags (tenant_id, site_id, tag_id)
            values (${own.tenant}, ${other.site}, ${own.tag})`,
  },
  {
    key: 'site_tags_tag_in_tenant',
    write: (own, other) =>
      sql`insert into site_tags (tenant_id, site_id, tag_id)
            values (${own.tenant}, ${own.site}, ${other.tag})`,
  },
  {
    // An inspection of the state taken over at a site (#1293), never at a site
    // or an installation of another business.
    key: 'site_state_duties_site_in_tenant',
    write: (own, other) =>
      sql`insert into site_state_duties
            (tenant_id, site_id, state, rule_key, rule_valid_from, building_kind, system_kind,
             interval_months, interval_from_ordinance, inspector, source, law, taken_over_on)
            values (${own.tenant}, ${other.site}, 'DE-NW', 'technical_installations', '2009-12-28',
                    'retail', 'fire_alarm', 36, true, 'certified_expert', '§ 1', 'PrüfVO NRW', current_date)`,
  },
  {
    key: 'site_state_duties_installation_in_tenant',
    write: (own, other) =>
      sql`insert into site_state_duties
            (tenant_id, site_id, installation_id, state, rule_key, rule_valid_from, building_kind,
             system_kind, interval_months, interval_from_ordinance, inspector, source, law, taken_over_on)
            values (${own.tenant}, ${own.site}, ${other.installation}, 'DE-NW', 'technical_installations',
                    '2009-12-28', 'retail', 'fire_alarm', 36, true, 'certified_expert', '§ 1', 'PrüfVO NRW',
                    current_date)`,
  },
  {
    // The ways into a site (#286). Inserts: the application may not move an
    // access to another site, and a showing is written once, its person from
    // the request as it would be for a device.
    key: 'site_accesses_site_in_tenant',
    write: (own, other) =>
      sql`insert into site_accesses (tenant_id, site_id, designation)
            values (${own.tenant}, ${other.site}, 'Schlüsseltresor')`,
  },
  {
    key: 'site_access_reveals_access_in_tenant',
    write: (own, other) =>
      sql`insert into site_access_reveals (tenant_id, site_access_id, revealed_at)
            select ${own.tenant}, ${other.siteAccess}, now()
              from (select set_config('app.user_id', ${own.user}, true)) as acting`,
  },
  {
    key: 'site_access_reveals_person_works_here',
    write: (own, other) =>
      sql`insert into site_access_reveals (tenant_id, site_access_id, revealed_at)
            select ${own.tenant}, ${own.siteAccess}, now()
              from (select set_config('app.user_id', ${other.user}, true)) as acting`,
  },
  {
    key: 'site_access_deliveries_access_in_tenant',
    write: (own, other) =>
      sql`insert into site_access_deliveries (tenant_id, site_access_id, user_id, device_id, value_set_at)
            values (${own.tenant}, ${other.siteAccess}, ${own.user}, 'phone', now())`,
  },
  {
    key: 'site_access_deliveries_person_works_here',
    write: (own, other) =>
      sql`insert into site_access_deliveries (tenant_id, site_access_id, user_id, device_id, value_set_at)
            values (${own.tenant}, ${own.siteAccess}, ${other.user}, 'phone', now())`,
  },
  {
    // An insert and not a repoint: a follow-up names the job before it when it
    // is made (#170), and the trigger refuses any later change before the key
    // is asked. On an insert the trigger finds no job of another business and
    // leaves the answer to the key.
    key: 'jobs_predecessor_in_tenant',
    write: (own, other) =>
      sql`insert into jobs (tenant_id, customer_id, kind, designation, predecessor_job_id)
            values (${own.tenant}, ${own.customer}, 'service', 'Wallbox', ${other.job})`,
  },
  {
    key: 'documents_customer_in_tenant',
    write: (own, other) => repoint('documents', 'customer_id', own.document, other.customer),
  },
  {
    key: 'documents_job_in_tenant',
    write: (own, other) => repoint('documents', 'job_id', own.document, other.job),
  },
  {
    key: 'documents_site_in_tenant',
    write: (own, other) => repoint('documents', 'site_id', own.document, other.site),
  },
  {
    key: 'documents_installation_in_tenant',
    write: (own, other) =>
      repoint('documents', 'installation_id', own.document, other.installation),
  },
  {
    key: 'documents_predecessor_in_tenant',
    write: (own, other) =>
      repoint('documents', 'predecessor_document_id', own.document, other.document),
  },
  {
    // An invoice that bills a recurring invoice again (#1239), written fresh,
    // since only an invoice may name one.
    key: 'documents_rebilled_invoice_in_tenant',
    write: (own, other) =>
      sql`insert into documents (tenant_id, customer_id, kind, document_date, rebilled_invoice_id)
            values (${own.tenant}, ${own.customer}, 'final_invoice', '2026-10-01', ${other.document})`,
  },
  {
    key: 'document_snapshots_document_in_tenant',
    write: (own, other) =>
      sql`insert into document_snapshots (tenant_id, document_id, content)
            values (${own.tenant}, ${other.document}, '{}'::jsonb)`,
  },
  {
    // The sources of a collective invoice (#135). Its trigger asks for both
    // documents under the policy, finds the one of another business nowhere
    // and leaves the answer to the key.
    key: 'document_sources_document_in_tenant',
    write: (own, other) =>
      sql`insert into document_sources (tenant_id, document_id, source_document_id, position)
            values (${own.tenant}, ${other.document}, ${own.document}, 1)`,
  },
  {
    key: 'document_sources_source_in_tenant',
    write: (own, other) =>
      sql`insert into document_sources (tenant_id, document_id, source_document_id, position)
            values (${own.tenant}, ${own.document}, ${other.document}, 1)`,
  },
  {
    // A payment is money of a customer of its own business (#327), and goes
    // to invoices of that business.
    key: 'payments_customer_in_tenant',
    write: (own, other) =>
      sql`insert into payments (tenant_id, customer_id, amount_cents, received_on)
            values (${own.tenant}, ${other.customer}, 100, '2026-09-01')`,
  },
  {
    key: 'payment_allocations_payment_in_tenant',
    write: (own, other) =>
      sql`insert into payment_allocations (tenant_id, payment_id, kind, amount_cents, allocated_on)
            values (${own.tenant}, ${other.payment}, 'refund', 100, '2026-09-01')`,
  },
  {
    key: 'payment_allocations_document_in_tenant',
    write: (own, other) =>
      sql`insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
            values (${own.tenant}, ${own.payment}, 'invoice', ${other.document}, 100, '2026-09-01')`,
  },
  {
    // A release names the Rechnungskorrektur it gives back for (#330), of its
    // own business.
    key: 'payment_allocations_correction_in_tenant',
    write: (own, other) =>
      sql`insert into payment_allocations
            (tenant_id, payment_id, kind, document_id, correction_id, amount_cents, allocated_on, split)
            values (${own.tenant}, ${own.payment}, 'release', ${own.document}, ${other.document}, 100,
                    '2026-09-01', '{"netCents":84,"taxCents":16,"grossCents":100,"byRate":[]}'::jsonb)`,
  },
  {
    // A claim names the reversed payment whose refund it covers (#1318), of
    // its own business.
    key: 'payment_allocations_claim_in_tenant',
    write: (own, other) =>
      sql`insert into payment_allocations (tenant_id, payment_id, kind, claim_payment_id, amount_cents, allocated_on)
            values (${own.tenant}, ${own.payment}, 'claim', ${other.payment}, 100, '2026-09-01')`,
  },
  {
    // The cash book (#336): a note of cash at a job of its own business, and
    // a line naming a payment, a note, a line and a booking of its own.
    key: 'cash_notes_job_in_tenant',
    write: (own, other) =>
      sql`insert into cash_notes (tenant_id, job_id, amount_cents, received_at)
            values (${own.tenant}, ${other.job}, 100, now())`,
  },
  {
    key: 'cash_entries_payment_in_tenant',
    write: (own, other) =>
      sql`insert into cash_entries (tenant_id, number, kind, "on", amount_cents, payment_id)
            values (${own.tenant}, 90, 'invoice', '2026-09-01', 100, ${other.payment})`,
  },
  {
    // What a supplier got out of the cash (#1324) names a payment of its own business.
    key: 'cash_entries_incoming_payment_in_tenant',
    write: (own, other) =>
      sql`insert into cash_entries (tenant_id, number, kind, "on", amount_cents, incoming_payment_id)
            values (${own.tenant}, 95, 'supplier', '2026-09-02', -100, ${other.incomingPayment})`,
  },
  {
    key: 'cash_entries_note_in_tenant',
    write: (own, other) =>
      sql`insert into cash_entries (tenant_id, number, kind, "on", amount_cents, payment_id, note_id)
            values (${own.tenant}, 91, 'handover', '2026-09-01', 100, ${own.payment}, ${other.cashNote})`,
  },
  {
    key: 'cash_entries_reverses_in_tenant',
    write: (own, other) =>
      sql`insert into cash_entries (tenant_id, number, kind, "on", amount_cents, reverses_id)
            values (${own.tenant}, 92, 'reversal', '2026-09-01', -100, ${other.cashEntry})`,
  },
  {
    key: 'cash_entries_booking_in_tenant',
    write: (own, other) =>
      sql`insert into cash_entries (tenant_id, number, kind, "on", amount_cents, journal_entry_id)
            values (${own.tenant}, 93, 'contribution', '2026-09-01', 100, ${other.journalEntry})`,
  },
  {
    // An e-invoice taken in names the file it came as (#337).
    key: 'received_invoices_file_in_tenant',
    write: (own, other) =>
      sql`insert into received_invoices (tenant_id, file_sha256, file_name, container, syntax, findings)
            values (${own.tenant}, ${other.fileHash}, 'Rechnung.xml', 'xml', 'ubl', '[]'::jsonb)`,
  },
  {
    // An incoming invoice and what hangs on it (#338): its supplier, the file
    // or the e-invoice it came as, its booking, its parts and payments.
    key: 'incoming_invoices_supplier_in_tenant',
    write: (own, other) =>
      sql`insert into incoming_invoices (tenant_id, supplier_id, number, number_key, credit_note, issued_on, received_on, discounts, particulars, net_cents, tax_cents, gross_cents)
            values (${own.tenant}, ${other.supplier}, 'F-1', 'F-1', false, '2026-09-01', '2026-09-01', '[]'::jsonb, '{}', 100, 0, 100)`,
  },
  {
    key: 'incoming_invoices_received_in_tenant',
    write: (own, other) =>
      sql`insert into incoming_invoices (tenant_id, supplier_id, number, number_key, credit_note, issued_on, received_on, discounts, particulars, net_cents, tax_cents, gross_cents, received_invoice_id)
            values (${own.tenant}, ${own.supplier}, 'F-2', 'F-2', false, '2026-09-01', '2026-09-01', '[]'::jsonb, '{}', 100, 0, 100, ${other.receivedInvoice})`,
  },
  {
    key: 'incoming_invoices_file_in_tenant',
    write: (own, other) =>
      sql`insert into incoming_invoices (tenant_id, supplier_id, number, number_key, credit_note, issued_on, received_on, discounts, particulars, net_cents, tax_cents, gross_cents, file_sha256, file_name)
            values (${own.tenant}, ${own.supplier}, 'F-3', 'F-3', false, '2026-09-01', '2026-09-01', '[]'::jsonb, '{}', 100, 0, 100, ${other.fileHash}, 'Scan.pdf')`,
  },
  {
    key: 'incoming_invoices_booking_in_tenant',
    write: (own, other) =>
      sql`insert into incoming_invoices (tenant_id, supplier_id, number, number_key, credit_note, issued_on, received_on, discounts, particulars, net_cents, tax_cents, gross_cents, state, journal_entry_id)
            values (${own.tenant}, ${own.supplier}, 'F-4', 'F-4', false, '2026-09-01', '2026-09-01', '[]'::jsonb, '{}', 100, 0, 100, 'approved', ${other.journalEntry})`,
  },
  {
    // The tax under section 13b with a booking of its own, beside one of the own business.
    key: 'incoming_invoices_own_tax_in_tenant',
    write: (own, other) =>
      sql`insert into incoming_invoices (tenant_id, supplier_id, number, number_key, credit_note, issued_on, received_on, discounts, particulars, net_cents, tax_cents, gross_cents, state, journal_entry_id, own_tax_entry_id)
            values (${own.tenant}, ${own.supplier}, 'F-5', 'F-5', false, '2026-09-01', '2026-09-01', '[]'::jsonb, '{}', 100, 0, 100, 'approved', ${own.freeEntry}, ${other.journalEntry})`,
  },
  {
    // And that of a service from the EU.
    key: 'incoming_invoices_service_tax_in_tenant',
    write: (own, other) =>
      sql`insert into incoming_invoices (tenant_id, supplier_id, number, number_key, credit_note, issued_on, received_on, discounts, particulars, net_cents, tax_cents, gross_cents, state, journal_entry_id, service_tax_entry_id)
            values (${own.tenant}, ${own.supplier}, 'F-6', 'F-6', false, '2026-09-01', '2026-09-01', '[]'::jsonb, '{}', 100, 0, 100, 'approved', ${own.freeEntry}, ${other.journalEntry})`,
  },
  {
    key: 'incoming_invoice_positions_invoice_in_tenant',
    write: (own, other) =>
      sql`insert into incoming_invoice_positions (tenant_id, invoice_id, position, account, tax, net_cents, tax_cents)
            values (${own.tenant}, ${other.incomingInvoice}, 9, '3400', 'none', 100, 0)`,
  },
  {
    key: 'incoming_invoice_positions_job_in_tenant',
    write: (own, other) =>
      sql`insert into incoming_invoice_positions (tenant_id, invoice_id, position, account, tax, net_cents, tax_cents, job_id)
            values (${own.tenant}, ${own.incomingInvoice}, 9, '3400', 'none', 100, 0, ${other.job})`,
  },
  {
    key: 'incoming_payments_invoice_in_tenant',
    write: (own, other) =>
      sql`insert into incoming_payments (tenant_id, invoice_id, paid_on, amount_cents, discount_cents, journal_entry_id)
            values (${own.tenant}, ${other.approvedInvoice}, '2026-09-02', 100, 0, ${own.freeEntry})`,
  },
  {
    key: 'incoming_payments_booking_in_tenant',
    write: (own, other) =>
      sql`insert into incoming_payments (tenant_id, invoice_id, paid_on, amount_cents, discount_cents, journal_entry_id)
            values (${own.tenant}, ${own.approvedInvoice}, '2026-09-02', 100, 0, ${other.journalEntry})`,
  },
  {
    // The customer a line without an invoice is about (#1291).
    key: 'cash_entries_customer_in_tenant',
    write: (own, other) =>
      sql`insert into cash_entries (tenant_id, number, kind, "on", amount_cents, customer_id)
            values (${own.tenant}, 94, 'contribution', '2026-09-01', 100, ${other.customer})`,
  },
  {
    // The Mahnwesen (#328): a customer's way of dunning, an invoice held back
    // and what a reminder asks for, each of its own business.
    key: 'customer_dunning_customer_in_tenant',
    write: (own, other) =>
      sql`insert into customer_dunning (tenant_id, customer_id, mode)
            values (${own.tenant}, ${other.customer}, 'none')`,
  },
  {
    key: 'dunning_holds_document_in_tenant',
    write: (own, other) =>
      sql`insert into dunning_holds (tenant_id, document_id, reason)
            values (${own.tenant}, ${other.document}, 'Reklamation')`,
  },
  {
    key: 'dunning_notices_document_in_tenant',
    write: (own, other) =>
      sql`insert into dunning_notices (tenant_id, document_id, level_position, level_name, pay_until)
            values (${own.tenant}, ${other.document}, 1, 'Zahlungserinnerung', '2026-10-16')`,
  },
  {
    key: 'dunning_notice_invoices_notice_in_tenant',
    write: (own, other) =>
      sql`insert into dunning_notice_invoices (tenant_id, document_id, invoice_id)
            values (${own.tenant}, ${other.document}, ${own.document})`,
  },
  {
    key: 'dunning_notice_invoices_invoice_in_tenant',
    write: (own, other) =>
      sql`insert into dunning_notice_invoices (tenant_id, document_id, invoice_id)
            values (${own.tenant}, ${own.document}, ${other.document})`,
  },
  {
    key: 'document_files_document_in_tenant',
    write: (own, other) =>
      sql`insert into document_files (tenant_id, document_id, purpose, file_id)
            values (${own.tenant}, ${other.document}, 'pdf', ${own.file})`,
  },
  {
    key: 'document_files_file_in_tenant',
    write: (own, other) =>
      sql`insert into document_files (tenant_id, document_id, purpose, file_id)
            values (${own.tenant}, ${own.document}, 'pdf', ${other.file})`,
  },
  {
    // The signature signs its document in a trigger after the insert. The key
    // is asked first, and it has to be: signed would be the document of the
    // other business.
    key: 'document_signatures_document_in_tenant',
    write: (own, other) =>
      sql`insert into document_signatures
            (tenant_id, document_id, signer_name, signed_at, path, content_fingerprint)
            values (${own.tenant}, ${other.document}, 'Max Weber', now(), 'M10,10L20,20', 'probe')`,
  },
  {
    // An insert although the choice may be changed: a document holds one, so
    // the document of the other business must not have one yet, or its unique
    // index answers before the key does.
    key: 'document_instruction_choices_document_in_tenant',
    write: (own, other) =>
      sql`insert into document_instruction_choices (tenant_id, document_id)
            values (${own.tenant}, ${other.document})`,
  },
  {
    key: 'attachments_customer_in_tenant',
    write: (own, other) => repoint('attachments', 'customer_id', own.attachment, other.customer),
  },
  {
    key: 'attachments_site_in_tenant',
    write: (own, other) => repoint('attachments', 'site_id', own.attachment, other.site),
  },
  {
    key: 'attachments_installation_in_tenant',
    write: (own, other) =>
      repoint('attachments', 'installation_id', own.attachment, other.installation),
  },
  {
    key: 'attachments_job_in_tenant',
    write: (own, other) => repoint('attachments', 'job_id', own.attachment, other.job),
  },
  {
    // A photo hung on an appliance of the other business (#817).
    key: 'attachments_appliance_in_tenant',
    write: (own, other) => repoint('attachments', 'appliance_id', own.attachment, other.appliance),
  },
  {
    // Inserts, since a version is written once: the attachment of the other
    // business, a file of the other business named by its hash, and the same
    // for the preview.
    key: 'attachment_versions_attachment_in_tenant',
    write: (own, other) =>
      sql`insert into attachment_versions
            (tenant_id, attachment_id, sha256, file_name, media_type, size_bytes)
            values (${own.tenant}, ${other.attachment}, ${own.fileHash}, 'Plan.png', 'image/png', 1)`,
  },
  {
    key: 'attachment_versions_file_in_tenant',
    write: (own, other) =>
      sql`insert into attachment_versions
            (tenant_id, attachment_id, sha256, file_name, media_type, size_bytes)
            values (${own.tenant}, ${own.attachment}, ${other.fileHash}, 'Plan.png', 'image/png', 1)`,
  },
  {
    key: 'attachment_versions_preview_in_tenant',
    write: (own, other) =>
      sql`insert into attachment_versions
            (tenant_id, attachment_id, sha256, file_name, media_type, size_bytes, preview_sha256)
            values (${own.tenant}, ${own.attachment}, ${own.fileHash}, 'Plan.png', 'image/png', 1,
                    ${other.fileHash})`,
  },
  {
    // Who stored a file, naming a file of the other business: an insert as
    // the person of the request, the way `fileRowFor` writes it, since the
    // policy of the table takes no other.
    key: 'file_uploads_file_in_tenant',
    write: (own, other) =>
      sql`insert into file_uploads (tenant_id, sha256, user_id)
            select ${own.tenant}, ${other.fileHash}, ${own.user}
              from (select set_config('app.user_id', ${own.user}, true)) as acting`,
  },
  {
    // Inserts, since an entry is written once; the person comes from the
    // request as it would for a device.
    key: 'time_entries_job_in_tenant',
    write: (own, other) =>
      sql`insert into time_entries (tenant_id, kind, job_id, started_at, ended_at)
            select ${own.tenant}, 'work', ${other.job}, now() - interval '1 hour', now()
              from (select set_config('app.user_id', ${own.user}, true)) as acting`,
  },
  {
    // Inserts, since a note is written once (#220); its author comes from the
    // request as it would for a device.
    key: 'job_notes_job_in_tenant',
    write: (own, other) =>
      sql`insert into job_notes (tenant_id, job_id, text, written_at)
            select ${own.tenant}, ${other.job}, 'Zähler getauscht.', now()
              from (select set_config('app.user_id', ${own.user}, true)) as acting`,
  },
  // A defect and its steps (#311), recorded on a device as inserts.
  {
    key: 'defects_job_in_tenant',
    write: (own, other) =>
      sql`insert into defects (tenant_id, job_id, description, reported_at)
            values (${own.tenant}, ${other.job}, 'Abdeckung verkratzt.', now())`,
  },
  {
    key: 'defects_installation_in_tenant',
    write: (own, other) =>
      sql`insert into defects (tenant_id, installation_id, description, reported_at)
            values (${own.tenant}, ${other.installation}, 'Abdeckung verkratzt.', now())`,
  },
  {
    key: 'defects_acceptance_in_tenant',
    write: (own, other) =>
      sql`insert into defects (tenant_id, job_id, description, reported_at, acceptance_record_id, acceptance_line)
            values (${own.tenant}, ${own.job}, 'Abdeckung verkratzt.', now(), ${other.acceptance}, 1)`,
  },
  {
    key: 'defect_steps_defect_in_tenant',
    write: (own, other) =>
      sql`insert into defect_steps (tenant_id, defect_id, step, taken_at)
            values (${own.tenant}, ${other.defect}, 'in_progress', now())`,
  },
  {
    key: 'time_entries_correction_in_tenant',
    write: (own, other) =>
      sql`insert into time_entries (tenant_id, kind, started_at, ended_at, corrects_entry_id, note)
            select ${own.tenant}, 'work', now() - interval '1 hour', now(), ${other.timeEntry}, 'falsch'
              from (select set_config('app.user_id', ${own.user}, true)) as acting`,
  },
  {
    // Inserts, which is how a protocol comes about (#79): at an installation
    // of the other business, and for a job of the other business.
    key: 'form_records_installation_in_tenant',
    write: (own, other) =>
      sql`insert into form_records (tenant_id, definition_key, definition_version, installation_id, performed_on)
            values (${own.tenant}, 'vde-0100-600', 1, ${other.installation}, current_date)`,
  },
  {
    // The test of an appliance of the other business (#303).
    key: 'form_records_appliance_in_tenant',
    write: (own, other) =>
      sql`insert into form_records (tenant_id, definition_key, definition_version, appliance_id, performed_on)
            values (${own.tenant}, 'dguv-v3', 1, ${other.appliance}, current_date)`,
  },
  {
    key: 'form_records_job_in_tenant',
    write: (own, other) =>
      sql`insert into form_records (tenant_id, definition_key, definition_version, installation_id, job_id, performed_on)
            values (${own.tenant}, 'vde-0100-600', 1, ${own.installation}, ${other.job}, current_date)`,
  },
  {
    // The chart of an own account is the one its own business chose, never
    // the other's: North keeps SKR03, South SKR04 (#320).
    key: 'own_accounts_in_chart_of_tenant',
    write: (own, other) =>
      sql`insert into own_accounts (tenant_id, chart, number, name)
            values (${own.tenant}, ${other.chart}, '4987', 'Werkzeug')`,
  },
  {
    // A booking is in the chart its own business chose (#321).
    key: 'journal_entries_in_chart_of_tenant',
    write: (own, other) =>
      sql`insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text)
            values (${own.tenant}, ${other.chart}, 'opening', '2026-01-02', '2026-01-02', 'Kasse')`,
  },
  {
    key: 'journal_entries_document_in_tenant',
    write: (own, other) =>
      sql`insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text, document_id)
            values (${own.tenant}, ${own.chart}, 'regular', '2026-01-02', '2026-01-02', 'Rechnung', ${other.document})`,
  },
  {
    // A booking of a payment books one of its own business (#327).
    key: 'journal_entries_payment_in_tenant',
    write: (own, other) =>
      sql`insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text, payment_id)
            values (${own.tenant}, ${own.chart}, 'regular', '2026-01-02', '2026-01-02', 'Zahlung', ${other.payment})`,
  },
  {
    key: 'journal_entries_allocation_in_tenant',
    write: (own, other) =>
      sql`insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text, payment_id, allocation_id)
            values (${own.tenant}, ${own.chart}, 'regular', '2026-01-02', '2026-01-02', 'Zahlung', ${own.payment}, ${other.allocation})`,
  },
  {
    // The customer an opening booking is about (#1291).
    key: 'journal_entries_customer_in_tenant',
    write: (own, other) =>
      sql`insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text, customer_id)
            values (${own.tenant}, ${own.chart}, 'opening', '2026-01-02', '2026-01-02', 'Saldovortrag', ${other.customer})`,
  },
  {
    key: 'letterheads_logo_in_tenant',
    write: (own, other) => repoint('letterheads', 'logo_file_id', own.letterhead, other.file),
  },
  {
    // The letter paper and its draft (#1411), each with the layout it needs.
    key: 'letterheads_paper_in_tenant',
    write: (own, other) =>
      sql`update letterheads
             set paper_file_id = ${other.file},
                 paper_layout = ${JSON.stringify(defaultLetterPaperLayout)}::jsonb
           where id = ${own.letterhead}`,
  },
  {
    key: 'letterheads_paper_draft_in_tenant',
    write: (own, other) =>
      sql`update letterheads
             set paper_draft_file_id = ${other.file},
                 paper_draft_layout = ${JSON.stringify(defaultLetterPaperLayout)}::jsonb
           where id = ${own.letterhead}`,
  },
  {
    key: 'mail_outbox_task_in_tenant',
    write: (own, other) => repoint('mail_outbox', 'task_id', own.mail, other.task),
  },
  {
    key: 'mail_outbox_document_in_tenant',
    write: (own, other) => repoint('mail_outbox', 'document_id', own.mail, other.document),
  },
  {
    key: 'mail_outbox_invitation_in_tenant',
    write: (own, other) => repoint('mail_outbox', 'invitation_id', own.mail, other.invitation),
  },
  {
    key: 'tasks_customer_in_tenant',
    write: (own, other) => repoint('tasks', 'customer_id', own.task, other.customer),
  },
  {
    key: 'tasks_site_in_tenant',
    write: (own, other) => repoint('tasks', 'site_id', own.task, other.site),
  },
  {
    key: 'tasks_job_in_tenant',
    write: (own, other) => repoint('tasks', 'job_id', own.task, other.job),
  },
  {
    // Not a record but a person: the owner of the other business, who has no
    // membership in this one.
    key: 'tasks_assignee_works_here',
    write: (own, other) => repoint('tasks', 'assignee_user_id', own.task, other.user),
  },
  {
    key: 'deadlines_document_in_tenant',
    write: (own, other) => repoint('deadlines', 'document_id', own.deadline, other.document),
  },
  {
    key: 'deadlines_installation_in_tenant',
    write: (own, other) =>
      repoint('deadlines', 'installation_id', own.deadline, other.installation),
  },
  {
    key: 'deadlines_customer_in_tenant',
    write: (own, other) => repoint('deadlines', 'customer_id', own.deadline, other.customer),
  },
  {
    key: 'deadlines_site_in_tenant',
    write: (own, other) => repoint('deadlines', 'site_id', own.deadline, other.site),
  },
  {
    key: 'deadlines_job_in_tenant',
    write: (own, other) => repoint('deadlines', 'job_id', own.deadline, other.job),
  },
  {
    key: 'deadlines_task_in_tenant',
    write: (own, other) => repoint('deadlines', 'task_id', own.deadline, other.task),
  },
  {
    key: 'deadlines_responsible_works_here',
    write: (own, other) => repoint('deadlines', 'responsible_user_id', own.deadline, other.user),
  },
  {
    key: 'deadline_settings_responsible_works_here',
    write: (own, other) =>
      repoint('deadline_settings', 'responsible_user_id', own.deadlineSetting, other.user),
  },
  {
    key: 'mail_outbox_deadline_in_tenant',
    write: (own, other) => repoint('mail_outbox', 'deadline_id', own.mail, other.deadline),
  },
  // The instructions of a service call by mail, and the request for an early
  // start signed at the door that comes along (#292).
  {
    key: 'mail_outbox_job_in_tenant',
    write: (own, other) => repoint('mail_outbox', 'job_id', own.mail, other.serviceCall),
  },
  {
    key: 'mail_outbox_early_start_request_in_tenant',
    write: (own, other) =>
      repoint('mail_outbox', 'early_start_request_id', own.mail, other.earlyStart),
  },
  // A confirmation of an appointment, with its calendar file (#315).
  {
    key: 'mail_outbox_appointment_in_tenant',
    write: (own, other) => repoint('mail_outbox', 'appointment_id', own.mail, other.appointment),
  },
  // Whose a mail to a customer is (opengewerk#896).
  {
    key: 'mail_outbox_customer_in_tenant',
    write: (own, other) => repoint('mail_outbox', 'customer_id', own.mail, other.customer),
  },
  // A time of the on-call plan, made at the route as an insert (#293).
  {
    key: 'on_call_shifts_person_works_here',
    write: (own, other) =>
      sql`insert into on_call_shifts (tenant_id, user_id, starts_at, ends_at)
            values (${own.tenant}, ${other.user}, now(), now() + interval '1 day')`,
  },
  // A request for an early start, signed on a device and inserted (#292).
  {
    key: 'early_start_requests_job_in_tenant',
    write: (own, other) =>
      sql`insert into early_start_requests (tenant_id, job_id, signer_name, signed_at, path, content_fingerprint)
            values (${own.tenant}, ${other.serviceCall}, 'Klaus Lehmann', now(), 'M10,10L20,20', 'fnv1a32:00000000:0')`,
  },
  {
    key: 'push_subscriptions_person_works_here',
    write: (own, other) => repoint('push_subscriptions', 'user_id', own.pushDevice, other.user),
  },
  {
    // An insert, because a choice is made and taken back and never moved: the
    // application may insert and delete a row here, not change one (#284).
    key: 'push_opt_outs_person_works_here',
    write: (own, other) =>
      sql`insert into push_opt_outs (tenant_id, user_id, occasion)
            values (${own.tenant}, ${other.user}, 'deadline_due')`,
  },
  {
    // An insert as well: a passkey is recorded in a business and marked when
    // it goes, but its person never changes (#167).
    key: 'member_passkeys_person_works_here',
    write: (own, other) =>
      sql`insert into member_passkeys (tenant_id, user_id, passkey_id, name)
            values (${own.tenant}, ${other.user}, 'passkey-elsewhere', 'Telefon')`,
  },
  {
    // An insert too: a correction is written once and names the person it
    // was made for, who works in the business that made it.
    key: 'account_corrections_person_works_here',
    write: (own, other) =>
      sql`insert into account_corrections (tenant_id, user_id, name_before, name_after)
            values (${own.tenant}, ${other.user}, 'Alt', 'Neu')`,
  },
  {
    // An insert as well: a reset is written once, for somebody who works in
    // the business that learns of it (opengewerk-haustechnik#360).
    key: 'password_resets_person_works_here',
    write: (own, other) =>
      sql`insert into password_resets (tenant_id, user_id) values (${own.tenant}, ${other.user})`,
  },
  {
    // The same for a change of the second factor (N6 of the security audit).
    key: 'second_factor_changes_person_works_here',
    write: (own, other) =>
      sql`insert into second_factor_changes (tenant_id, user_id) values (${own.tenant}, ${other.user})`,
  },
  {
    key: 'push_outbox_subscription_in_tenant',
    write: (own, other) =>
      repoint('push_outbox', 'subscription_id', own.pushMessage, other.pushDevice),
  },
  {
    // A label names the installation it opens (#308): never one of another
    // business, whatever code it carries.
    key: 'installation_labels_installation_in_tenant',
    write: (own, other) =>
      sql`insert into installation_labels (tenant_id, installation_id, code)
            values (${own.tenant}, ${other.installation}, '7K2M9QX4TBA3HW8P')`,
  },
  {
    // A handover of the papers of a PV system (#305), only ever added.
    key: 'pv_handovers_installation_in_tenant',
    write: (own, other) =>
      sql`insert into pv_handovers (tenant_id, installation_id, handed_over_on, content)
            values (${own.tenant}, ${other.installation}, '2026-11-02', '{}')`,
  },
  {
    // An installation names the grid operator it is reported to (#306), never one of another business.
    key: 'installations_grid_operator_in_tenant',
    write: (own, other) =>
      repoint('installations', 'grid_operator_id', own.installation, other.gridOperator),
  },
  {
    // The people of a supplier (#296), like those of a customer.
    key: 'contacts_supplier_in_tenant',
    write: (own, other) => repoint('contacts', 'supplier_id', own.supplierContact, other.supplier),
  },
  {
    // A price, a supplier's number and a purchase price hang on an article
    // or a supplier of the same business (#296). Inserted, since a price is
    // never changed and the application may not move one.
    key: 'article_prices_article_in_tenant',
    write: (own, other) =>
      sql`insert into article_prices (tenant_id, article_id, valid_from, unit_price_cents)
            values (${own.tenant}, ${other.article}, '2026-03-01', 92)`,
  },
  {
    key: 'supplier_articles_article_in_tenant',
    write: (own, other) =>
      sql`insert into supplier_articles (tenant_id, article_id, supplier_id)
            values (${own.tenant}, ${other.article}, ${own.supplier})`,
  },
  {
    key: 'supplier_articles_supplier_in_tenant',
    write: (own, other) =>
      sql`insert into supplier_articles (tenant_id, article_id, supplier_id)
            values (${own.tenant}, ${own.article}, ${other.supplier})`,
  },
  {
    // A markup is the office's alone (#463), on a supplier and an article of
    // its own business.
    key: 'supplier_markups_supplier_in_tenant',
    write: (own, other) =>
      sql`insert into supplier_markups (tenant_id, supplier_id, basis_points)
            values (${own.tenant}, ${other.supplier}, 2500)`,
  },
  {
    key: 'article_markups_article_in_tenant',
    write: (own, other) =>
      sql`insert into article_markups (tenant_id, article_id, fixed)
            values (${own.tenant}, ${other.article}, true)`,
  },
  {
    key: 'article_price_origins_price_in_tenant',
    write: (own, other) =>
      sql`insert into article_price_origins (tenant_id, article_price_id, purchase_cents, basis_points)
            values (${own.tenant}, ${other.articlePrice}, 54, 2500)`,
  },
  {
    key: 'selling_price_runs_supplier_in_tenant',
    write: (own, other) =>
      sql`insert into selling_price_runs (tenant_id, supplier_id, from_day, requested_by)
            values (${own.tenant}, ${other.supplier}, '2026-10-30', 'test')`,
  },
  {
    // The metal of an article and a supplier's metal prices (#462), like a
    // purchase price.
    key: 'supplier_article_metals_link_in_tenant',
    write: (own, other) =>
      sql`insert into supplier_article_metals (tenant_id, supplier_article_id, metal, base_euros, grams_per_thousand)
            values (${own.tenant}, ${other.supplierArticle}, 'copper', 150, 43200)`,
  },
  {
    // A line of a supplier's surcharge table (#798), like the metal beside it.
    key: 'supplier_article_metal_scales_link_in_tenant',
    write: (own, other) =>
      sql`insert into supplier_article_metal_scales (tenant_id, supplier_article_id, metal, kilograms, per, from_euros, to_euros, cents)
            values (${own.tenant}, ${other.supplierArticle}, 'silver', 1, 1, 1500, 1550, 1327)`,
  },
  // A report names the store its material comes from (#298). A new one, since
  // only a report may name a store and the document planted here is none.
  {
    key: 'documents_store_in_tenant',
    write: (own, other) =>
      sql`insert into documents (tenant_id, customer_id, kind, document_date, store_id)
            values (${own.tenant}, ${own.customer}, 'time_and_material_report', '2026-10-01', ${other.store})`,
  },
  // The stock (#298): what a store keeps, and a booking with everything it
  // may name. Each written fresh, with one reference into the other business.
  {
    key: 'store_articles_in_a_store_here',
    write: (own, other) =>
      sql`insert into store_articles (tenant_id, store_id, article_id) values (${own.tenant}, ${other.store}, ${own.article})`,
  },
  {
    key: 'store_articles_of_an_article_here',
    write: (own, other) =>
      sql`insert into store_articles (tenant_id, store_id, article_id) values (${own.tenant}, ${own.store}, ${other.article})`,
  },
  {
    key: 'stock_movements_in_a_store_here',
    write: (own, other) =>
      sql`insert into stock_movements (tenant_id, store_id, article_id, kind, quantity_milli)
            values (${own.tenant}, ${other.store}, ${own.article}, 'receipt', 1000)`,
  },
  {
    key: 'stock_movements_of_an_article_here',
    write: (own, other) =>
      sql`insert into stock_movements (tenant_id, store_id, article_id, kind, quantity_milli)
            values (${own.tenant}, ${own.store}, ${other.article}, 'receipt', 1000)`,
  },
  {
    key: 'stock_movements_from_a_supplier_here',
    write: (own, other) =>
      sql`insert into stock_movements (tenant_id, store_id, article_id, kind, quantity_milli, supplier_id)
            values (${own.tenant}, ${own.store}, ${own.article}, 'receipt', 1000, ${other.supplier})`,
  },
  {
    key: 'stock_movements_transfer_with_a_store_here',
    write: (own, other) =>
      sql`insert into stock_movements (tenant_id, store_id, article_id, kind, quantity_milli, counterpart_store_id)
            values (${own.tenant}, ${own.store}, ${own.article}, 'transfer_out', 1000, ${other.store})`,
  },
  // The files of the people (#287): a person with an account here, a working
  // time and a qualification of a person here, of an own kind and with a
  // certificate of this business.
  {
    key: 'people_account_here',
    write: (own, other) =>
      sql`insert into people (tenant_id, name, user_id) values (${own.tenant}, 'Fremd', ${other.user})`,
  },
  {
    key: 'working_times_of_a_person_here',
    write: (own, other) =>
      sql`insert into working_times (tenant_id, person_id, valid_from) values (${own.tenant}, ${other.person}, '2026-11-01')`,
  },
  {
    key: 'qualifications_of_somebody_here',
    write: (own, other) =>
      sql`insert into qualifications (tenant_id, person_id, kind_key) values (${own.tenant}, ${other.person}, 'core.driving_licence')`,
  },
  {
    key: 'qualifications_of_an_own_kind',
    write: (own, other) =>
      sql`insert into qualifications (tenant_id, person_id, own_kind_id) values (${own.tenant}, ${own.person}, ${other.qualificationKind})`,
  },
  {
    key: 'qualifications_certificate_stored',
    write: (own, other) =>
      sql`insert into qualifications (tenant_id, person_id, kind_key, certificate_sha256, certificate_name)
            values (${own.tenant}, ${own.person}, 'core.driving_licence', ${other.fileHash}, 'fuehrerschein.pdf')`,
  },
  // A certificate a qualification named before (opengewerk#802): of a person,
  // a qualification and a file of this business.
  {
    key: 'replaced_certificates_of_somebody_here',
    write: (own, other) =>
      sql`insert into replaced_certificates (tenant_id, person_id, qualification_id, sha256, name)
            values (${own.tenant}, ${other.person}, ${own.qualification}, ${own.fileHash}, 'vorher.pdf')`,
  },
  {
    key: 'replaced_certificates_of_a_qualification_here',
    write: (own, other) =>
      sql`insert into replaced_certificates (tenant_id, person_id, qualification_id, sha256, name)
            values (${own.tenant}, ${own.person}, ${other.qualification}, ${own.fileHash}, 'vorher.pdf')`,
  },
  {
    key: 'replaced_certificates_stored',
    write: (own, other) =>
      sql`insert into replaced_certificates (tenant_id, person_id, qualification_id, sha256, name)
            values (${own.tenant}, ${own.person}, ${own.qualification}, ${other.fileHash}, 'vorher.pdf')`,
  },
  // An appointment at a job here, and who goes to it (#290): somebody who works
  // here, at an appointment here. Inserts, because the application may only
  // mark who goes deleted and never move them.
  {
    key: 'appointments_job_in_tenant',
    write: (own, other) => repoint('appointments', 'job_id', own.appointment, other.job),
  },
  {
    key: 'appointment_people_of_an_appointment',
    write: (own, other) =>
      sql`insert into appointment_people (tenant_id, appointment_id, user_id)
            values (${own.tenant}, ${other.appointment}, ${own.user})`,
  },
  {
    key: 'appointment_people_work_here',
    write: (own, other) =>
      sql`insert into appointment_people (tenant_id, appointment_id, user_id)
            values (${own.tenant}, ${own.appointment}, ${other.user})`,
  },
  // The calendar of a person (#291) is only for somebody who works here.
  {
    key: 'calendar_feeds_work_here',
    write: (own, other) =>
      sql`insert into calendar_feeds (tenant_id, user_id, token_hash)
            values (${own.tenant}, ${other.user}, repeat('a', 64))`,
  },
  // That an owner was told of a refused file by push today (#1299).
  {
    key: 'infected_file_marks_of_somebody_who_works_here',
    write: (own, other) =>
      sql`insert into infected_file_marks (tenant_id, user_id, day)
            values (${own.tenant}, ${other.user}, '2026-12-15')`,
  },
  // Leave and sickness (#288): an absence and the days of a year of a person here.
  {
    key: 'absences_of_somebody_here',
    write: (own, other) =>
      sql`insert into absences (tenant_id, person_id, kind, state, first_day, last_day)
            values (${own.tenant}, ${other.person}, 'vacation', 'approved', '2026-11-02', '2026-11-02')`,
  },
  {
    key: 'leave_entitlements_of_somebody_here',
    write: (own, other) =>
      sql`insert into leave_entitlements (tenant_id, person_id, year) values (${own.tenant}, ${other.person}, 2026)`,
  },
  {
    key: 'nights_away_of_somebody_here',
    write: (own, other) =>
      sql`insert into nights_away (tenant_id, person_id, night_of) values (${own.tenant}, ${other.person}, '2026-09-01')`,
  },
  {
    key: 'tax_firm_tokens_firm_in_tenant',
    write: (own, other) =>
      sql`insert into tax_firm_tokens (tenant_id, tax_firm_id, generation, access_hash, refresh_hash, access_until) values (${own.tenant}, ${other.taxFirm}, 1, 'a', 'b', now())`,
  },
  {
    key: 'access_log_firm_in_tenant',
    write: (own, other) =>
      sql`insert into access_log (tenant_id, tax_firm_id, method, path, status_code, resource_type) values (${own.tenant}, ${other.taxFirm}, 'GET', '/', 200, 'journal')`,
  },
  {
    key: 'mailbox_files_file_in_tenant',
    write: (own, other) =>
      sql`insert into mailbox_files (tenant_id, file_sha256, file_name, received_on) values (${own.tenant}, ${other.fileHash}, 'rechnung.pdf', '2026-12-20')`,
  },
  {
    key: 'mailbox_files_invoice_in_tenant',
    write: (own, other) =>
      sql`insert into mailbox_files (tenant_id, file_name, problem, received_on, received_invoice_id) values (${own.tenant}, 'rechnung.pdf', 'zu groß', '2026-12-20', ${other.receivedInvoice})`,
  },
  {
    key: 'bank_statements_file_in_tenant',
    write: (own, other) =>
      sql`insert into bank_statements (tenant_id, file_sha256, file_name, made_on) values (${own.tenant}, ${other.fileHash}, 'auszug.xml', current_date)`,
  },
  {
    key: 'bank_transactions_on_an_account_here',
    write: (own, other) =>
      sql`insert into bank_transactions (tenant_id, account_id, statement_id, key, booked_on, amount_cents, purpose)
            values (${own.tenant}, ${other.bankAccount}, ${own.bankStatement}, 'k-2', '2026-09-01', 100, '')`,
  },
  {
    key: 'bank_transactions_of_a_statement_here',
    write: (own, other) =>
      sql`insert into bank_transactions (tenant_id, account_id, statement_id, key, booked_on, amount_cents, purpose)
            values (${own.tenant}, ${own.bankAccount}, ${other.bankStatement}, 'k-2', '2026-09-01', 100, '')`,
  },
  {
    key: 'bank_links_of_a_transaction_here',
    write: (own, other) =>
      sql`insert into bank_links (tenant_id, transaction_id, amount_cents, payment_id, made)
            values (${own.tenant}, ${other.bankTransaction}, 100, ${own.payment}, true)`,
  },
  {
    key: 'bank_links_to_a_payment_here',
    write: (own, other) =>
      sql`insert into bank_links (tenant_id, transaction_id, amount_cents, payment_id, made)
            values (${own.tenant}, ${own.bankTransaction}, 100, ${other.payment}, true)`,
  },
  {
    key: 'bank_links_to_a_refund_here',
    write: (own, other) =>
      sql`insert into bank_links (tenant_id, transaction_id, amount_cents, allocation_id, made)
            values (${own.tenant}, ${own.bankTransaction}, 100, ${other.allocation}, true)`,
  },
  {
    key: 'bank_links_to_an_incoming_payment_here',
    write: (own, other) =>
      sql`insert into bank_links (tenant_id, transaction_id, amount_cents, incoming_payment_id, made)
            values (${own.tenant}, ${own.bankTransaction}, 100, ${other.incomingPayment}, true)`,
  },
  {
    key: 'bank_links_to_a_booking_here',
    write: (own, other) =>
      sql`insert into bank_links (tenant_id, transaction_id, amount_cents, journal_entry_id, made)
            values (${own.tenant}, ${own.bankTransaction}, 100, ${other.journalEntry}, true)`,
  },
  {
    key: 'bank_links_to_a_cash_entry_here',
    write: (own, other) =>
      sql`insert into bank_links (tenant_id, transaction_id, amount_cents, journal_entry_id, cash_entry_id, made)
            values (${own.tenant}, ${own.bankTransaction}, 100, ${own.journalEntry}, ${other.cashEntry}, true)`,
  },
  {
    key: 'payroll_people_is_somebody_here',
    write: (own, other) =>
      sql`insert into payroll_people (tenant_id, person_id) values (${own.tenant}, ${other.person})`,
  },
  {
    key: 'overtime_payouts_to_somebody_here',
    write: (own, other) =>
      sql`insert into overtime_payouts (tenant_id, person_id, month, minutes) values (${own.tenant}, ${other.person}, '2026-09-01', 60)`,
  },
  {
    key: 'inquiries_about_a_document_here',
    write: (own, other) =>
      sql`insert into inquiries (tenant_id, document_id, body)
            select ${own.tenant}, ${other.document}, 'Wofür?' from (select set_config('app.user_id', ${own.user}, true)) as acting`,
  },
  {
    key: 'inquiries_about_an_invoice_here',
    write: (own, other) =>
      sql`insert into inquiries (tenant_id, incoming_invoice_id, body)
            select ${own.tenant}, ${other.incomingInvoice}, 'Wofür?' from (select set_config('app.user_id', ${own.user}, true)) as acting`,
  },
  {
    key: 'inquiry_answers_to_one_here',
    write: (own, other) =>
      sql`insert into inquiry_answers (tenant_id, inquiry_id, body)
            select ${own.tenant}, ${other.inquiry}, 'Dafür.' from (select set_config('app.user_id', ${own.user}, true)) as acting`,
  },
  {
    key: 'time_account_carries_of_somebody_here',
    write: (own, other) =>
      sql`insert into time_account_carries (tenant_id, person_id, through_day, balance_minutes) values (${own.tenant}, ${other.person}, '2025-11-30', 60)`,
  },
  {
    key: 'payroll_lines_of_an_export_here',
    write: (own, other) =>
      sql`insert into payroll_lines (tenant_id, export_id, person_id, for_month, kind, count, salaried) values (${own.tenant}, ${other.payrollExport}, ${own.person}, '2026-09-01', 'work', 1, false)`,
  },
  {
    key: 'payroll_lines_of_somebody_here',
    write: (own, other) =>
      sql`insert into payroll_lines (tenant_id, export_id, person_id, for_month, kind, count, salaried) values (${own.tenant}, ${own.payrollExport}, ${other.person}, '2026-09-01', 'work', 1, false)`,
  },
  {
    key: 'person_work_states_of_somebody_here',
    write: (own, other) =>
      sql`insert into person_work_states (tenant_id, person_id, state) values (${own.tenant}, ${other.person}, 'DE-NW')`,
  },
  {
    key: 'stock_movements_by_somebody_here',
    write: (own, other) =>
      sql`insert into stock_movements (tenant_id, store_id, article_id, kind, quantity_milli, booked_by)
            values (${own.tenant}, ${own.store}, ${own.article}, 'receipt', 1000, ${other.user})`,
  },
  {
    key: 'stock_movements_at_a_job_here',
    write: (own, other) =>
      sql`insert into stock_movements (tenant_id, store_id, article_id, kind, quantity_milli, job_id)
            values (${own.tenant}, ${own.store}, ${own.article}, 'withdrawal', 1000, ${other.job})`,
  },
  {
    key: 'stock_movements_of_a_line_here',
    write: (own, other) =>
      sql`insert into stock_movements (tenant_id, store_id, article_id, kind, quantity_milli, job_id, document_line_id)
            values (${own.tenant}, ${own.store}, ${own.article}, 'withdrawal', 1000, ${own.job}, ${other.line})`,
  },
  {
    key: 'supplier_metal_prices_supplier_in_tenant',
    write: (own, other) =>
      sql`insert into supplier_metal_prices (tenant_id, supplier_id, metal, valid_from, price_cents)
            values (${own.tenant}, ${other.supplier}, 'copper', '2026-10-30', 138940)`,
  },
  {
    key: 'purchase_prices_supplier_article_in_tenant',
    write: (own, other) =>
      sql`insert into purchase_prices (tenant_id, supplier_article_id, valid_from, unit_price_cents)
            values (${own.tenant}, ${other.supplierArticle}, '2026-03-01', 54)`,
  },
  {
    // An import reads the files of a supplier of its own business (#297), and
    // the rows it writes name an import of the same business. Inserted where
    // the application may only add a row, moved where it may change the column.
    key: 'article_imports_supplier_in_tenant',
    write: (own, other) =>
      sql`insert into article_imports (tenant_id, supplier_id, status, files, valid_from)
            values (${own.tenant}, ${other.supplier}, 'ready', '[]', '2026-10-01')`,
  },
  {
    key: 'articles_import_in_tenant',
    write: (own, other) => repoint('articles', 'import_id', own.article, other.articleImport),
  },
  {
    key: 'article_prices_import_in_tenant',
    write: (own, other) =>
      sql`insert into article_prices (tenant_id, article_id, valid_from, unit_price_cents, import_id)
            values (${own.tenant}, ${own.article}, '2026-03-02', 92, ${other.articleImport})`,
  },
  {
    key: 'supplier_articles_import_in_tenant',
    write: (own, other) =>
      repoint('supplier_articles', 'import_id', own.supplierArticle, other.articleImport),
  },
  {
    key: 'purchase_prices_import_in_tenant',
    write: (own, other) =>
      sql`insert into purchase_prices (tenant_id, supplier_article_id, valid_from, unit_price_cents, import_id)
            values (${own.tenant}, ${own.supplierArticle}, '2026-03-02', 54, ${other.articleImport})`,
  },
  {
    key: 'list_prices_supplier_article_in_tenant',
    write: (own, other) =>
      sql`insert into list_prices (tenant_id, supplier_article_id, valid_from, unit_price_cents)
            values (${own.tenant}, ${other.supplierArticle}, '2026-03-01', 120)`,
  },
  {
    key: 'list_prices_import_in_tenant',
    write: (own, other) =>
      sql`insert into list_prices (tenant_id, supplier_article_id, valid_from, unit_price_cents, import_id)
            values (${own.tenant}, ${own.supplierArticle}, '2026-03-01', 120, ${other.articleImport})`,
  },
  {
    // The article a line was taken from (#296); the line's document is a
    // draft, so the trigger of the lines lets the change through to the key.
    key: 'document_lines_article_in_tenant',
    write: (own, other) => repoint('document_lines', 'article_id', own.line, other.article),
  },
  {
    key: 'inverters_installation_in_tenant',
    write: (own, other) =>
      repoint('inverters', 'installation_id', own.inverter, other.installation),
  },
  {
    key: 'pv_strings_inverter_in_tenant',
    write: (own, other) => repoint('pv_strings', 'inverter_id', own.pvString, other.inverter),
  },
  {
    key: 'pv_modules_string_in_tenant',
    write: (own, other) => repoint('pv_modules', 'pv_string_id', own.pvModule, other.pvString),
  },
  {
    key: 'distribution_boards_installation_in_tenant',
    write: (own, other) =>
      repoint('distribution_boards', 'installation_id', own.board, other.installation),
  },
  {
    key: 'board_sections_board_in_tenant',
    write: (own, other) =>
      repoint('board_sections', 'distribution_board_id', own.section, other.board),
  },
  {
    key: 'circuits_board_in_tenant',
    write: (own, other) => repoint('circuits', 'distribution_board_id', own.circuit, other.board),
  },
  {
    // The exception from the catalogue, tried as well. Its own board stays,
    // the section is one of the other business, and no section of that board
    // has this id.
    key: 'circuits_section_belongs_to_board',
    write: (own, other) => repoint('circuits', 'board_section_id', own.circuit, other.section),
  },
  {
    key: 'equipment_circuit_in_tenant',
    write: (own, other) => repoint('equipment', 'circuit_id', own.equipment, other.circuit),
  },
]

/**
 * A foreign key is checked past row level security. The database looks the
 * parent up as the owner of its table, so a key on the id alone finds the
 * record of any business, and a record of this one could be hung on a customer
 * of the next. Since 0030 and 0031 every reference between two records of a
 * business runs over the tenant as well, and these are the tests that hold it:
 * one record of each kind, pointed at a record of the other business through
 * the role the application uses, and refused by the name of its key.
 *
 * The name matters as much as the refusal. A write refused for any other
 * reason, a check or a trigger in front of the key, would say nothing about
 * the key, and the one case where that is so has a test of its own below.
 */
describe('a reference to a record of another business', () => {
  let own: Planted
  let other: Planted

  beforeAll(async () => {
    own = await plant(north.id, 'nord')
    other = await plant(south.id, 'sued')
  })

  it('is refused by every key between two records of a business', async () => {
    // The catalogue asked rather than the list below: a key added by a later
    // migration that forgets the tenant is exactly the key nobody writes a
    // test for. Between two tables of a business the tenant comes first on
    // both sides, which is how 0030 and 0031 build every one of them.
    const rows = await keysBetweenTenantTables(admin)

    // A floor, so that a query which finds nothing cannot pass as "no key
    // without the tenant". 35 is the count after 0031.
    expect(rows.length).toBeGreaterThanOrEqual(35)

    // The one exception, and why it holds anyway: the key from a circuit to
    // its section pairs the section with the board, and the board's own key
    // runs over the tenant. The section belongs to that board, the board to
    // the business of the circuit, so the section does as well.
    expect(withoutTheTenant(rows).map((row) => row.key)).toEqual([
      'circuits_section_belongs_to_board',
    ])

    // And every one of them has its case below, so that none is only claimed.
    const tested = new Set([
      ...crossings.map((crossing) => crossing.key),
      lineKey,
      defectPhotoKey,
      journalOwnAccountKey,
      journalReversalKey,
      journalLineEntryKey,
      ...pvLinks.map((link) => link.key),
      ...searchKeys.map((search) => search.key),
    ])
    expect(rows.map((row) => row.key).filter((key) => !tested.has(key))).toEqual([])
  })

  it.each(crossings)('is refused by $key', async ({ key, write }) => {
    const refused = await refusedBy(
      database.forTenant({ tenantId: north.id }, (tx) => tx.execute(write(own, other))),
    )

    expect(refused).toEqual({ code: foreignKeyViolation, constraint: key })
  })

  it('is refused for a line before the key is even asked, and by the key behind that', async () => {
    // Through the application the line never gets as far as its key. The
    // trigger that keeps the lines of an issued document asks for the status
    // of the document first, cannot see one of another business, and refuses
    // as it would for a fixed one. That is a refusal, and the right one, but
    // it is not the key.
    const throughTheApplication = await refusedBy(
      database.forTenant({ tenantId: north.id }, (tx) =>
        tx.execute(repoint('document_lines', 'document_id', own.line, other.document)),
      ),
    )
    expect(throughTheApplication.code).toBe('OG001')

    // The superuser sees every row, so the trigger finds a draft and lets the
    // line through. What is left is the key, and it holds.
    const pastEveryPolicy = await refusedBy(
      admin.query('update document_lines set document_id = $1 where id = $2', [
        other.document,
        own.line,
      ]),
    )
    expect(pastEveryPolicy).toEqual({ code: foreignKeyViolation, constraint: lineKey })
  })

  it('is refused for the photo of a defect before the key is asked, and by the key behind that', async () => {
    // Through the application the trigger that keeps the photo of a defect
    // among the files of its job or installation finds no defect of another
    // business and refuses first (#311).
    const throughTheApplication = await refusedBy(
      database.forTenant({ tenantId: north.id }, (tx) =>
        tx.execute(repoint('attachments', 'defect_id', own.attachment, other.defect)),
      ),
    )
    expect(throughTheApplication.code).toBe('OG011')

    // Past the trigger, switched off for this one statement and nothing else,
    // what is left is the key, and it holds.
    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query('alter table attachments disable trigger attachments_defect_at_its_place')
      const pastTheTrigger = await refusedBy(
        client.query('update attachments set defect_id = $1 where id = $2', [
          other.defect,
          own.attachment,
        ]),
      )
      expect(pastTheTrigger).toEqual({ code: foreignKeyViolation, constraint: defectPhotoKey })
    } finally {
      await client.query('rollback')
      client.release()
    }
  })

  it('takes no line into a booking of another business, by the trigger first and the key behind it', async () => {
    // Through the application the trigger does not see the booking of the
    // other business and refuses the line as one that does not come with its
    // booking (#321).
    const line = sql`insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
          values (${own.tenant}, ${other.journalEntry}, 9, '1000', 'debit', 100)`
    const throughTheApplication = await refusedBy(
      database.forTenant({ tenantId: north.id }, (tx) => tx.execute(line)),
    )
    expect(throughTheApplication.code).toBe('OG017')

    // Past the trigger, switched off for this one transaction, the key holds.
    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query('alter table journal_lines disable trigger journal_lines_as_entered')
      const pastTheTrigger = await refusedBy(
        client.query(
          `insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
             values ($1, $2, 9, '1000', 'debit', 100)`,
          [own.tenant, other.journalEntry],
        ),
      )
      expect(pastTheTrigger).toEqual({ code: foreignKeyViolation, constraint: journalLineEntryKey })
    } finally {
      await rollBackAndRelease(client)
    }
  })

  it('refuses the reversal of a booking of another business before the key, and by the key behind that', async () => {
    // Through the application the trigger finds no booking of the other
    // business to reverse and refuses first (#321).
    const reversal = sql`insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text, reverses_id)
          values (${own.tenant}, ${own.chart}, 'reversal', '2026-01-02', '2026-01-02', 'Storno', ${other.journalEntry})`
    const throughTheApplication = await refusedBy(
      database.forTenant({ tenantId: north.id }, (tx) => tx.execute(reversal)),
    )
    expect(throughTheApplication.code).toBe('OG017')

    // Past the trigger, switched off for this one transaction, the key holds.
    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query('alter table journal_entries disable trigger journal_entries_as_entered')
      const pastTheTrigger = await refusedBy(
        client.query(
          `insert into journal_entries (tenant_id, chart, year, number, kind, booked_on, document_date, text, reverses_id)
             values ($1, $2, 2026, 99, 'reversal', '2026-01-02', '2026-01-02', 'Storno', $3)`,
          [own.tenant, own.chart, other.journalEntry],
        ),
      )
      expect(pastTheTrigger).toEqual({ code: foreignKeyViolation, constraint: journalReversalKey })
    } finally {
      await rollBackAndRelease(client)
    }
  })

  it('takes the own account of a line from its own business, and refuses one of another by the key behind that', async () => {
    // Through the application the trigger sets the own account from the chart
    // of the booking, whatever the insert says: a line on 4986 holds North's
    // own account, though it names South's (#321).
    const held = await database
      .forTenant({ tenantId: north.id }, async (tx) => {
        const entry = await tx.execute<{ id: string }>(
          sql`insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text)
                values (${own.tenant}, ${own.chart}, 'regular', '2026-01-05', '2026-01-05', 'Arbeitskleidung')
                returning id`,
        )
        const id = entry.rows[0]?.id
        const line = await tx.execute<{ own_account_id: string | null }>(
          sql`insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents, own_account_id)
                values (${own.tenant}, ${id}, 1, '4986', 'debit', 100, ${other.ownAccount})
                returning own_account_id`,
        )

        // Taken back: nothing of it stays.
        throw Object.assign(new Error('rolled back'), { held: line.rows[0]?.own_account_id })
      })
      .catch((error: unknown) => (error as { held?: string | null }).held)

    expect(held).toBe(own.ownAccount)

    // Past the trigger, switched off for this one transaction, the key holds.
    const client = await admin.connect()

    try {
      await client.query('begin')
      await client.query('alter table journal_lines disable trigger journal_lines_as_entered')
      const { rows } = await client.query<{ id: string }>(
        `insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text)
           values ($1, $2, 'regular', '2026-01-05', '2026-01-05', 'Arbeitskleidung') returning id`,
        [own.tenant, own.chart],
      )
      const pastTheTrigger = await refusedBy(
        client.query(
          `insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents, own_account_id)
             values ($1, $2, 1, '4986', 'debit', 100, $3)`,
          [own.tenant, rows[0]?.id, other.ownAccount],
        ),
      )
      expect(pastTheTrigger).toEqual({
        code: foreignKeyViolation,
        constraint: journalOwnAccountKey,
      })
    } finally {
      await rollBackAndRelease(client)
    }
  })

  it.each(searchKeys)(
    'is refused for $column of the search by the missing right first, and by $key behind it',
    async ({ key, column, target }) => {
      // The application has no right on the table, so it never gets as far as
      // the key; its triggers write it as the owner, past every policy, and
      // there the key holds.
      const throughTheApplication = await refusedBy(
        database.forTenant({ tenantId: north.id }, (tx) =>
          tx.execute(
            sql`insert into article_search (id, tenant_id, article_id, text)
                  values (uuidv7(), ${own.tenant}, ${own.article}, 'x')`,
          ),
        ),
      )
      expect(throughTheApplication.code).toBe('42501')

      const pastEveryPolicy = await refusedBy(
        admin.query(
          `insert into article_search (id, tenant_id, article_id, supplier_article_id, text)
             values (uuidv7(), $1, $2, $3, 'x')`,
          [
            own.tenant,
            column === 'article_id' ? other[target] : own.article,
            column === 'supplier_article_id' ? other[target] : null,
          ],
        ),
      )
      expect(pastEveryPolicy).toEqual({ code: foreignKeyViolation, constraint: key })
    },
  )

  it.each(pvLinks)(
    'is refused for $column by the trigger first, and by $key behind it',
    async ({ key, column, target }) => {
      // Through the application the trigger that holds a link to a PV system
      // asks for the system and its inverter at the battery's own site, finds
      // none of another business, and refuses before the key is asked.
      const throughTheApplication = await refusedBy(
        database.forTenant({ tenantId: north.id }, (tx) =>
          tx.execute(repoint('installations', column, own.companion, other[target])),
        ),
      )
      expect(throughTheApplication.code).toBe(checkViolation)

      // The superuser switches the trigger off for one transaction, which
      // leaves the key, and it holds.
      const client = await admin.connect()

      try {
        await client.query('begin')
        await client.query('alter table installations disable trigger installations_pv_link_holds')

        const pastTheTrigger = await refusedBy(
          client.query(`update installations set ${column} = $1 where id = $2`, [
            other[target],
            own.companion,
          ]),
        )
        expect(pastTheTrigger).toEqual({ code: foreignKeyViolation, constraint: key })
      } finally {
        await client.query('rollback')
        client.release()
      }
    },
  )
})

/** One record of each kind that points at another, all of one business. */
interface Planted {
  readonly tenant: TenantId
  readonly user: string
  readonly customer: string
  readonly customerContact: string
  readonly site: string
  readonly siteContact: string
  readonly installation: string
  /** An appliance of the register at the site (#303). */
  readonly appliance: string
  /** A battery that belongs to the PV system above and hangs at its inverter. */
  readonly companion: string
  readonly job: string
  readonly document: string
  readonly line: string
  readonly file: string
  /** The hash of that file, which a version of an attachment names it by. */
  readonly fileHash: string
  readonly attachment: string
  readonly timeEntry: string
  readonly letterhead: string
  /** SKR03 in North, SKR04 in South (#320). */
  readonly chartChoice: string
  readonly chart: 'skr03' | 'skr04'
  /** An own account 4986 "Arbeitskleidung" in that chart (#320). */
  readonly ownAccount: string
  /** An opening booking of the bank, sealed, on 1 January 2026 (#321). */
  readonly journalEntry: string
  /** A booking no record names yet. */
  readonly freeEntry: string
  /** A payment of the customer above, outside the journal, and its allocation to the document above (#327). */
  readonly payment: string
  readonly allocation: string
  /** A note of cash at the job above and a line of the cash book (#336). */
  readonly cashNote: string
  readonly cashEntry: string
  /** An e-invoice received (#337), and two invoices entered: one waits, one is approved (#338). */
  readonly receivedInvoice: string
  /** A tax firm that was invited (#351). */
  readonly taxFirm: string
  readonly incomingInvoice: string
  readonly inquiry: string
  readonly approvedInvoice: string
  readonly incomingPayment: string
  readonly payrollExport: string
  readonly bankAccount: string
  readonly bankStatement: string
  readonly bankTransaction: string
  readonly invitation: string
  readonly task: string
  readonly mail: string
  readonly deadline: string
  readonly deadlineSetting: string
  readonly deadlineRun: string
  readonly pushDevice: string
  readonly pushOptOut: string
  readonly pushMessage: string
  readonly inverter: string
  readonly pvString: string
  readonly pvModule: string
  readonly board: string
  readonly section: string
  readonly circuit: string
  readonly equipment: string
  readonly tag: string
  readonly siteAccess: string
  readonly supplier: string
  readonly supplierContact: string
  readonly article: string
  readonly supplierArticle: string
  /** An import of DATANORM from the supplier above, read and waiting (#297). */
  readonly articleImport: string
  /** A selling price of the article above (#463). */
  readonly articlePrice: string
  /** A store of the business (#298). */
  readonly store: string
  /** A person in the files, with the owner's account, and a kind of qualification of the business (#287). */
  readonly person: string
  readonly qualificationKind: string
  /** A qualification of the person above, without a certificate (opengewerk#802). */
  readonly qualification: string
  /** An appointment at the job above (#290). */
  readonly appointment: string
  /** A grid operator of the business (#306). */
  readonly gridOperator: string
  readonly fundingProgram: string
  readonly maintenanceContract: string
  /** A lead of the business that became the customer above, with its site (#312). */
  readonly prospect: string
  /** The document above, marked as a declined offer (#841). */
  readonly offerDecline: string
  /** A note at the customer and site above (#313). */
  readonly communication: string
  /** An acceptance at the job above, a draft, and a defect at the job (#311). */
  readonly acceptance: string
  readonly defect: string
  /** A service call for a consumer, and a request for an early start signed at its door (#292). */
  readonly serviceCall: string
  readonly earlyStart: string
}

/**
 * Planted as the superuser, the way the other fixtures here are: the point is
 * what the application role may do with them afterwards, not how they came
 * about. Every record stands alone where it can, a job without a site and a
 * circuit without a section, so that a write refused below is refused for the
 * one reference it changes and not for another it would drag along.
 */
async function plant(tenant: TenantId, slug: string): Promise<Planted> {
  const one = async (statement: string, values: unknown[]): Promise<string> => {
    const { rows } = await admin.query<{ id: string }>(`${statement} returning id`, values)
    const id = rows[0]?.id

    if (!id) {
      throw new Error(`Nothing was planted by: ${statement}`)
    }

    return id
  }
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')

  /**
   * A booking with its two lines, sealed in the one transaction the journal
   * wants it written in (#321).
   */
  const booked = async (chart: string, bank: string): Promise<string> => {
    const client = await admin.connect()

    try {
      await client.query('begin')
      const { rows } = await client.query<{ id: string }>(
        `insert into journal_entries (tenant_id, chart, kind, booked_on, document_date, text)
           values ($1, $2, 'opening', '2026-01-01', '2026-01-01', 'Saldovortrag Bank') returning id`,
        [tenant, chart],
      )
      const id = rows[0]?.id

      if (!id) {
        throw new Error('No booking was planted')
      }

      await client.query(
        `insert into journal_lines (tenant_id, entry_id, position, account, side, amount_cents)
           values ($1, $2, 1, $3, 'debit', 100), ($1, $2, 2, '9000', 'credit', 100)`,
        [tenant, id, bank],
      )
      await client.query('update journal_entries set posted_at = now() where id = $1', [id])
      await client.query('commit')

      return id
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
  }

  const user = `${slug}-inhaber`
  await admin.query('insert into auth_users (id, name, email) values ($1, $2, $3)', [
    user,
    'Inhaberin',
    `inhaberin@${slug}.example`,
  ])
  await admin.query(
    "insert into memberships (tenant_id, user_id, roles) values ($1, $2, '{owner}')",
    [tenant, user],
  )

  const customer = await one(
    "insert into customers (tenant_id, kind, name) values ($1, 'business', 'Bauherr')",
    [tenant],
  )
  const site = await one(
    "insert into sites (tenant_id, customer_id, designation) values ($1, $2, 'Haus 1')",
    [tenant, customer],
  )
  const installation = await one(
    "insert into installations (tenant_id, site_id, kind, designation) values ($1, $2, 'pv_system', 'PV-Anlage')",
    [tenant, site],
  )
  const appliance = await one(
    "insert into appliances (tenant_id, site_id, designation, protection_class) values ($1, $2, 'Bohrhammer', 'II')",
    [tenant, site],
  )
  const job = await one(
    "insert into jobs (tenant_id, customer_id, kind, designation) values ($1, $2, 'project', 'Neubau')",
    [tenant, customer],
  )
  const document = await one(
    "insert into documents (tenant_id, customer_id, kind, document_date) values ($1, $2, 'quote', '2026-09-22')",
    [tenant, customer],
  )
  const consumer = await one(
    "insert into customers (tenant_id, kind, name) values ($1, 'private', 'Klaus Lehmann')",
    [tenant],
  )
  const payment = await one(
    `insert into payments (tenant_id, customer_id, amount_cents, received_on, journal)
       values ($1, $2, 100, '2026-09-01', 'outside')`,
    [tenant, customer],
  )
  const serviceCall = await one(
    "insert into jobs (tenant_id, customer_id, kind, designation) values ($1, $2, 'service', 'Sicherung Küche')",
    [tenant, consumer],
  )
  const cashNote = await one(
    'insert into cash_notes (tenant_id, job_id, amount_cents, received_at) values ($1, $2, 100, now())',
    [tenant, serviceCall],
  )
  const cashEntry = await one(
    `insert into cash_entries (tenant_id, number, kind, "on", amount_cents)
       values ($1, 1, 'contribution', '2026-09-01', 100)`,
    [tenant],
  )
  const fileHash = hash(`logo-${slug}`)
  const file = await one(
    "insert into files (tenant_id, sha256, size_bytes, media_type) values ($1, $2, 1, 'image/png')",
    [tenant, fileHash],
  )
  const invitation = await one(
    `insert into invitations (tenant_id, email, name, roles, token_hash, invited_by, expires_at)
       values ($1, $2, 'Max Monteur', '{technician}', $3, $4, now() + interval '1 day')`,
    [tenant, `monteur@${slug}.example`, hash(`einladung-${slug}`), user],
  )
  const task = await one(
    "insert into tasks (tenant_id, title, due_on, assignee_user_id) values ($1, 'Zählerschrank prüfen', '2026-09-30', $2)",
    [tenant, user],
  )
  const pushDevice = await one(
    `insert into push_subscriptions (tenant_id, user_id, entry, label, endpoint, p256dh, auth)
       values ($1, $2, 'office', 'Chrome auf Windows', $3, 'BPublic', 'Secret')`,
    [tenant, user, `https://push.example.com/${slug}`],
  )
  const inverter = await one(
    "insert into inverters (tenant_id, installation_id, designation) values ($1, $2, 'WR 1')",
    [tenant, installation],
  )
  const pvString = await one(
    "insert into pv_strings (tenant_id, inverter_id, designation) values ($1, $2, 'String 1')",
    [tenant, inverter],
  )
  const companion = await one(
    `insert into installations (tenant_id, site_id, kind, designation, pv_system_id, inverter_id)
       values ($1, $2, 'battery', 'Speicher', $3, $4)`,
    [tenant, site, installation, inverter],
  )
  const board = await one(
    "insert into distribution_boards (tenant_id, installation_id, kind, designation) values ($1, $2, 'sub_distribution', 'AC-Verteiler')",
    [tenant, installation],
  )
  const circuit = await one(
    "insert into circuits (tenant_id, distribution_board_id, designation) values ($1, $2, 'F1')",
    [tenant, board],
  )
  const supplier = await one("insert into suppliers (tenant_id, name) values ($1, 'Großhandel')", [
    tenant,
  ])
  const article = await one(
    "insert into articles (tenant_id, number, designation, unit) values ($1, '1042', 'NYM-J 3 × 1,5 mm²', 'metre')",
    [tenant],
  )

  const person = await one(
    "insert into people (tenant_id, name, user_id) values ($1, 'Inhaberin', $2)",
    [tenant, user],
  )
  // The chart first: a booking is one in it.
  const chartChoice = await one('insert into chart_choices (tenant_id, chart) values ($1, $2)', [
    tenant,
    slug === 'nord' ? 'skr03' : 'skr04',
  ])
  const journalEntry = await booked(
    slug === 'nord' ? 'skr03' : 'skr04',
    slug === 'nord' ? '1200' : '1800',
  )
  const freeEntry = await booked(
    slug === 'nord' ? 'skr03' : 'skr04',
    slug === 'nord' ? '1200' : '1800',
  )
  const entered = (number: string, state: string, booking: string | null) =>
    one(
      `insert into incoming_invoices (tenant_id, supplier_id, number, number_key, credit_note, issued_on,
           received_on, discounts, particulars, net_cents, tax_cents, gross_cents, state, journal_entry_id)
         values ($1, $2, $3, $3, false, '2026-09-01', '2026-09-01', '[]', '{}', 100, 0, 100, $4, $5)`,
      [tenant, supplier, number, state, booking],
    )

  const bankAccount = await one(
    "insert into bank_accounts (tenant_id, name, iban) values ($1, 'Girokonto', 'DE02120300000000202051')",
    [tenant],
  )
  const bankStatement = await one(
    "insert into bank_statements (tenant_id, file_sha256, file_name, made_on) values ($1, $2, 'auszug.xml', current_date)",
    [tenant, fileHash],
  )
  const approvedInvoice = await entered('E-2', 'approved', journalEntry)

  return {
    tenant,
    user,
    customer,
    customerContact: await one(
      "insert into contacts (tenant_id, customer_id, family_name) values ($1, $2, 'Weber')",
      [tenant, customer],
    ),
    site,
    siteContact: await one(
      "insert into contacts (tenant_id, site_id, family_name) values ($1, $2, 'Hausmeister')",
      [tenant, site],
    ),
    installation,
    appliance,
    companion,
    job,
    document,
    line: await one(
      `insert into document_lines
         (tenant_id, document_id, position, designation, quantity_milli, unit, unit_price_cents, net_cents)
         values ($1, $2, 1, 'Leitung verlegen', 1000, 'metre', 1000, 1000)`,
      [tenant, document],
    ),
    file,
    fileHash,
    attachment: await one(
      "insert into attachments (tenant_id, customer_id, title) values ($1, $2, 'Schaltplan')",
      [tenant, customer],
    ),
    // Whose time it is comes from the request, so the planting says who acts.
    timeEntry: await one(
      `insert into time_entries (tenant_id, user_id, kind, started_at, ended_at)
         select $1, $2, 'work', now() - interval '2 hours', now() - interval '1 hour'
           from (select set_config('app.user_id', $2, false)) as acting`,
      [tenant, user],
    ),
    letterhead: await one('insert into letterheads (tenant_id) values ($1)', [tenant]),
    chartChoice,
    chart: slug === 'nord' ? 'skr03' : 'skr04',
    ownAccount: await one(
      "insert into own_accounts (tenant_id, chart, number, name) values ($1, $2, '4986', 'Arbeitskleidung')",
      [tenant, slug === 'nord' ? 'skr03' : 'skr04'],
    ),
    journalEntry,
    freeEntry,
    payment,
    cashNote,
    cashEntry,
    taxFirm: await one(
      `insert into tax_firms (tenant_id, name, scopes, invitation_hash, invited_until, created_by)
         values ($1, 'Kanzlei', '{read:ledger}', encode(sha256(convert_to($3, 'UTF8')), 'hex'), now(), $2)`,
      [tenant, user, tenant],
    ),
    receivedInvoice: await one(
      `insert into received_invoices (tenant_id, file_sha256, file_name, container, syntax, findings)
         values ($1, $2, 'Rechnung.xml', 'xml', 'ubl', '[]')`,
      [tenant, fileHash],
    ),
    incomingInvoice: await entered('E-1', 'entered', null),
    inquiry: await one(
      `insert into inquiries (tenant_id, incoming_invoice_id, body, created_by)
         select $1, $2, 'Wofür?', $3 from (select set_config('app.user_id', $3, false)) as acting`,
      [tenant, approvedInvoice, user],
    ),
    approvedInvoice,
    bankAccount,
    bankStatement,
    bankTransaction: await one(
      `insert into bank_transactions (tenant_id, account_id, statement_id, key, booked_on, amount_cents, purpose)
         values ($1, $2, $3, 'k-1', '2026-09-01', 100, 'RE-1')`,
      [tenant, bankAccount, bankStatement],
    ),
    payrollExport: await one(
      "insert into payroll_exports (tenant_id, month, settings) values ($1, '2026-09-01', '{}')",
      [tenant],
    ),
    incomingPayment: await one(
      `insert into incoming_payments (tenant_id, invoice_id, paid_on, amount_cents, discount_cents, journal_entry_id)
         values ($1, $2, '2026-09-02', 100, 0, $3)`,
      [tenant, approvedInvoice, journalEntry],
    ),
    allocation: await one(
      `insert into payment_allocations (tenant_id, payment_id, kind, document_id, amount_cents, allocated_on)
         values ($1, $2, 'invoice', $3, 100, '2026-09-01')`,
      [tenant, payment, document],
    ),
    tag: await one('insert into tags (tenant_id, name) values ($1, $2)', [tenant, `Tag ${slug}`]),
    siteAccess: await one(
      "insert into site_accesses (tenant_id, site_id, designation) values ($1, $2, 'Schlüsseltresor Hof')",
      [tenant, site],
    ),
    invitation,
    task,
    mail: await one(
      `insert into mail_outbox (tenant_id, kind, cause, sender_name, recipient_address, subject, body)
         values ($1, 'task_due', $2, 'Elektro', 'kunde@example.com', 'Fällig', 'Heute fällig.')`,
      [tenant, `task:${task}`],
    ),
    deadline: await one(
      `insert into deadlines (tenant_id, kind, source_id, source_label, document_id, anchor_on, due_on)
         values ($1, 'quote.follow_up', $2, 'A-2026-0001', $2, '2026-09-22', '2026-10-06')`,
      [tenant, document],
    ),
    deadlineSetting: await one(
      "insert into deadline_settings (tenant_id, kind, lead_days) values ($1, 'quote.follow_up', 2)",
      [tenant],
    ),
    deadlineRun: await one(
      'insert into deadline_runs (tenant_id, succeeded_at) values ($1, now())',
      [tenant],
    ),
    pushDevice,
    pushOptOut: await one(
      "insert into push_opt_outs (tenant_id, user_id, occasion) values ($1, $2, 'task_due')",
      [tenant, user],
    ),
    pushMessage: await one(
      `insert into push_outbox (tenant_id, kind, cause, subscription_id, title, body, url, expires_at)
         values ($1, 'test', 'test:1', $2, 'Probenachricht', 'Probe', '/konto', now() + interval '1 hour')`,
      [tenant, pushDevice],
    ),
    inverter,
    pvString,
    pvModule: await one('insert into pv_modules (tenant_id, pv_string_id) values ($1, $2)', [
      tenant,
      pvString,
    ]),
    board,
    section: await one(
      "insert into board_sections (tenant_id, distribution_board_id, designation) values ($1, $2, 'Feld 1')",
      [tenant, board],
    ),
    circuit,
    equipment: await one(
      "insert into equipment (tenant_id, circuit_id, designation) values ($1, $2, 'Wallbox')",
      [tenant, circuit],
    ),
    supplier,
    supplierContact: await one(
      "insert into contacts (tenant_id, supplier_id, family_name) values ($1, $2, 'Innendienst')",
      [tenant, supplier],
    ),
    article,
    supplierArticle: await one(
      "insert into supplier_articles (tenant_id, article_id, supplier_id, supplier_number) values ($1, $2, $3, '5700123')",
      [tenant, article, supplier],
    ),
    articleImport: await one(
      "insert into article_imports (tenant_id, supplier_id, status, files, valid_from) values ($1, $2, 'ready', '[]', '2026-10-01')",
      [tenant, supplier],
    ),
    articlePrice: await one(
      "insert into article_prices (tenant_id, article_id, valid_from, unit_price_cents) values ($1, $2, '2026-03-01', 92)",
      [tenant, article],
    ),
    store: await one("insert into stores (tenant_id, name) values ($1, 'Lager')", [tenant]),
    person,
    qualification: await one(
      "insert into qualifications (tenant_id, person_id, kind_key) values ($1, $2, 'core.driving_licence')",
      [tenant, person],
    ),
    qualificationKind: await one(
      "insert into qualification_kinds (tenant_id, label, level) values ($1, 'Ersthelfer', 'instructed_person')",
      [tenant],
    ),
    appointment: await one(
      "insert into appointments (tenant_id, job_id, starts_at, ends_at) values ($1, $2, '2026-11-06T07:00:00Z', '2026-11-06T15:00:00Z')",
      [tenant, job],
    ),
    gridOperator: await one(
      "insert into grid_operators (tenant_id, name) values ($1, 'Stadtwerke Neckartal Netze GmbH')",
      [tenant],
    ),
    fundingProgram: await one(
      `insert into funding_programs (tenant_id, name, kinds, evidence)
       values ($1, 'Ladeinfrastruktur 2026', '{wallbox}', '[{"source":"invoice","label":"Rechnung"}]')`,
      [tenant],
    ),
    maintenanceContract: await one(
      `insert into maintenance_contracts (tenant_id, number, designation, customer_id, quote_id, starts_on, first_visit_on,
         interval_months, term_months, renewal, notice_months, price_kind)
       values ($1, 'WV-2026-0001', 'Wartung', $2, $3, '2026-11-01', '2026-11-15', 12, 12, 'none', 0, 'effort')`,
      [tenant, customer, document],
    ),
    communication: await one(
      `insert into communications (tenant_id, customer_id, site_id, kind, text, happened_at)
       values ($1, $2, $3, 'note', 'Schlüssel beim Hausmeister.', now())`,
      [tenant, customer, site],
    ),
    offerDecline: await one(
      "insert into offer_declines (tenant_id, document_id, declined_on) values ($1, $2, '2026-11-04')",
      [tenant, document],
    ),
    prospect: await one(
      `insert into prospects (tenant_id, name, source, last_contact_on, customer_id, site_id, converted_at)
       values ($1, 'Familie Weber', 'phone', '2026-11-03', $2, $3, now())`,
      [tenant, customer, site],
    ),
    acceptance: await one(
      `insert into form_records (tenant_id, definition_key, definition_version, job_id, performed_on)
       values ($1, 'acceptance', 1, $2, '2026-11-05')`,
      [tenant, job],
    ),
    defect: await one(
      "insert into defects (tenant_id, job_id, description, reported_at) values ($1, $2, 'Abdeckung verkratzt.', now())",
      [tenant, job],
    ),
    serviceCall,
    earlyStart: await one(
      `insert into early_start_requests (tenant_id, job_id, signer_name, signed_at, path, content_fingerprint)
       values ($1, $2, 'Klaus Lehmann', now(), 'M10,10L20,20', 'fnv1a32:00000000:0')`,
      [tenant, serviceCall],
    ),
  }
}

/** A record of this business made to point at another: one column, one row. */
function repoint(table: string, column: string, row: string, target: string): SQL {
  return sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = ${target} where id = ${row}`
}

async function connectAsApplication() {
  const { Pool } = await import('pg')
  const pool = new Pool({ connectionString: applicationDatabaseUrl(), max: 1 })
  await pool.query('select 1')

  return pool
}

/**
 * Ends a probe that switched a trigger off for its own transaction. A client
 * whose rollback failed goes back broken, so that the pool drops it instead
 * of handing out a connection with the trigger still off.
 */
async function rollBackAndRelease(client: PoolClient): Promise<void> {
  try {
    await client.query('rollback')
  } catch (error) {
    client.release(error instanceof Error ? error : new Error(String(error)))

    throw error
  }

  client.release()
}
