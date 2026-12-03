import {
  type Identity,
  isAllowed,
  isJobProgress,
  longestFormValues,
  type Operation,
  type OperationKind,
  type Permission,
  type SiteAccessId,
  type TenantId,
} from '@opengewerk/domain'
import {
  type ChangedRows,
  type SecretKey,
  type SyncRoutes,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm'

import {
  accessesOfOpenJobs,
  articlesNarrowedTo,
  articlesOnDevices,
  stockNarrowedTo,
  vehiclesOnDevices,
  deviceScope,
  narrowedTo,
  narrowedWith,
  narrowedWithErasedYears,
  restrictedOnDevices,
  restrictedOut,
  staffYearsErased,
  scopedEntities,
  sitesWithOpenJobs,
} from '../database/device-scope.js'
import { formRecordsNarrowedBy, readableFormRecords } from '../database/form-record-rights.js'
import {
  siteAccessDeliveries,
  contacts,
  siteAccesses,
  siteAccessReveals,
  timeEntries,
} from '../database/schema/index.js'
import { sync } from '../database/sync.js'
import { readAccessValues } from '../secrets/site-access.js'
import { answerFor } from './database-errors.js'

// The routes a device syncs through are the foundation's (ADR 0010): reading
// an outbox, refusing one over an operation and naming it, the pull and the
// conflicts. What this application hands them is in here: the right each
// operation asks for, its words for a refusal of the database, and what the
// device of somebody holds, with the values only it puts into an answer.

/** Whether an operation sets a field to a value, as a create sets every field it has. */
function setsField(patches: Operation['patches'], field: string): boolean {
  return patches.some((patch) => patch.field === field && patch.to !== null && patch.to !== '')
}

/**
 * The right the ordinary routes ask to read an entity, for the entities a
 * device holds of a subject. A pull asked for `sync.read` alone, so a role
 * a business put together with the sync and without, say, `document.read`
 * was handed the documents the document routes refuse it. Whoever lacks the
 * right gets none of the rows, and the answer names the entity as narrowed to
 * none, so that a device that held them drops them.
 *
 * The contacts are not here either: those of a supplier are read with the
 * right on the suppliers, the others with the one on the customers, as at
 * their routes (opengewerk#883), row by row (`contactsOf` in the scope).
 *
 * Not here: the working time, which everybody holds of their own (`time.read`
 * decides over the others below), the reveals of a code, which are each
 * person's own, the stores with their stock, which every device holds for the
 * vehicles (#298), and the forms and tags a site fills in and shows.
 */
export const readRights: Readonly<Record<string, Permission>> = {
  customers: 'customer.read',
  customer_tags: 'customer.read',
  suppliers: 'supplier.read',
  sites: 'site.read',
  site_tags: 'site.read',
  site_accesses: 'site.read',
  installations: 'installation.read',
  appliances: 'installation.read',
  distribution_boards: 'installation.read',
  board_sections: 'installation.read',
  circuits: 'installation.read',
  equipment: 'installation.read',
  inverters: 'installation.read',
  pv_strings: 'installation.read',
  pv_modules: 'installation.read',
  installation_labels: 'installation.read',
  form_records: 'installation.read',
  jobs: 'job.read',
  job_notes: 'job.read',
  defects: 'job.read',
  defect_steps: 'job.read',
  early_start_requests: 'job.read',
  job_assignments: 'job.read',
  on_call_shifts: 'job.read',
  appointments: 'job.read',
  appointment_people: 'job.read',
  documents: 'document.read',
  document_lines: 'document.read',
  document_signatures: 'document.read',
  document_sources: 'document.read',
  tasks: 'task.read',
  attachments: 'attachment.read',
  attachment_versions: 'attachment.read',
  articles: 'article.read',
  article_prices: 'article.read',
}

/**
 * What an operation needs beyond the right to sync at all.
 *
 * Sending a queue is a different way in, not a different thing to do. A
 * technician who may not change a customer online may not change one through
 * an outbox either, and the check belongs here rather than in the merge, which
 * knows nothing about who is asking. That runs both ways: creating a customer
 * asks for the same right here as the route does, which is why this looks at
 * what the operation does and not only at what it touches.
 *
 * The customer is the only subject where the two differ. A contact counts as
 * part of it: writing down who opened the door is the same act as writing down
 * whose door it was.
 *
 * The job is the one subject where the fields decide (#128). Finishing a job
 * is what a technician does on site, and asks for `job.progress`; a change
 * that also says who the job is for, where it is, what it is called or what is
 * to be done asks for `job.write`, however small the rest of it is. Writing
 * down what happened is a note of its own (#220) and asks for `job.progress`
 * as well.
 * The operation is asked for the narrowest right that covers it, and whoever
 * holds `job.write` holds `job.progress` as well.
 */

export function permissionFor(
  entity: string,
  kind: OperationKind,
  patches: Operation['patches'] = [],
): Permission | null {
  // A contact of a supplier is the supplier's (#296), which a technician, who
  // may add a customer's contact on site, may not keep. Creating one names the
  // supplier and asks `supplier.write` alone. A change to a contact goes to
  // the routes (`change: 'never'`), which keep the people of a supplier with
  // that right as well, in place of `customer.write` (`keptBy`, opengewerk#884).
  if (entity === 'contacts' && kind === 'create' && setsField(patches, 'supplierId')) {
    return 'supplier.write'
  }

  if ((entity === 'customers' || entity === 'contacts') && kind === 'create') {
    return 'customer.create'
  }

  if (entity === 'jobs' && kind === 'update' && isJobProgress(patches)) {
    return 'job.progress'
  }

  // A service call taken on call (#293): the narrow right of whoever is on
  // call. The sync asks besides whether a time of that person's plan covers
  // its moment (`onCall` in `database/sync.ts`); whoever holds `job.write`
  // holds this one too and makes any job at any time.
  if (
    entity === 'jobs' &&
    kind === 'create' &&
    patches.some((patch) => patch.field === 'kind' && patch.to === 'service')
  ) {
    return 'job.on_call'
  }

  // What happened on site (#220), which is the progress of the job and not
  // what the job is: the technician on it writes it.
  if (entity === 'job_notes' && kind === 'create') {
    return 'job.progress'
  }

  // A defect and its steps (#311) are what turned up on site and what became
  // of it: the technician on the job records them, like a note. Correcting or
  // removing a defect asks for the right on the job itself, below.
  if ((entity === 'defects' || entity === 'defect_steps') && kind === 'create') {
    return 'job.progress'
  }

  // The request for an early start a consumer signs at the door (#292) is
  // signed with the technician on the job, before the work, like a note.
  if (entity === 'early_start_requests' && kind === 'create') {
    return 'job.progress'
  }

  const subject: Record<string, Permission> = {
    customers: 'customer.write',
    contacts: 'customer.write',
    suppliers: 'supplier.write',
    // Kept at the routes of the office (#296); the policy refuses every write
    // from a device, and this names the right that keeps them.
    articles: 'article.write',
    article_prices: 'article.write',
    // Booked at the routes of the office and by the server (#298); the
    // policy refuses every write from a device.
    stores: 'stock.write',
    store_articles: 'stock.write',
    stock_movements: 'stock.write',
    sites: 'site.write',
    installations: 'installation.write',
    // The register of appliances is part of the record of a site's installations (#303).
    appliances: 'installation.write',
    distribution_boards: 'installation.write',
    board_sections: 'installation.write',
    circuits: 'installation.write',
    equipment: 'installation.write',
    inverters: 'installation.write',
    pv_strings: 'installation.write',
    pv_modules: 'installation.write',
    // The labels of an installation (#308) are made and blocked at its
    // routes; the policy refuses every write from a device.
    installation_labels: 'installation.write',
    jobs: 'job.write',
    documents: 'document.write',
    // A position is not a subject of its own. Whoever may write the document
    // may write its lines, and whoever may not, may not: a technician filling
    // in a report on site is doing one thing, not two.
    document_lines: 'document.write',
    // The same for a signature. The technician who wrote the report is the
    // one who hands the device to the customer.
    document_signatures: 'document.write',
    // No device writes the sources of a collective invoice (#135); the policy
    // answers any attempt with `online_only`. Named here so that the answer
    // is that conflict about the one operation and not a refused transmission.
    document_sources: 'document.write',
    // The same for who is on a job (#140), which the office sets at a route.
    job_assignments: 'job.write',
    // And for the appointments of the planning board and who goes to them
    // (#290), made at the routes of the office.
    appointments: 'job.write',
    appointment_people: 'job.write',
    // The ways into a site (#286), kept at the routes of the site, which ask
    // for `site.access`; the policy refuses every write from a device, and
    // this names the right to change the site they belong to. A showing is
    // written by the device that showed a value, and every device that holds
    // one writes through the sync: no right beyond that, and the person comes
    // from the request.
    site_accesses: 'site.write',
    site_access_reveals: 'sync.write',
    // And for the tags (#314): made and put on at the routes of the office.
    tags: 'customer.write',
    customer_tags: 'customer.write',
    site_tags: 'site.write',
    // A note is never changed (#220); a change sent anyway asks for the
    // right on the job itself, and the policy answers it `online_only`.
    job_notes: 'job.write',
    // A defect is corrected or removed in the office (#311); a step is never
    // changed, and the policy answers a change sent anyway `online_only`.
    defects: 'job.write',
    defect_steps: 'job.write',
    // A request for an early start is never changed (#292); the policy
    // answers a change sent anyway `online_only`.
    early_start_requests: 'job.write',
    // The on-call plan is kept at its routes (#293); the policy answers a time
    // sent anyway `online_only`.
    on_call_shifts: 'job.write',
    // A test protocol is measured at an installation and belongs to it (#79):
    // whoever may record its structure may record its test.
    form_records: 'installation.write',
    // The fields of the reports are written in the settings (#78), and a
    // device only reads them. The owner, who may write them, gets
    // `online_only` for one sent anyway; anybody else the missing right.
    form_definitions: 'settings.write',
    tasks: 'task.write',
    // A file and its versions are one thing to whoever adds them: taking a
    // photo on site is adding it, and a new version is the same act again.
    attachments: 'attachment.write',
    attachment_versions: 'attachment.write',
    // Everybody's own working time, and nobody else's: the owner of an entry
    // is written by the database from the request.
    time_entries: 'time.write',
  }

  return subject[entity] ?? null
}

/**
 * The rows of the ways into a site with what the device may know of their
 * value (#286): whether there is one and whether it opens, `valueState`, and
 * the value itself for the sites in `valued`, the ones of the open jobs the
 * person whose device asked is assigned to, whatever their role (#447).
 * Nothing else in any answer carries it, and every value handed out is
 * recorded the first time it reaches that device, in `site_access_deliveries`,
 * with the person, the device and when the value was set: what a showing from
 * that device is measured against.
 */
export async function withAccessStates(
  tx: TenantTransaction,
  key: SecretKey,
  tenantId: TenantId,
  changes: readonly ChangedRows[],
  valued: ReadonlySet<string> | null,
  recipient: { readonly userId: string; readonly deviceId: string } | null,
): Promise<readonly ChangedRows[]> {
  const rows = changes.find((change) => change.entity === 'site_accesses')?.rows ?? []
  const live = rows.filter((row) => row['deletedAt'] === null)

  if (live.length === 0) {
    return changes
  }

  const ids = live.map((row) => row['id'] as SiteAccessId)
  const values = await readAccessValues(tx, key, tenantId, ids)
  // When each value was set, read again after the values. The row and the
  // sealed value are two statements: a value set between them came out with
  // the moment of the one before, on the device and in the record of who got
  // which value. Every new value moves the moment, so a moment that is still
  // the one of the row says the value read is the one of the row. Where it
  // moved, the value waits for the next pull, which brings the row anew.
  const setNow = new Map(
    (
      await tx
        .select({ id: siteAccesses.id, valueSetAt: siteAccesses.valueSetAt })
        .from(siteAccesses)
        .where(inArray(siteAccesses.id, ids))
    ).map((row) => [row.id as string, row.valueSetAt?.getTime() ?? null]),
  )

  const delivered: { readonly siteAccessId: SiteAccessId; readonly valueSetAt: Date }[] = []
  const answered = changes.map((change) =>
    change.entity !== 'site_accesses'
      ? change
      : {
          entity: change.entity,
          rows: change.rows.map((row) => {
            if (row['deletedAt'] !== null) {
              return row
            }

            const stored = values.get(row['id'] as SiteAccessId) ?? { state: 'none' as const }

            if (
              recipient &&
              valued?.has(String(row['siteId'])) &&
              stored.state === 'readable' &&
              row['valueSetAt'] !== null &&
              setNow.get(String(row['id'])) ===
                new Date(row['valueSetAt'] as string | Date).getTime()
            ) {
              delivered.push({
                siteAccessId: row['id'] as SiteAccessId,
                valueSetAt: new Date(row['valueSetAt'] as string | Date),
              })

              return { ...row, valueState: stored.state, value: stored.value }
            }

            return { ...row, valueState: stored.state }
          }),
        },
  )

  if (recipient && delivered.length > 0) {
    await tx
      .insert(siteAccessDeliveries)
      .values(
        delivered.map(({ siteAccessId, valueSetAt }) => ({
          tenantId,
          siteAccessId,
          userId: recipient.userId,
          deviceId: recipient.deviceId,
          valueSetAt,
        })),
      )
      .onConflictDoNothing({
        target: [
          siteAccessDeliveries.tenantId,
          siteAccessDeliveries.siteAccessId,
          siteAccessDeliveries.userId,
          siteAccessDeliveries.deviceId,
          siteAccessDeliveries.valueSetAt,
        ],
      })
  }

  return answered
}

/**
 * The routes of the sync of this application, around the key the ways into a
 * site are sealed with (#286). Without one, a row of them goes out without
 * saying whether it has a value.
 */
export function syncRoutes(key: SecretKey | null): SyncRoutes<Identity, Permission> {
  return {
    sync,
    permissionFor,
    answerFor,
    // The values of a form, in a report and on a document, hold more than any
    // other text, as long as their checks let them (#78); every other text a
    // device sends is held to the length of the foundation.
    longerTexts: {
      documents: { fieldValues: longestFormValues },
      form_records: { values: longestFormValues },
    },
    async scope({ tx, identity, query, rowsOnly }) {
      // The working time of the others only for whoever may read it (#76), and
      // only their part of the business for whoever may not hold all of it
      // (#140): the jobs they are on, with what hangs on them.
      const ownTimeOnly = !isAllowed(identity, 'time.read')
      const wholeBusiness = isAllowed(identity, 'job.read.all')
      // The ways into a site (#286): all of them for whoever keeps them, the
      // ones of the sites of their open jobs for a technician. A value comes
      // with a row only when the device asks for it, which the site does and
      // the office does not, so that it opens the door in a cellar without a
      // network, and only for a site of an open job the person is assigned to,
      // whatever their role (#447): the owner who drives out holds the code of
      // their own job, and nobody holds one more than a technician on that job
      // would. Any other value the owner and the office ask the route for, which
      // leaves a trace there. The parameter is the client's to choose, the
      // assignment is not (Greptile on #445).
      // A value goes only to a device the session names, since what it was
      // handed is recorded for that device and a showing is taken only from it.
      const keepsAccess = isAllowed(identity, 'site.access')
      const withValues = query['access'] === 'values' && identity.deviceId !== undefined
      const scope = wholeBusiness ? null : await deviceScope(tx, identity.userId)
      const held = await articlesOnDevices(tx)
      const vehicles = await vehiclesOnDevices(tx)
      // The jobs of the person are asked for this alone where they hold the
      // whole business, and only when the device wants values.
      const own = scope ?? (withValues ? await deviceScope(tx, identity.userId) : null)
      const sites =
        own !== null && (withValues || !keepsAccess) ? await sitesWithOpenJobs(tx, own) : null
      // The customers restricted on a request for deletion stay off every
      // device, with everything that hangs on them (#845): each part of the
      // store of a browser lets go of them at its next exchange, and of a kind
      // narrowed alike in both parts at the exchange of either
      // (opengewerk#907).
      const restricted = await restrictedOnDevices(tx)
      // The years of the staff deleted for good (#846), which a device drops,
      // for what the answer of a pull names alone (`rowsOnly`).
      const erasedYears = rowsOnly === true ? 0 : await staffYearsErased(tx)
      // What the ordinary routes would not let the person read (`readRights`).
      const unreadable = Object.entries(readRights).flatMap(([entity, right]) =>
        isAllowed(identity, right) ? [] : [entity],
      )
      // The protocols kept from the person within their part of the business
      // (GHSA-cf5m-c47g-5jrv), where they may read protocols at all, for the
      // answer of a pull alone.
      const formRecordsKept =
        rowsOnly === true || unreadable.includes('form_records')
          ? null
          : await formRecordsNarrowedBy(
              tx,
              identity,
              and(
                scope ? narrowedTo(scope, 'form_records') : undefined,
                restrictedOut(restricted, 'form_records'),
              ),
            )
      // A contact goes with the right on what it is the contact of, as at
      // its routes: those of the suppliers with `supplier.read`, the others
      // with `customer.read`.
      const customersRead = isAllowed(identity, 'customer.read')
      const suppliersRead = isAllowed(identity, 'supplier.read')
      const contactsOf =
        customersRead && suppliersRead
          ? null
          : customersRead
            ? { only: sql`${contacts.supplierId} is null`, named: 'customers' }
            : suppliersRead
              ? { only: sql`${contacts.supplierId} is not null`, named: 'suppliers' }
              : { only: sql`false`, named: 'none' }
      const narrowFor = (entity: string): SQL | undefined => {
        if (unreadable.includes(entity)) {
          return sql`false`
        }

        if (entity === 'time_entries' && ownTimeOnly) {
          return eq(timeEntries.userId, identity.userId)
        }

        // Who saw which value is for the audit log; a device gets its own.
        if (entity === 'site_access_reveals') {
          return eq(siteAccessReveals.userId, identity.userId)
        }

        // The catalogue does not fit on a device (#296): every device, the
        // office's too, holds the frequent articles and their prices.
        if (entity === 'articles' || entity === 'article_prices') {
          return articlesNarrowedTo(held, entity)
        }

        // The stock of the vehicles, on every device (#298).
        if (entity === 'store_articles' || entity === 'stock_movements') {
          return stockNarrowedTo(vehicles, entity)
        }

        if (entity === 'site_accesses') {
          return keepsAccess ? undefined : scope ? accessesOfOpenJobs(scope) : sql`false`
        }

        const scoped = scope ? narrowedTo(scope, entity) : undefined

        if (entity === 'contacts' && contactsOf) {
          return scoped === undefined ? contactsOf.only : and(scoped, contactsOf.only)
        }

        // A protocol goes as the prints show it (GHSA-cf5m-c47g-5jrv): an
        // acceptance of a job alone only with the right to see jobs, one that
        // names the customer only with the right to see customers. A conflict
        // about one is narrowed alike and comes without its values.
        if (entity === 'form_records') {
          const readable = readableFormRecords(identity)

          return readable === undefined
            ? scoped
            : scoped === undefined
              ? readable
              : and(scoped, readable)
        }

        return scoped
      }

      return {
        narrow(entity) {
          const narrowed = narrowFor(entity)
          const away = restrictedOut(restricted, entity)

          return away === undefined ? narrowed : narrowed === undefined ? away : and(narrowed, away)
        },
        // What a conflict about a protocol keeps of the device, measured as
        // a protocol is, for both rights: the device may have sent it while
        // the person still had them, with the operator in it or the work of
        // the job, and the protocol is in sight again once it names nobody, or
        // was never there (GHSA-cf5m-c47g-5jrv). Against every form that takes
        // the customer or the job, since a draft may have gone to another form
        // since. Without the right to see jobs, nothing of a protocol out of
        // sight that the device did not put at an installation or an
        // appliance: an acceptance hangs on a job, whatever its values say.
        // Measured as the conflict was written (`formRecordConflictMarks`),
        // so that the list reads no value; one from before the marks counts
        // as naming both. Nothing at all where the person may not read
        // protocols (`readRights`), as a pull hands them none.
        conflictShown(entity, kept, inSight) {
          const values = [kept.wanted, kept.seen]
          const atAnInstallation = values.some(
            (one) =>
              (one['installationId'] !== undefined && one['installationId'] !== null) ||
              (one['applianceId'] !== undefined && one['applianceId'] !== null),
          )
          const names = (mark: string) => kept.marks === null || kept.marks.includes(mark)

          return (
            entity !== 'form_records' ||
            (!unreadable.includes('form_records') &&
              (isAllowed(identity, 'customer.read') || !names('customer')) &&
              (isAllowed(identity, 'job.read') || ((inSight || atAnInstallation) && !names('job'))))
          )
        },
        // What the answer was narrowed to, per entity whose rows depend on who
        // asks. The store on a device belongs to the business, not to a person,
        // and a device handed from the office to a technician would otherwise go
        // on holding everybody's time, or one handed the other way would miss
        // what lies behind its cursor. A device that finds a different value than
        // last time drops what it holds of that entity and asks from the start;
        // for the part of the business that is every change of the jobs in it.
        narrowed: {
          time_entries: narrowedWithErasedYears(
            ownTimeOnly ? `user:${identity.userId}` : 'all',
            erasedYears,
          ),
          ...Object.fromEntries(
            scopedEntities.map((entity) => [
              entity,
              entity === 'on_call_shifts'
                ? narrowedWithErasedYears(scope ? scope.value : 'all', erasedYears)
                : entity === 'form_records' && formRecordsKept !== null
                  ? `${narrowedWith(scope ? scope.value : 'all', restricted)}:${formRecordsKept}`
                  : narrowedWith(scope ? scope.value : 'all', restricted),
            ]),
          ),
          // Changes with the sites of the open jobs, so that a closed job takes
          // the ways into its site off the device, at the next exchange of the
          // entry that holds them (opengewerk#907), and with whether values were
          // asked for. For whoever keeps them all, only while some carry a value
          // (#447): a device that holds none has nothing to let go of.
          site_accesses: narrowedWith(
            keepsAccess
              ? withValues && sites && sites.siteIds.size > 0
                ? `all:${sites.value}:values`
                : 'all'
              : scope && sites
                ? `${sites.value}:${withValues ? 'values' : 'bare'}`
                : 'none',
            restricted,
          ),
          site_access_reveals: `user:${identity.userId}`,
          // The articles every device holds, which change with the articles and
          // not with who asks (#296).
          articles: held.value,
          article_prices: held.value,
          store_articles: vehicles.value,
          stock_movements: vehicles.value,
          ...Object.fromEntries(unreadable.map((entity) => [entity, 'none'])),
          // Named with the rights it follows, so that a device drops what
          // it holds of them when one of the two comes or goes.
          ...(contactsOf === null
            ? {}
            : {
                contacts:
                  contactsOf.named === 'none'
                    ? 'none'
                    : `${narrowedWith(scope ? scope.value : 'all', restricted)}:${contactsOf.named}`,
              }),
        },
        answer: (changes) =>
          key
            ? withAccessStates(
                tx,
                key,
                identity.tenantId,
                changes,
                withValues ? (sites?.siteIds ?? null) : null,
                identity.deviceId === undefined
                  ? null
                  : { userId: identity.userId, deviceId: identity.deviceId },
              )
            : changes,
      }
    },
  }
}
