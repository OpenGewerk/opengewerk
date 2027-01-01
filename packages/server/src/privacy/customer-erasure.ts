import {
  contractStanding,
  type ContractTerms,
  coreDeadlineKinds,
  type CustomerHold,
  customerHolds,
  type CustomerId,
  type CustomerKind,
  type DocumentKind,
  type DocumentStatus,
  erasureKindWords,
  type ErasureRequestStatus,
  type IsoDate,
  shippedRules,
  type TenantId,
} from '@opengewerk/domain'
import { isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import {
  auditEntries,
  auditRedactions,
  deadlineSettings,
  syncConflicts,
} from '@opengewerk/platform-server/schema'
import { and, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm'

import { centsOfSomebody, counts, customerOfLink } from '../bank/whose.js'
import {
  customers,
  documents,
  erasureRequests,
  erasures,
  jobs,
  maintenanceContracts,
} from '../database/schema/index.js'
import { warrantiesRunningOut } from '../deadlines/sources.js'

/** The kind of deadline that proposes a customer, as `core.json` has it. */
const customerDeadline = 'privacy.customer_erasure'

/** A request for deletion that runs, as the standing of its customer names it. */
export interface RunningRequest {
  readonly id: string
  readonly receivedOn: IsoDate
  readonly status: Exclude<ErasureRequestStatus, 'erased'>
}

/** What decides whether and when a customer may go (#845). */
export interface CustomerStanding {
  readonly customerId: CustomerId
  readonly kind: CustomerKind
  readonly name: string
  readonly holds: readonly CustomerHold[]
  readonly lastContactOn: IsoDate
  readonly request: RunningRequest | null
}

/**
 * How many months without contact a customer falls due after, or a lead with
 * its own kind: what the business set for the kind of deadline, else the
 * kind's own, three years.
 */
export async function contactMonthsOf(
  tx: TenantTransaction,
  key: string = customerDeadline,
): Promise<number> {
  const [setting] = await tx
    .select({ months: deadlineSettings.intervalMonths })
    .from(deadlineSettings)
    .where(eq(deadlineSettings.kind, key))
    .limit(1)
  const kind = coreDeadlineKinds.find((entry) => entry.key === key)

  return setting?.months ?? kind?.intervalMonths ?? 36
}

function grouped<Row, Value>(
  rows: readonly Row[],
  keyOf: (row: Row) => string,
  valueOf: (row: Row) => Value,
): Map<string, Value[]> {
  const map = new Map<string, Value[]>()

  for (const row of rows) {
    const key = keyOf(row)
    const list = map.get(key) ?? []
    list.push(valueOf(row))
    map.set(key, list)
  }

  return map
}

/**
 * The standing of every customer not deleted, or of the ones named: what
 * holds it today, its last contact and the request that runs for it. The
 * last contact is the latest of the day it was entered, an entry of its
 * history, a document, a job opened or closed, an appointment that has
 * taken place and the last contact of the lead it came from.
 */
export async function customerStandings(
  tx: TenantTransaction,
  today: IsoDate,
  only?: readonly string[],
): Promise<Map<string, CustomerStanding>> {
  if (only !== undefined && only.length === 0) {
    return new Map()
  }

  const ids = only?.map((id) => id.toLowerCase()) as CustomerId[] | undefined
  const ofThese = <Column extends typeof customers.id | typeof documents.customerId>(
    column: Column,
  ) => (ids === undefined ? undefined : inArray(column, ids))

  const people = await tx
    .select({ id: customers.id, kind: customers.kind, name: customers.name })
    .from(customers)
    .where(and(isNull(customers.deletedAt), ofThese(customers.id)))

  if (people.length === 0) {
    return new Map()
  }

  const keys = people.map((person) => person.id)
  const keyList = sql`array[${sql.join(
    keys.map((key) => sql`${key}`),
    sql`, `,
  )}]::uuid[]`

  const papers = await tx
    .select({
      customerId: documents.customerId,
      kind: documents.kind,
      status: documents.status,
      documentDate: documents.documentDate,
    })
    .from(documents)
    .where(
      and(
        isNull(documents.deletedAt),
        ne(documents.status, 'draft'),
        inArray(documents.customerId, keys),
      ),
    )
  const papersOf = grouped(
    papers,
    (row) => row.customerId,
    (row) => ({
      kind: row.kind as DocumentKind,
      status: row.status as DocumentStatus,
      documentDate: row.documentDate as IsoDate,
    }),
  )

  const open = await tx
    .select({ customerId: jobs.customerId })
    .from(jobs)
    .where(
      and(
        isNull(jobs.deletedAt),
        inArray(jobs.status, ['draft', 'active']),
        inArray(jobs.customerId, keys),
      ),
    )
  const openOf = grouped(
    open,
    (row) => row.customerId,
    () => 1,
  )

  const contracts = await tx
    .select()
    .from(maintenanceContracts)
    .where(inArray(maintenanceContracts.customerId, keys))
  const runningOf = grouped(
    contracts.filter(
      (contract) =>
        contractStanding(
          {
            startsOn: contract.startsOn as IsoDate,
            termMonths: contract.termMonths,
            renewal: contract.renewal as ContractTerms['renewal'],
            renewalMonths: contract.renewalMonths,
            noticeMonths: contract.noticeMonths,
            endsOn: contract.endsOn as IsoDate | null,
          },
          today,
        ).tone !== 'over',
    ),
    (row) => row.customerId,
    () => 1,
  )

  const keySet = new Set<string>(keys)
  const warranties = (await warrantiesRunningOut(tx)).filter(
    (warranty) => warranty.values.customerId !== null && keySet.has(warranty.values.customerId),
  )
  const warrantiesOf = grouped(
    warranties,
    (row) => row.values.customerId as string,
    (row) => row.namedDueOn as IsoDate,
  )

  // A payment that left a credit the business still owes (#327).
  const { rows: credits } = await tx.execute<{ customer_id: string }>(sql`
    select p.customer_id
      from payments p
     where p.customer_id = any(${keyList}) and p.reversed_at is null
       and p.amount_cents > coalesce(
         (select sum(case when a.kind = 'release' then -a.amount_cents else a.amount_cents end)
            from payment_allocations a where a.payment_id = p.id), 0)`)
  const creditsOf = grouped(
    credits,
    (row) => row.customer_id,
    () => 1,
  )

  // A refund that stayed when the cash book reversed its payment, which no
  // credit covers yet (#1318): the customer owes it.
  const { rows: claims } = await tx.execute<{ customer_id: string }>(sql`
    select p.customer_id
      from payments p
     where p.customer_id = any(${keyList}) and p.refunds_kept
       and coalesce((select sum(a.amount_cents) from payment_allocations a
                      where a.payment_id = p.id and a.kind = 'refund'), 0)
         > coalesce((select sum(a.amount_cents) from payment_allocations a
                       join payments q on q.id = a.payment_id
                      where a.claim_payment_id = p.id and a.kind = 'claim' and q.reversed_at is null), 0)`)
  const claimsOf = grouped(
    claims,
    (row) => row.customer_id,
    () => 1,
  )

  // Cash a technician noted at a job of it and the office has not taken (#336).
  const { rows: noted } = await tx.execute<{ customer_id: string }>(sql`
    select j.customer_id
      from cash_notes n join jobs j on j.id = n.job_id
     where j.customer_id = any(${keyList}) and n.deleted_at is null and n.taken_at is null`)
  const notedOf = grouped(
    noted,
    (row) => row.customer_id,
    () => 1,
  )

  const { rows: contacts } = await tx.execute<{ id: string; last_contact_on: string }>(sql`
    select c.id, greatest(
      (c.created_at at time zone 'Europe/Berlin')::date,
      (select max((m.happened_at at time zone 'Europe/Berlin')::date) from communications m
        where m.customer_id = c.id),
      (select max(d.document_date) from documents d where d.customer_id = c.id and d.deleted_at is null),
      (select max((greatest(j.created_at, coalesce(j.closed_at, j.created_at)) at time zone 'Europe/Berlin')::date)
         from jobs j where j.customer_id = c.id and j.deleted_at is null),
      (select max((a.ends_at at time zone 'Europe/Berlin')::date)
         from appointments a join jobs j on j.id = a.job_id
        where j.customer_id = c.id and a.deleted_at is null and a.ends_at <= now()),
      (select max(p.last_contact_on) from prospects p where p.customer_id = c.id),
      (select max(p.received_on) from payments p
        where p.customer_id = c.id and p.reversed_at is null),
      (select max(a.allocated_on) from payment_allocations a join payments p on p.id = a.payment_id
        where p.customer_id = c.id and (p.reversed_at is null or p.refunds_kept) and a.kind = 'refund'),
      (select max(e."on") from cash_entries e
        where e.customer_id = c.id
          and not exists (select 1 from cash_entries r where r.reverses_id = e.id))
    )::text as last_contact_on
      from customers c
     where c.id = any(${keyList})`)
  const lastContactOf = new Map(contacts.map((row) => [row.id, row.last_contact_on as IsoDate]))

  const requests = await tx
    .select({
      id: erasureRequests.id,
      customerId: erasureRequests.customerId,
      receivedOn: erasureRequests.receivedOn,
      status: erasureRequests.status,
    })
    .from(erasureRequests)
    .where(and(ne(erasureRequests.status, 'erased'), inArray(erasureRequests.customerId, keys)))
  const requestOf = new Map(requests.map((row) => [row.customerId as string, row]))

  return new Map(
    people.map((person) => {
      const request = requestOf.get(person.id)

      return [
        person.id,
        {
          customerId: person.id,
          kind: person.kind,
          name: person.name,
          holds: customerHolds(
            {
              documents: papersOf.get(person.id) ?? [],
              warrantiesEndOn: warrantiesOf.get(person.id) ?? [],
              openJobs: openOf.get(person.id)?.length ?? 0,
              runningContracts: runningOf.get(person.id)?.length ?? 0,
              openCredits: creditsOf.get(person.id)?.length ?? 0,
              cashWithTechnician: notedOf.get(person.id)?.length ?? 0,
              openClaims: claimsOf.get(person.id)?.length ?? 0,
            },
            today,
            shippedRules,
          ),
          lastContactOn: lastContactOf.get(person.id) ?? today,
          request:
            request === undefined
              ? null
              : {
                  id: request.id,
                  receivedOn: request.receivedOn as IsoDate,
                  status: request.status as RunningRequest['status'],
                },
        },
      ]
    }),
  )
}

/** The keys of a table a deletion touched, for the change log to black out. */
export interface Touched {
  readonly table: string
  readonly ids: readonly string[]
}

async function ids(tx: TenantTransaction, query: ReturnType<typeof sql>): Promise<string[]> {
  const { rows } = await tx.execute<{ id: string }>(query)

  return rows.map((row) => row.id)
}

/**
 * The rows of a table that are gone, by what the change log says they hung on:
 * just now with the deletion, or removed by hand before. Those have no row any
 * more, and what they said of the customer stands in the log. Any entry tells
 * what a row hung on, for that never changes: whoever leads may have blacked
 * out the one of its removal (GHSA-j5j6-vv34-2hwf).
 */
function goneFrom(
  table: 'dunning_holds' | 'maintenance_contracts' | 'offer_declines',
  field: 'customer_id' | 'document_id' | 'quote_id',
  of: ReturnType<typeof sql>,
): ReturnType<typeof sql> {
  return sql`select distinct tie.record_id as id from audit_entries tie
     where tie.table_name = ${table} and tie.field = ${field}
       and coalesce(tie.new_value, tie.old_value)::uuid in ${of}
       and exists (select 1 from audit_entries gone
                    where gone.table_name = tie.table_name and gone.record_id = tie.record_id
                      and gone.operation = 'delete')`
}

/**
 * Empties a customer and what hangs on it (#845), in the transaction that
 * wrote its line of the protocol, which is what opens the locks
 * (`customer_erasing`, migration 0130). What travels to the devices is
 * emptied and marked as deleted, never removed, so that every device learns
 * of it (ADR 0005); what stays on the server goes. The site, its
 * installations, their protocols and defects stay without anything of the
 * customer until #848; the jobs stay as empty rows, since the times of the
 * staff point at them (#846).
 *
 * Returns the keys of every row it touched, by table.
 */
export async function emptyCustomer(
  tx: TenantTransaction,
  customerId: CustomerId,
): Promise<Touched[]> {
  const k = sql`${customerId}::uuid`
  const jobsOf = sql`(select id from jobs where customer_id = ${k})`
  const documentsOf = sql`(select id from documents where customer_id = ${k})`
  const sitesOf = sql`(select id from sites where customer_id = ${k})`
  const appointmentsOf = sql`(select id from appointments where job_id in ${jobsOf})`
  const deadlinesOf = sql`(select id from deadlines
    where customer_id = ${k} or job_id in ${jobsOf} or document_id in ${documentsOf})`
  const tasksOf = sql`(select id from tasks
    where customer_id = ${k} or job_id in ${jobsOf} or site_id in ${sitesOf})`
  const touched: Touched[] = []
  const take = async (table: string, query: ReturnType<typeof sql>) => {
    touched.push({ table, ids: await ids(tx, query) })
  }

  // The outbox belongs to the foundation. Its mails about the customer are
  // emptied once for the whole confirmation, by what each was about when it
  // was written (`emptyMails`, opengewerk#1215).

  // What stays on the server goes.
  // A payment that booked into the journal stays with its bookings, which are
  // never removed and name no customer (#327); so do the two sides of a claim
  // covered (#1318), or it would stand open again, and one the bank has a
  // transaction for (#333), which would stand open with the name it came with.
  // The others go.
  const unbookedPaymentsOf = sql`(select p.id from payments p where p.customer_id = ${k}
    and not exists (select 1 from journal_entries j where j.payment_id = p.id)
    and not exists (select 1 from payment_allocations a
                     where a.kind = 'claim' and (a.payment_id = p.id or a.claim_payment_id = p.id))
    and not exists (select 1 from bank_links b
                     where b.payment_id = p.id
                        or b.allocation_id in (select a.id from payment_allocations a where a.payment_id = p.id)))`
  // Its transactions stay with their statement, and the bank tells nothing of them any more
  // (#333): nor does the change log. Once put to it, one is somebody else's only where the
  // link counts no more and all of it is booked for others. What is still open is told by the
  // page until somebody books it, on an account perhaps, and by the log not even then.
  await take(
    'bank_transactions',
    sql`select id from bank_transactions
         where exists (select 1 from bank_links l
                        where l.transaction_id = bank_transactions.id and ${customerOfLink} = ${k}
                          and (${counts} or ${centsOfSomebody} <> bank_transactions.amount_cents))`,
  )
  await take(
    'payment_allocations',
    sql`delete from payment_allocations where payment_id in ${unbookedPaymentsOf} returning id`,
  )
  await take('payments', sql`delete from payments where id in ${unbookedPaymentsOf} returning id`)
  // The Mahnwesen of the customer (#328): what a reminder said, why an invoice
  // was held back, and how he was dunned. The reminders stay as documents,
  // emptied like the others below; their bookings name no customer.
  await take(
    'dunning_notice_invoices',
    sql`delete from dunning_notice_invoices
     where document_id in ${documentsOf} or invoice_id in ${documentsOf} returning id`,
  )
  await take(
    'dunning_notices',
    sql`delete from dunning_notices where document_id in ${documentsOf} returning id`,
  )
  // Also a hold lifted before, with its reason (`goneFrom`).
  await tx.execute(sql`delete from dunning_holds where document_id in ${documentsOf}`)
  await take('dunning_holds', goneFrom('dunning_holds', 'document_id', documentsOf))
  await take(
    'customer_dunning',
    sql`delete from customer_dunning where customer_id = ${k} returning id`,
  )
  // Also why an offer was declined that the customer wanted after all.
  await tx.execute(sql`delete from offer_declines where document_id in ${documentsOf}`)
  await take('offer_declines', goneFrom('offer_declines', 'document_id', documentsOf))
  await take(
    'document_instruction_choices',
    sql`delete from document_instruction_choices where document_id in ${documentsOf} returning id`,
  )
  // What was asked about a document of the customer and answered (#326). Held
  // first, as an answer holds its question: one that is on its way waits, and
  // finds the question gone.
  await tx.execute(
    sql`select id from inquiries where document_id in ${documentsOf} order by id for update`,
  )
  await take(
    'inquiry_answers',
    sql`delete from inquiry_answers where inquiry_id in
          (select id from inquiries where document_id in ${documentsOf}) returning id`,
  )
  await take(
    'inquiries',
    sql`delete from inquiries where document_id in ${documentsOf} returning id`,
  )
  await take(
    'document_snapshots',
    sql`delete from document_snapshots where document_id in ${documentsOf} returning id`,
  )
  // The file of each goes with it (`document_file_takes_its_file`).
  await take(
    'document_files',
    sql`delete from document_files where document_id in ${documentsOf} returning id`,
  )
  await take(
    'communications',
    sql`delete from communications where customer_id = ${k} returning id`,
  )
  await take('prospects', sql`delete from prospects where customer_id = ${k} returning id`)

  // The files of the customer and its jobs go for good (#712), also where they
  // hang on a site, an installation or an appliance as well: a file added
  // there names the customer too. A file at those alone stays with them, and
  // a protocol that showed a photo that goes says where it lay (#817).
  const { rows: files } = await tx.execute<{ id: string }>(sql`
    select id from attachments where customer_id = ${k} or job_id in ${jobsOf}`)
  const fileIds = files.map((row) => row.id)

  if (fileIds.length > 0) {
    const fileList = sql`array[${sql.join(
      fileIds.map((id) => sql`${id}`),
      sql`, `,
    )}]::uuid[]`

    await take(
      'attachment_versions',
      sql`select id from attachment_versions where attachment_id = any(${fileList})`,
    )

    for (const id of fileIds) {
      await tx.execute(sql`select purge_attachment(${id}::uuid, 'Gelöscht')`)
    }

    touched.push({ table: 'attachments', ids: fileIds })
  }

  // What travels is emptied and marked.
  await take(
    'document_sources',
    sql`update document_sources set deleted_at = coalesce(deleted_at, now())
     where document_id in ${documentsOf} returning id`,
  )
  // A signature keeps a path; a single point draws nothing.
  await take(
    'document_signatures',
    sql`update document_signatures
       set signer_name = 'Gelöscht', path = 'M0,0', device_info = null, deleted_at = coalesce(deleted_at, now())
     where document_id in ${documentsOf} returning id`,
  )
  await take(
    'document_lines',
    sql`update document_lines set designation = 'Gelöscht', description = null,
           deleted_at = coalesce(deleted_at, now())
     where document_id in ${documentsOf} returning id`,
  )
  await take(
    'documents',
    sql`update documents set subject = null, intro_text = null, closing_text = null, field_values = null,
           deleted_at = coalesce(deleted_at, now())
     where customer_id = ${k} returning id`,
  )
  await take(
    'job_notes',
    sql`update job_notes set text = 'Gelöscht', deleted_at = coalesce(deleted_at, now())
     where job_id in ${jobsOf} returning id`,
  )
  await take(
    'early_start_requests',
    sql`update early_start_requests
       set signer_name = 'Gelöscht', path = 'M0,0', device_info = null, deleted_at = coalesce(deleted_at, now())
     where job_id in ${jobsOf} returning id`,
  )
  await take(
    'appointment_people',
    sql`update appointment_people set deleted_at = coalesce(deleted_at, now())
     where appointment_id in ${appointmentsOf} returning id`,
  )
  await take(
    'appointments',
    sql`update appointments set note = null, deleted_at = coalesce(deleted_at, now())
     where job_id in ${jobsOf} returning id`,
  )
  await take(
    'tasks',
    sql`update tasks set title = 'Gelöscht', notes = null, deleted_at = coalesce(deleted_at, now())
     where id in ${tasksOf} returning id`,
  )
  await take(
    'deadlines',
    sql`update deadlines set source_label = 'Gelöscht' where id in ${deadlinesOf} returning id`,
  )
  await take(
    'maintenance_contracts',
    sql`update maintenance_contracts set designation = 'Gelöscht', services = null
     where customer_id = ${k} returning id`,
  )
  // A contract without a job or an invoice may have been removed by hand. The
  // offer it came from tells whose it was as well.
  await take(
    'maintenance_contracts',
    sql`${goneFrom('maintenance_contracts', 'customer_id', sql`(${k})`)}
        union ${goneFrom('maintenance_contracts', 'quote_id', documentsOf)}`,
  )
  // The ways into its sites go with the customer, with their sealed values.
  const accesses = await ids(
    tx,
    sql`update site_accesses set designation = 'Gelöscht', hint = null, deleted_at = coalesce(deleted_at, now())
     where site_id in ${sitesOf} returning id`,
  )
  touched.push({ table: 'site_accesses', ids: accesses })

  if (accesses.length > 0) {
    await tx.execute(
      sql`delete from secrets where record_id = any(array[${sql.join(
        accesses.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[])`,
    )
  }

  await take(
    'contacts',
    sql`update contacts set given_name = null, family_name = 'Gelöscht', role = null, email = null,
           phone = null, mobile = null, deleted_at = coalesce(deleted_at, now())
     where customer_id = ${k} or site_id in ${sitesOf} returning id`,
  )
  await take('sites', sql`update sites set notes = null where customer_id = ${k} returning id`)
  await take(
    'customer_tags',
    sql`update customer_tags set deleted_at = coalesce(deleted_at, now())
     where customer_id = ${k} returning id`,
  )
  await take(
    'jobs',
    sql`update jobs set designation = 'Gelöschter Auftrag', description = null,
           deleted_at = coalesce(deleted_at, now())
     where customer_id = ${k} returning id`,
  )
  await take(
    'customers',
    sql`update customers set name = 'Gelöschter Kunde', email = null, phone = null, street = null,
           house_number = null, postal_code = null, city = null, vat_id = null, buyer_reference = null,
           tax_exemption_certificate_number = null, tax_exemption_valid_until = null, notes = null,
           reminder_ground = null, reminder_ground_on = null, objection_notice_address = null, source = null,
           deleted_at = coalesce(deleted_at, now())
     where id = ${k} returning id`,
  )

  return touched.filter((entry) => entry.ids.length > 0)
}

/** The most entries blacked out in one statement. */
export const redactedAtOnce = 500

/** What a deletion of a customer or a site leaves, though it names a job of them. */
const staysWithTheBusiness = ['cash_notes', 'job_assignments', 'stock_movements', 'time_entries']
/** What a deletion of a customer leaves and that of the site takes. */
const staysWithTheSite = ['defects', 'form_records']

/**
 * Empties the conflicts of the sync about the rows a deletion touched
 * (GHSA-6c73-4mm5-wv3m): a conflict keeps what a device wanted to write, what
 * it had seen and what the server had, which are values of those rows as well.
 * It stays, open or resolved, as a device gets one about a record it may not
 * see: without fields and values. The entity of a conflict is the name of its
 * table.
 *
 * A record the server refused to create has no row a deletion could touch, and
 * what the device wanted to write names the customer's job all the same
 * (GHSA-9fqg-2836-72wm). So the conflicts go that name a record that went, and
 * after them those that name a record which never came to be and whose conflict
 * went: the version of a photo names the photo, and only that names the job. A
 * field that names a record ends in `Id`; a text somebody wrote names nothing.
 * A site stands on after its customer and counts with its own deletion alone.
 *
 * Only where the deletion takes a record of the kind: the working time of the
 * staff stays after the customer it was for, whether the server took it or
 * not (`emptyRefusedTimes` takes it with its year), and a defect or a protocol
 * stays until its site goes, which a job of it tells as well; one that hangs on
 * nothing but a record that never came to be goes with that. A conflict that
 * comes later asks `conflict_of_an_erasure` the same.
 */
async function emptyConflicts(
  tx: TenantTransaction,
  touched: readonly Touched[],
  reason: string,
): Promise<void> {
  for (const { table, ids: recordIds } of touched) {
    for (let start = 0; start < recordIds.length; start += redactedAtOnce) {
      await tx
        .update(syncConflicts)
        .set({ fields: [], wanted: {}, seen: {}, found: {}, updatedAt: new Date() })
        .where(
          and(
            eq(syncConflicts.entity, table),
            inArray(
              syncConflicts.recordId,
              recordIds.slice(start, start + redactedAtOnce) as string[],
            ),
          ),
        )
    }
  }

  const ofCustomer = reason === erasureKindWords.customer.reason
  const ofSite = reason === erasureKindWords.site.reason
  const named = touched.filter(({ table }) => table !== 'sites' || ofSite)
  const staying = ofCustomer || ofSite ? staysWithTheBusiness : []
  const names = (keys: readonly string[]) =>
    sql`exists (select 1 from jsonb_each_text(c.wanted) as v
                 where v.key like '%Id' and v.value = any(${sql.param(keys)}::text[]))`
  // The jobs at a site stay when it goes, and tell where a defect or a protocol was.
  const jobsThere: string[] = []

  if (ofSite) {
    const sites = named.filter(({ table }) => table === 'sites').flatMap((entry) => entry.ids)
    const { rows } = await tx.execute<{ id: string }>(
      sql`select id from jobs where site_id = any(${sql.param(sites)}::uuid[])`,
    )

    jobsThere.push(...rows.map((row) => row.id))
  }

  let gone = named.flatMap(({ ids: recordIds }) => recordIds as readonly string[])
  let first = true

  while (gone.length > 0) {
    // One there is, or at an installation or an appliance there is, goes with that site;
    // what hangs on nothing but a record that never came to be goes with that.
    const atTheSite = first
      ? ofCustomer
        ? sql`false`
        : sql`${names(gone)} or ${names(jobsThere)}`
      : sql`${names(gone)}
            and not exists (select 1 from audit_entries e
                             where e.table_name = c.entity and e.record_id = c.record_id)
            and not exists (
              select 1 from jsonb_each_text(c.wanted) as at
                join audit_entries e on e.record_id::text = at.value
               where at.key in ('installationId', 'applianceId')
                 and e.table_name in ('installations', 'appliances'))`
    const { rows } = await tx.execute<{ record_id: string; never_was: boolean }>(sql`
      update sync_conflicts c
         set fields = '{}', wanted = '{}', seen = '{}', found = '{}', updated_at = now()
       where c.entity <> all(${sql.param(staying)}::text[])
         and case when c.entity = any(${sql.param(staysWithTheSite)}::text[])
                  then ${atTheSite} else ${names(gone)} end
      returning c.record_id, not exists (select 1 from audit_entries e
                                          where e.table_name = c.entity and e.record_id = c.record_id) as never_was`)

    // Emptied, a conflict names nothing any more, so this comes to an end.
    gone = rows.filter((row) => row.never_was).map((row) => row.record_id)
    first = false
  }
}

/**
 * Blacks out every value the change log holds of the rows a deletion
 * touched (ADR 0013), with the reason of its kind; `redactRecord` for many
 * records at once. Returns how many values it blacked out.
 *
 * The conflicts of the sync about those rows are emptied with it
 * (`emptyConflicts`): every deletion under the concept of rows that travel
 * passes through here, those of customers, sites and the staff. Leads go
 * through `redactRecord`; they do not travel and have no conflicts.
 */
export async function redactRecords(
  tx: TenantTransaction,
  input: {
    readonly tenantId: TenantId
    readonly userId: string
    readonly touched: readonly Touched[]
    readonly reason: string
  },
): Promise<number> {
  let count = 0

  await emptyConflicts(tx, input.touched, input.reason)

  for (const { table, ids: recordIds } of input.touched) {
    for (let start = 0; start < recordIds.length; start += redactedAtOnce) {
      const slice = recordIds.slice(start, start + redactedAtOnce)
      const entries = await tx
        .select({
          id: auditEntries.id,
          old: sql<boolean>`${auditEntries.oldValue} is not null`,
          new: sql<boolean>`${auditEntries.newValue} is not null`,
        })
        .from(auditEntries)
        .where(and(eq(auditEntries.tableName, table), inArray(auditEntries.recordId, slice)))
      const sides = entries.flatMap((entry) => [
        ...(entry.old ? [{ entryId: entry.id, side: 'old' as const }] : []),
        ...(entry.new ? [{ entryId: entry.id, side: 'new' as const }] : []),
      ])

      for (let at = 0; at < sides.length; at += redactedAtOnce) {
        await tx.insert(auditRedactions).values(
          sides.slice(at, at + redactedAtOnce).map((side) => ({
            tenantId: input.tenantId,
            entryId: side.entryId,
            side: side.side,
            reason: input.reason,
            redactedBy: input.userId,
          })),
        )
      }

      count += sides.length
    }
  }

  return count
}

/**
 * Answers an open request by restricting its customer (Art. 18 DSGVO): the
 * database lets only whoever leads do it, and only from open. Whether the
 * customer may be restricted rather than deleted is the caller's to ask.
 */
export async function restrictCustomer(tx: TenantTransaction, requestId: string): Promise<boolean> {
  const updated = await tx
    .update(erasureRequests)
    .set({ status: 'restricted', restrictedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(erasureRequests.id, requestId as never), eq(erasureRequests.status, 'open')))
    .returning({ id: erasureRequests.id })

  if (updated.length > 0) {
    await answerRequestTask(tx, requestId)
  }

  return updated.length > 0
}

/**
 * The task "Löschanfrage beantworten" of a request, done with its answer. It
 * hangs on no customer (GHSA-pp52-55hm-2pv7), so neither the deletion of the
 * customer nor his restriction takes it along any more, and its deadline
 * only drops.
 */
export async function answerRequestTask(tx: TenantTransaction, requestId: string): Promise<void> {
  await tx.execute(sql`
    update tasks set status = 'done'
     where status = 'open'
       and id in (select task_id from deadlines
                   where kind = 'privacy.erasure_request' and source_id = ${requestId})`)
}

/** The customers restricted today, by key, for the pull and the mails to leave out. */
export async function restrictedCustomers(tx: TenantTransaction): Promise<string[]> {
  const rows = await tx
    .select({ customerId: erasureRequests.customerId })
    .from(erasureRequests)
    .where(eq(erasureRequests.status, 'restricted'))
    .orderBy(erasureRequests.customerId)

  return rows.map((row) => row.customerId)
}

/** The SQL that holds a customer's key to those not restricted, for a mail or a list. */
export function notRestricted(customerId: ReturnType<typeof sql> | typeof customers.id) {
  return sql`not exists (select 1 from erasure_requests r
    where r.customer_id = ${customerId} and r.status = 'restricted')`
}

/**
 * The SQL that holds a customer's key to those the lists show (#1291): neither
 * restricted nor marked deleted. Both go from a line that named them, or the
 * one that goes alone would tell whoever wrote the line of a request.
 */
export function inTheLists(customerId: ReturnType<typeof sql> | typeof customers.id) {
  return sql`(exists (select 1 from customers c where c.id = ${customerId} and c.deleted_at is null)
    and ${notRestricted(customerId)})`
}

/**
 * Whether a customer is restricted on a request for deletion (#845, Art. 18
 * DSGVO): asked by every way a mail to a customer goes, which then sends
 * none.
 */
export async function customerRestricted(
  tx: TenantTransaction,
  customerId: string,
): Promise<boolean> {
  const [found] = await tx
    .select({ id: erasureRequests.id })
    .from(erasureRequests)
    .where(
      and(
        eq(erasureRequests.customerId, customerId as CustomerId),
        eq(erasureRequests.status, 'restricted'),
      ),
    )
    .limit(1)

  return found !== undefined
}

/**
 * What keeps a text of the books from naming a customer (#1291), as a
 * sentence, or null. Holds him for the rest of the transaction, shared:
 * erasing, restricting or marking him deleted at the same moment waits for the
 * line, or the line waits and finds him gone or restricted. Marking him
 * deleted changes no key, so a key share would let it pass.
 */
export async function namedCustomerProblem(
  tx: TenantTransaction,
  customerId: unknown,
): Promise<string | null> {
  const [customer] =
    typeof customerId === 'string' && isUuid(customerId)
      ? await tx
          .select({ deletedAt: customers.deletedAt })
          .from(customers)
          .where(eq(customers.id, customerId as CustomerId))
          .for('share')
      : []

  // Restricted on a request for deletion (Art. 18 DSGVO), nothing new is
  // written down about him. In the words for one that is not there, or whoever
  // books would learn here that he asked for it.
  const gone =
    !customer || customer.deletedAt !== null || (await customerRestricted(tx, customerId as string))

  return gone ? 'Diesen Kunden gibt es nicht.' : null
}

/**
 * Whether a customer was erased (#845, #317), on request or under the deletion
 * concept: nothing is written to him, whoever asks, unlike a customer only
 * deleted (`customerDeleted`). Read after the write locks of the business, it
 * includes an erasure that ran meanwhile (GHSA-rwx6-q8x4-7q47).
 */
export async function customerErased(tx: TenantTransaction, customerId: string): Promise<boolean> {
  const [found] = await tx
    .select({ id: erasures.id })
    .from(erasures)
    .where(and(eq(erasures.kind, 'customer'), eq(erasures.recordId, customerId)))
    .limit(1)

  return found !== undefined
}

/** What the office reads when a mail it sent by hand went to a customer erased meanwhile. */
export const erasedCustomerRefusal = 'Der Kunde wurde gelöscht. An ihn geht keine E-Mail mehr.'

/** What the office reads when a mail it sent by hand went to a customer restricted. */
export const restrictedCustomerRefusal =
  'Der Kunde ist auf einen Antrag auf Löschung eingeschränkt. Solange geht an ihn keine E-Mail.'

/**
 * Why a mail the office sent by hand was not written: its customer was erased
 * or restricted by the time it was to be written. Null when neither holds, and
 * the route names a reason of its own.
 */
export async function whyNoMailTo(
  tx: TenantTransaction,
  customerId: string,
): Promise<string | null> {
  if (await customerErased(tx, customerId)) {
    return erasedCustomerRefusal
  }

  if (await customerRestricted(tx, customerId)) {
    return restrictedCustomerRefusal
  }

  return null
}

/**
 * Whether a customer is deleted (#1065). What the business writes to a
 * customer by itself, a confirmation, a recurring invoice, a signed report,
 * is not written to one. What the office sends by hand is not asked here.
 */
export async function customerDeleted(tx: TenantTransaction, customerId: string): Promise<boolean> {
  const [found] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.id, customerId as CustomerId), isNotNull(customers.deletedAt)))
    .limit(1)

  return found !== undefined
}
