import { closedJobsStayDays, recentlyUsedDays } from '@opengewerk/domain'
import { fingerprintOf, idArray, type TenantTransaction } from '@opengewerk/platform-server'
import { type SQL, sql } from 'drizzle-orm'

import { restrictedCustomers } from '../privacy/customer-erasure.js'

/**
 * The part of the business the device of one person holds (#140), for a
 * person without `job.read.all`: the jobs they are assigned to that are open,
 * or closed less than `closedJobsStayDays` ago, with what hangs on them, and
 * everything the person created themselves.
 */
export interface DeviceScope {
  readonly userId: string
  readonly jobIds: readonly string[]
  /**
   * Of these the ones still open, draft or active: the jobs whose sites the
   * device holds the ways into (#286), which go when the job is closed.
   */
  readonly openJobIds: readonly string[]
  /**
   * What the answer of a pull names as narrowed for each entity it narrows.
   * It changes whenever the jobs change, and a device that finds a different
   * value drops what it holds and asks from the start: a job it lost has to
   * go, and one it gained brings rows that lie behind its cursor.
   */
  readonly value: string
}

/**
 * The jobs of the scope: assigned, not deleted, open or closed recently. The
 * clock is a parameter so that the thirty days can be tested without waiting
 * for them.
 */
export async function deviceScope(
  tx: TenantTransaction,
  userId: string,
  now: Date = new Date(),
): Promise<DeviceScope> {
  const since = new Date(now.getTime() - closedJobsStayDays * 24 * 60 * 60 * 1000)
  const { rows } = await tx.execute<{ id: string; open: boolean }>(sql`
    select j.id, j.status in ('draft', 'active') as open
      from jobs j
      join job_assignments a on a.job_id = j.id and a.tenant_id = j.tenant_id
     where a.user_id = ${userId}
       and a.deleted_at is null
       and j.deleted_at is null
       and (j.status in ('draft', 'active') or j.closed_at >= ${since.toISOString()})
     order by j.id`)
  const jobIds = rows.map((row) => row.id)
  const openJobIds = rows.filter((row) => row.open).map((row) => row.id)
  const moved = await movesOf(tx, jobIds, userId)
  const redacted = await lastRedaction(tx)

  return {
    userId,
    jobIds,
    // Nothing added while nothing moved or was blacked out, so that the value
    // stays what devices hold today.
    value: [
      `jobs:${fingerprintOf(jobIds)}`,
      moved.length === 0 ? '' : `:moved:${fingerprintOf(moved)}`,
      redacted === null ? '' : `:redacted:${redacted}`,
    ].join(''),
    openJobIds,
  }
}

/**
 * The place in the log of the last redaction, or null while there was none.
 * A deletion blacks out the old value of a move with the rest of what it
 * erases (ADR 0013), and so can the person who leads the business by hand;
 * `movesOf` then no longer finds where the record came from, and a device
 * that held it and did not ask in between would get back the value it knows.
 * Each redaction stands in the log itself, under the counter every logged
 * change takes in the order it commits, so that the last one only grows.
 * Asked by the field alone and not by what it says: the side of a
 * redaction can itself be blacked out, and the last one would fall back.
 * This counts the redactions of a value of after as well, which costs a
 * device a fetch more and nothing else. The value changes once for every
 * device when values are blacked out, and the question costs one step down
 * the partial index `audit_entries_redactions_idx` of migration 0145, however
 * long the history of deletions is.
 */
async function lastRedaction(tx: TenantTransaction): Promise<number | null> {
  const { rows } = await tx.execute<{ last: string | null }>(sql`
    select max(a.sequence)::text as last from audit_entries a
     where a.table_name = 'audit_redactions' and a.field = 'side'`)
  const last = rows[0]?.last ?? null

  return last === null ? null : Number(last)
}

/**
 * A key whose change moves a record between the parts of the business that
 * devices hold (opengewerk#938, #946, #947): the field, the records the key
 * points to that a device holds (`within`), none for a job, whose keys decide
 * what the device holds rather than whether it holds the job, and for a
 * record that something else is narrowed through, the records of its table
 * the device holds now (`held`). Any other record arrives with its own
 * change once it moves in.
 */
interface MovingKey {
  readonly table: string
  readonly field: string
  readonly within?: SQL
  readonly held?: SQL
}

/**
 * Every key `narrowedTo` follows from a job, its customer, site, installation
 * or person to a record, in the order it follows them. Each of their names is
 * in the partial index `audit_entries_moves_idx` of migration 0145, which
 * `movesOf` reads them through.
 */
function movingKeys(places: Places, userId: string): readonly MovingKey[] {
  const { jobs, customers, sites, installations, appliances, boards, circuits } = places
  const { inverters, strings, documents, defects, appointments, attachments } = places
  const person = sql`(select ${userId}::text)`
  const key = (table: string, field: string, within?: SQL, held?: SQL): MovingKey => ({
    table,
    field,
    ...(within === undefined ? {} : { within }),
    ...(held === undefined ? {} : { held }),
  })

  return [
    key('jobs', 'customer_id', undefined, jobs),
    key('jobs', 'site_id', undefined, jobs),
    key('jobs', 'installation_id', undefined, jobs),
    key('job_assignments', 'job_id', jobs),
    key('job_notes', 'job_id', jobs),
    key('cash_notes', 'job_id', jobs),
    key('early_start_requests', 'job_id', jobs),
    key('appointments', 'job_id', jobs, appointments),
    key('appointment_people', 'appointment_id', appointments),
    key('defects', 'job_id', jobs, defects),
    key('defects', 'installation_id', installations, defects),
    key('defect_steps', 'defect_id', defects),
    key('on_call_shifts', 'user_id', person),
    key('customer_tags', 'customer_id', customers),
    key('contacts', 'customer_id', customers),
    key('contacts', 'site_id', sites),
    // The people of a supplier travel whole and stay with it: the route
    // refuses to move one to a customer or site.
    key('site_tags', 'site_id', sites),
    key('installations', 'site_id', sites, installations),
    key('appliances', 'site_id', sites, appliances),
    key('installation_labels', 'installation_id', installations),
    key('distribution_boards', 'installation_id', installations, boards),
    key('board_sections', 'distribution_board_id', boards),
    key('circuits', 'distribution_board_id', boards, circuits),
    key('equipment', 'circuit_id', circuits),
    key('inverters', 'installation_id', installations, inverters),
    key('pv_strings', 'inverter_id', inverters, strings),
    key('pv_modules', 'pv_string_id', strings),
    key('documents', 'job_id', jobs, documents),
    key('document_lines', 'document_id', documents),
    key('document_signatures', 'document_id', documents),
    key('document_sources', 'document_id', documents),
    key('tasks', 'job_id', jobs),
    key('tasks', 'customer_id', customers),
    key('tasks', 'site_id', sites),
    key('tasks', 'assignee_user_id', person),
    key('attachments', 'job_id', jobs, attachments),
    key('attachments', 'customer_id', customers, attachments),
    key('attachments', 'site_id', sites, attachments),
    key('attachments', 'installation_id', installations, attachments),
    key('attachments', 'appliance_id', appliances, attachments),
    key('attachment_versions', 'attachment_id', attachments),
    key('form_records', 'installation_id', installations),
    key('form_records', 'appliance_id', appliances),
    key('form_records', 'job_id', jobs),
  ]
}

/** Names written into the text of a query, each once. */
function quoted(names: readonly string[]): string {
  return [...new Set(names)].map((name) => `'${name}'`).join(', ')
}

/** The fields of `movingKeys` read by where they came from, for the test of the index. */
export function fieldsMovedAway(): readonly string[] {
  const keys = movingKeys(placesOf([]), '').filter((key) => key.within !== undefined)

  return [...new Set(keys.map((key) => key.field))].sort()
}

/**
 * The records that moved into or out of what the jobs and the person reach,
 * each with its last move: the value of the scope changes with this list, and
 * a device that finds it changed drops what it holds and asks from the start,
 * as for a new job.
 *
 * Into: a record the device holds now whose key changed, a job included,
 * brings what hangs on it, whose changes lie behind the cursor of the device
 * (opengewerk#938, #946, #947). Out of: a record whose key pointed at
 * something the device holds and no longer does is left out of every pull
 * from then on, and the device would keep it, with what hangs on it (#946).
 * Each one by itself, so that one moving away while another moves in changes
 * the list too. One created there is not on it: what hangs on it is new as
 * well. Read in the log of changes, the first through
 * `audit_entries_record_idx`, the second through `audit_entries_moves_idx`.
 */
async function movesOf(
  tx: TenantTransaction,
  jobIds: readonly string[],
  userId: string,
): Promise<string[]> {
  const { rows } = await tx.execute<{ moved: string }>(movesQuery(jobIds, userId))

  return rows.map((row) => row.moved)
}

/** The question `movesOf` asks, on its own for the test of its plan. */
export function movesQuery(jobIds: readonly string[], userId: string): SQL {
  const keys = movingKeys(placesOf(jobIds), userId)
  // One part per table and direction rather than one condition with `or`,
  // which PostgreSQL would answer by reading the whole log on every pull. The
  // names are written into the text, not passed as parameters, so that the
  // planner sees the partial index fit. The old values a part looks for go
  // as one array the planner works out first: compared with a list of
  // `id::text` instead, the comparison went through `uuid_out`, which is not
  // leakproof, and under the policy of the log PostgreSQL then read every
  // move of the key in the business and compared afterwards.
  const into = new Map<string, { readonly fields: string[]; readonly held: SQL }>()

  for (const { table, field, held } of keys) {
    if (held !== undefined) {
      const known = into.get(table)

      if (known === undefined) {
        into.set(table, { fields: [field], held })
      } else {
        known.fields.push(field)
      }
    }
  }

  const parts = [
    ...[...into].map(([table, { fields, held }]) => {
      const names = quoted(fields)

      return sql`select a.record_id, a.sequence from audit_entries a
        where ${sql.raw(`a.table_name = '${table}' and a.field in (${names})`)}
          and a.operation = 'update' and a.record_id in ${held}`
    }),
    ...keys.flatMap(({ table, field, within }) =>
      within === undefined
        ? []
        : [
            sql`select a.record_id, a.sequence from audit_entries a
              where ${sql.raw(`a.table_name = '${table}' and a.field = '${field}'`)}
                and a.operation = 'update'
                and a.old_value = any(array(select id::text from ${within} w(id)))`,
          ],
    ),
  ]

  return sql`
    select m.record_id::text || '@' || max(m.sequence)::text as moved
      from (${sql.join(parts, sql` union all `)}) m
     group by m.record_id
     order by 1`
}

/**
 * A list of ids as one parameter. Each id as a parameter of its own, as
 * `idArray` passes them, put a person on 830 jobs past the 65 535 parameters
 * of one statement once `movesOf` asks for each key what the jobs reach.
 */
function idsParameter(ids: readonly string[]): SQL {
  return sql`${sql.param([...ids])}::uuid[]`
}

/** What the jobs reach, as `narrowedTo` asks it. */
interface Places {
  readonly ids: SQL
  readonly jobs: SQL
  readonly customers: SQL
  readonly sites: SQL
  readonly installations: SQL
  readonly appliances: SQL
  readonly boards: SQL
  readonly circuits: SQL
  readonly inverters: SQL
  readonly strings: SQL
  readonly documents: SQL
  readonly defects: SQL
  readonly appointments: SQL
  readonly attachments: SQL
}

function placesOf(jobIds: readonly string[]): Places {
  const ids = idsParameter(jobIds)
  const jobs = sql`(select id from jobs where id = any(${ids}))`
  const customers = sql`(select customer_id from jobs where id = any(${ids}))`
  const sites = sql`(select site_id from jobs where id = any(${ids}) and site_id is not null)`
  const installations = sql`(select i.id from installations i
    where i.id in (select installation_id from jobs where id = any(${ids}) and installation_id is not null)
       or i.site_id in ${sites})`
  const appliances = sql`(select id from appliances where site_id in ${sites})`
  const boards = sql`(select id from distribution_boards where installation_id in ${installations})`
  const circuits = sql`(select id from circuits where distribution_board_id in ${boards})`
  const inverters = sql`(select id from inverters where installation_id in ${installations})`
  const strings = sql`(select id from pv_strings where inverter_id in ${inverters})`
  const documents = sql`(select id from documents where job_id = any(${ids}))`
  const defects = sql`(select id from defects
    where job_id in ${jobs} or installation_id in ${installations})`
  const appointments = sql`(select id from appointments where job_id = any(${ids}))`
  const attachments = sql`(select id from attachments
    where job_id = any(${ids}) or customer_id in ${customers}
       or site_id in ${sites} or installation_id in ${installations}
       or appliance_id in ${appliances})`

  return {
    ids,
    jobs,
    customers,
    sites,
    installations,
    appliances,
    boards,
    circuits,
    inverters,
    strings,
    documents,
    defects,
    appointments,
    attachments,
  }
}

/**
 * The articles every device holds (#296), the office's included: the ones
 * marked as frequent, those a line of a document or a report took in the
 * last `recentlyUsedDays`, and those a vehicle keeps or has bookings of
 * (#298), with their selling prices. A catalogue from
 * DATANORM has a hundred thousand, and those stay at the routes of the office.
 *
 * Used lately is counted from when the line was written, not from the date of
 * its document: a report of last year copied today into an invoice uses its
 * material today. A line marked as deleted counts no more, one of any
 * document does, a draft as much as an issued one.
 *
 * Not narrowed by who asks but by what the articles are, and `value` is what
 * the pull names for them: when an article joins or leaves the set, a device
 * finds a different value, drops what it holds and fetches the set anew.
 * Without that, an article no longer frequent would stay on every device,
 * since its change is exactly the one the narrowed pull leaves out.
 */
export interface ArticlesOnDevices {
  readonly articleIds: readonly string[]
  readonly value: string
}

export async function articlesOnDevices(tx: TenantTransaction): Promise<ArticlesOnDevices> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    select id from articles
    where deleted_at is null
      and (frequent or id in (
        select article_id from document_lines
        where article_id is not null and deleted_at is null
          and created_at >= now() - make_interval(days => ${recentlyUsedDays}))
        or id in (
          select a.article_id from store_articles a
            join stores s on s.id = a.store_id and s.vehicle and s.deleted_at is null
           where a.deleted_at is null
          union
          select m.article_id from stock_movements m
            join stores s on s.id = m.store_id and s.vehicle and s.deleted_at is null))
    order by id`)
  const articleIds = rows.map((row) => row.id)

  return { articleIds, value: `articles:${fingerprintOf(articleIds)}` }
}

/** The condition that keeps the pull of an article or its prices to that set. */
export function articlesNarrowedTo(held: ArticlesOnDevices, entity: string): SQL | undefined {
  const ids = idArray(held.articleIds)

  if (entity === 'articles') {
    return sql`${sql.identifier('articles')}.${sql.identifier('id')} = any(${ids})`
  }

  if (entity === 'article_prices') {
    return sql`${sql.identifier('article_prices')}.${sql.identifier('article_id')} = any(${ids})`
  }

  return undefined
}

/**
 * The vehicles whose stock every device holds (#298, Feature-Gliederung 4.5):
 * what they keep and their bookings. The stores themselves travel whole, so
 * that a report can name any of them; the stock of a store in a building
 * stays at the routes of the office. `value` changes when a store becomes a
 * vehicle or stops being one, and a device then fetches the stock anew.
 */
export interface VehiclesOnDevices {
  readonly storeIds: readonly string[]
  readonly value: string
}

export async function vehiclesOnDevices(tx: TenantTransaction): Promise<VehiclesOnDevices> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    select id from stores where vehicle and deleted_at is null order by id`)
  const storeIds = rows.map((row) => row.id)

  return { storeIds, value: `vehicles:${fingerprintOf(storeIds)}` }
}

/** The condition that keeps the pull of what a store keeps, or of its bookings, to the vehicles. */
export function stockNarrowedTo(held: VehiclesOnDevices, entity: string): SQL | undefined {
  if (entity === 'store_articles' || entity === 'stock_movements') {
    return sql`${sql.identifier(entity)}.${sql.identifier('store_id')} = any(${idArray(held.storeIds)})`
  }

  return undefined
}

/** The entities whose rows a scope narrows; every other entity is sent whole. */
export const scopedEntities: readonly string[] = [
  'jobs',
  'job_assignments',
  'job_notes',
  'cash_notes',
  'defects',
  'defect_steps',
  'early_start_requests',
  'on_call_shifts',
  'appointments',
  'appointment_people',
  'customers',
  'customer_tags',
  'contacts',
  'sites',
  'site_tags',
  'installations',
  'appliances',
  'installation_labels',
  'distribution_boards',
  'board_sections',
  'circuits',
  'equipment',
  'inverters',
  'pv_strings',
  'pv_modules',
  'documents',
  'document_lines',
  'document_signatures',
  'document_sources',
  'tasks',
  'attachments',
  'attachment_versions',
  'form_records',
]

/**
 * The condition that keeps the rows of an entity to a scope, in SQL over the
 * table the pull reads, or undefined for an entity it does not narrow.
 *
 * What hangs on a job follows the keys downwards: its customer, site and
 * installation, the other installations at that site, their boards, circuits
 * and PV parts, the appliances of the register there (#303), its documents with their lines, signatures and sources, and
 * the tasks and files at any of these. A task handed to the person or written
 * by them comes along wherever it hangs. And whatever the person created,
 * found in the audit log by its first entry, stays on their device: the
 * customer met on site today is not on a job yet.
 */
export function narrowedTo(scope: DeviceScope, entity: string): SQL | undefined {
  if (!scopedEntities.includes(entity)) {
    return undefined
  }

  const places = placesOf(scope.jobIds)
  const { jobs, customers, sites, installations, appliances, boards, circuits } = places
  const { inverters, strings, documents, defects, appointments, attachments } = places

  const table = sql.identifier(entity)
  const column = (name: string) => sql`${table}.${sql.identifier(name)}`
  // Asked per row, through `audit_entries_record_idx` (tenant, table, record).
  // As a list of everything the person ever created under an `or`, PostgreSQL
  // walked that list for every row of the table, and the first pull of a
  // device whose person had created a lot took minutes on the shared pool.
  const createdBy = (name: string, key: SQL) => sql`exists (select 1 from audit_entries a
    where a.tenant_id = ${column('tenant_id')} and a.table_name = ${name}
      and a.record_id = ${key} and a.operation = 'insert' and a.user_id = ${scope.userId})`
  const created = createdBy(entity, column('id'))

  const own: Readonly<Record<string, SQL>> = {
    jobs: sql`${column('id')} in ${jobs}`,
    job_assignments: sql`${column('job_id')} in ${jobs}`,
    // The appointments of the jobs the device holds and who goes to them
    // (#290): "Meine Termine" without a network, and the colleagues of an
    // appointment beside them.
    appointments: sql`${column('job_id')} in ${jobs}`,
    appointment_people: sql`${column('appointment_id')} in ${appointments}`,
    job_notes: sql`${column('job_id')} in ${jobs}`,
    // The cash noted at its jobs (#336), to say on site what is still to hand over.
    cash_notes: sql`${column('job_id')} in ${jobs}`,
    // The defects of its jobs and of the installations it holds (#311), with
    // their steps: recorded and taken on site without a network.
    defects: sql`(${column('job_id')} in ${jobs} or ${column('installation_id')} in ${installations})`,
    defect_steps: sql`${column('defect_id')} in ${defects}`,
    // The requests for an early start of its jobs (#292), signed at the door.
    early_start_requests: sql`${column('job_id')} in ${jobs}`,
    // The times of the on-call plan of its own person (#293), which decide
    // whether it may make a service call; nobody else's.
    on_call_shifts: sql`${column('user_id')} = ${scope.userId}`,
    customers: sql`${column('id')} in ${customers}`,
    // The tags of every customer and site the device holds, those its person
    // created without a job among them.
    customer_tags: sql`(${column('customer_id')} in ${customers}
      or ${createdBy('customers', column('customer_id'))})`,
    // The people of every supplier as well (#296): the suppliers go to every
    // device whole, and the desk that holds the material ready is who a
    // technician calls on the way.
    contacts: sql`(${column('customer_id')} in ${customers} or ${column('site_id')} in ${sites}
      or ${column('supplier_id')} is not null)`,
    sites: sql`${column('id')} in ${sites}`,
    site_tags: sql`(${column('site_id')} in ${sites} or ${createdBy('sites', column('site_id'))})`,
    installations: sql`${column('id')} in ${installations}`,
    // The appliances of the sites of its jobs (#303), tested there one after
    // another without a network.
    appliances: sql`${column('id')} in ${appliances}`,
    // The labels of the installations the device holds (#308), so that a scan
    // opens one of them without a network, and says nothing of any other.
    installation_labels: sql`${column('installation_id')} in ${installations}`,
    distribution_boards: sql`${column('id')} in ${boards}`,
    board_sections: sql`${column('distribution_board_id')} in ${boards}`,
    circuits: sql`${column('id')} in ${circuits}`,
    equipment: sql`${column('circuit_id')} in ${circuits}`,
    inverters: sql`${column('id')} in ${inverters}`,
    pv_strings: sql`${column('id')} in ${strings}`,
    pv_modules: sql`${column('pv_string_id')} in ${strings}`,
    documents: sql`${column('id')} in ${documents}`,
    document_lines: sql`${column('document_id')} in ${documents}`,
    document_signatures: sql`${column('document_id')} in ${documents}`,
    document_sources: sql`${column('document_id')} in ${documents}`,
    tasks: sql`(${column('job_id')} in ${jobs}
      or ${column('customer_id')} in ${customers}
      or ${column('site_id')} in ${sites}
      or ${column('assignee_user_id')} = ${scope.userId}
      or ${column('created_by')} = ${scope.userId})`,
    attachments: sql`${column('id')} in ${attachments}`,
    attachment_versions: sql`${column('attachment_id')} in ${attachments}`,
    form_records: sql`(${column('installation_id')} in ${installations}
      or ${column('appliance_id')} in ${appliances}
      or ${column('job_id')} in ${jobs})`,
  }

  const condition = own[entity]

  return condition ? sql`(${condition} or ${created})` : undefined
}

/**
 * The ways into a site (#286) on a device without `site.access`: the sites of
 * its open jobs, and nothing of a closed one, which `closedJobsStayDays` keeps
 * for everything else. A device with the right holds them all, with a value
 * only for the sites of its person's own open jobs (#447), and asks the route
 * for any other.
 */
export function accessesOfOpenJobs(scope: DeviceScope): SQL {
  return sql`"site_accesses"."site_id" in (select site_id from jobs
    where id = any(${idArray(scope.openJobIds)}) and site_id is not null)`
}

/**
 * The sites whose values the device of a person holds on site (#286): those
 * with a way in and an open job the person is assigned to, whatever their
 * role (#447). For a technician they are also the sites whose ways in the
 * device holds at all. `value` changes with the list and goes into the
 * answer, so that a device lets go of the ways into a site whose last open
 * job was closed, and fetches those of a site that got one or that one of its
 * jobs moved to. A site without a way in stays out of the list: a job there
 * changes nothing on the device, and the device would fetch its part anew for
 * nothing.
 */
export async function sitesWithOpenJobs(
  tx: TenantTransaction,
  scope: DeviceScope,
): Promise<{ readonly siteIds: ReadonlySet<string>; readonly value: string }> {
  const { rows } = await tx.execute<{ site_id: string }>(sql`
    select distinct j.site_id
      from jobs j
     where j.id = any(${idArray(scope.openJobIds)})
       and j.site_id is not null
       and exists (select 1 from sites s
                    where s.id = j.site_id and s.deleted_at is null)
       and exists (select 1 from site_accesses a
                    where a.site_id = j.site_id and a.deleted_at is null)
     order by j.site_id`)
  const ids = rows.map((row) => row.site_id)

  return { siteIds: new Set(ids), value: `sites:${fingerprintOf(ids)}` }
}

/**
 * The customers restricted on a request for deletion (#845, Art. 18 DSGVO):
 * no device holds them or anything that hangs on them, the office's
 * included; the documents they keep are kept on the server alone. `value`
 * changes with the list and goes into what the pull names as narrowed, so
 * that a device lets go of a customer restricted since its last pull, and
 * fetches what comes back once the customer is deleted and only the site
 * and its installations stay.
 */
export interface RestrictedOnDevices {
  readonly customerIds: readonly string[]
  readonly value: string
}

export async function restrictedOnDevices(tx: TenantTransaction): Promise<RestrictedOnDevices> {
  const customerIds = await restrictedCustomers(tx)

  return { customerIds, value: `restricted:${fingerprintOf(customerIds)}` }
}

/**
 * The value an entity's rows are narrowed to, with the restricted customers
 * added once there are any: a business that never restricted anybody keeps
 * the values it had, and its devices fetch nothing anew.
 */
/**
 * How many years of the staff the deletion concept has taken (#846), as a
 * part of what the records of time and the times on call are narrowed to. A
 * year that goes is deleted for good and leaves no marked row behind; a
 * device learns it only by dropping what it holds of both and asking again,
 * which a new count makes it do. Nothing while none went, so that the value
 * stays what devices hold today.
 */
export async function staffYearsErased(tx: TenantTransaction): Promise<number> {
  const { rows } = await tx.execute<{ n: string }>(
    sql`select count(*)::text as n from erasures where kind::text = 'staff_year'`,
  )

  return Number(rows[0]?.n ?? '0')
}

/** A value narrowed with the count of `staffYearsErased`. */
export function narrowedWithErasedYears(value: string, erased: number): string {
  return erased === 0 ? value : `${value}:erased:${String(erased)}`
}

export function narrowedWith(value: string, restricted: RestrictedOnDevices): string {
  return restricted.customerIds.length === 0 ? value : `${value}:${restricted.value}`
}

/**
 * The condition that keeps the rows of a restricted customer off every
 * device, or undefined where there is none or the entity hangs on no
 * customer. It follows the keys downwards as `narrowedTo` does: its sites,
 * jobs and documents, the installations at its sites with what is in them,
 * and the tasks, files, defects and protocols at any of these. A key that is
 * null leaves the row where it is.
 */
export function restrictedOut(restricted: RestrictedOnDevices, entity: string): SQL | undefined {
  if (restricted.customerIds.length === 0) {
    return undefined
  }

  const ids = idsParameter(restricted.customerIds)
  const jobs = sql`(select id from jobs where customer_id = any(${ids}))`
  const sites = sql`(select id from sites where customer_id = any(${ids}))`
  const installations = sql`(select id from installations where site_id in ${sites})`
  const appliances = sql`(select id from appliances where site_id in ${sites})`
  const boards = sql`(select id from distribution_boards where installation_id in ${installations})`
  const circuits = sql`(select id from circuits where distribution_board_id in ${boards})`
  const inverters = sql`(select id from inverters where installation_id in ${installations})`
  const strings = sql`(select id from pv_strings where inverter_id in ${inverters})`
  const documents = sql`(select id from documents where customer_id = any(${ids}))`
  const appointments = sql`(select id from appointments where job_id in ${jobs})`
  const defects = sql`(select id from defects
    where job_id in ${jobs} or installation_id in ${installations})`
  const attachments = sql`(select id from attachments
    where customer_id = any(${ids}) or job_id in ${jobs}
       or site_id in ${sites} or installation_id in ${installations}
       or appliance_id in ${appliances})`

  const table = sql.identifier(entity)
  const column = (name: string) => sql`${table}.${sql.identifier(name)}`

  const of: Readonly<Record<string, SQL>> = {
    jobs: sql`${column('id')} in ${jobs}`,
    job_assignments: sql`${column('job_id')} in ${jobs}`,
    job_notes: sql`${column('job_id')} in ${jobs}`,
    cash_notes: sql`${column('job_id')} in ${jobs}`,
    defects: sql`${column('id')} in ${defects}`,
    defect_steps: sql`${column('defect_id')} in ${defects}`,
    early_start_requests: sql`${column('job_id')} in ${jobs}`,
    appointments: sql`${column('job_id')} in ${jobs}`,
    appointment_people: sql`${column('appointment_id')} in ${appointments}`,
    customers: sql`${column('id')} = any(${ids})`,
    customer_tags: sql`${column('customer_id')} = any(${ids})`,
    contacts: sql`(${column('customer_id')} = any(${ids}) or ${column('site_id')} in ${sites})`,
    sites: sql`${column('id')} in ${sites}`,
    site_tags: sql`${column('site_id')} in ${sites}`,
    site_accesses: sql`${column('site_id')} in ${sites}`,
    installations: sql`${column('id')} in ${installations}`,
    appliances: sql`${column('id')} in ${appliances}`,
    installation_labels: sql`${column('installation_id')} in ${installations}`,
    distribution_boards: sql`${column('id')} in ${boards}`,
    board_sections: sql`${column('distribution_board_id')} in ${boards}`,
    circuits: sql`${column('id')} in ${circuits}`,
    equipment: sql`${column('circuit_id')} in ${circuits}`,
    inverters: sql`${column('id')} in ${inverters}`,
    pv_strings: sql`${column('id')} in ${strings}`,
    pv_modules: sql`${column('pv_string_id')} in ${strings}`,
    documents: sql`${column('id')} in ${documents}`,
    document_lines: sql`${column('document_id')} in ${documents}`,
    document_signatures: sql`${column('document_id')} in ${documents}`,
    document_sources: sql`${column('document_id')} in ${documents}`,
    tasks: sql`(${column('customer_id')} = any(${ids}) or ${column('job_id')} in ${jobs}
      or ${column('site_id')} in ${sites})`,
    attachments: sql`${column('id')} in ${attachments}`,
    attachment_versions: sql`${column('attachment_id')} in ${attachments}`,
    form_records: sql`(${column('installation_id')} in ${installations}
      or ${column('appliance_id')} in ${appliances} or ${column('job_id')} in ${jobs})`,
  }

  const held = of[entity]

  return held === undefined ? undefined : sql`not coalesce(${held}, false)`
}
