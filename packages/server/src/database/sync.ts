import { randomUUID } from 'node:crypto'

import {
  chosenPhotos,
  type CustomerId,
  type DocumentId,
  type DocumentLineId,
  type DocumentStatus,
  type EarlyStartWording,
  formRecordProblem,
  formSubjectProblem,
  isAllowed,
  type IsoDate,
  leavesByProgress,
  lineNetCents,
  locationFields,
  mayDeleteDraft,
  namedTaxAlong,
  notOwnDraft,
  offlineRules,
  type Operation,
  cashDiscountProblem,
  paymentTermProblem,
  readApplianceFacts,
  readFormValues,
  type RecordState,
  sameApplianceFacts,
  closedJobsStayDays,
  signaturePathIsValid,
  syncPolicies,
  type TenantId,
  tradeContacts,
} from '@opengewerk/domain'
import {
  attachmentVersionFiles,
  attachmentVersionPlace,
  circuitAlong,
  contactWithoutParent,
  databaseCode,
  idArray,
  isUuid,
  sectionRefusal,
  selectiveRefusal,
  serverSync,
  structureProblem,
  type SyncCheck,
  syncTables,
  type TenantTransaction,
} from '@opengewerk/platform-server'

import { ServiceUnavailableException } from '@nestjs/common'
import { and, eq, getTableColumns, inArray, isNotNull, or, type SQL, sql } from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'

import type { FoundIdentity } from '../api/identity.js'
import { signatureRefusal } from '../documents/signing.js'
import { earlyStartArrival } from '../service-calls/instructions.js'
import {
  onCallRefusal,
  refreshSurchargeLines,
  stopFollowingCall,
  surchargeDraftsOf,
  surchargeFieldsOfJob,
  surchargeTermsOfDocument,
  takesOverSurcharge,
} from '../service-calls/on-call.js'
import { consentGiven, correctionRefusal } from '../time/entries.js'
import { followPeriod } from '../contracts/period-day.js'
import { proposedTreatment } from '../documents/treatment.js'
import { pvLinkRefusal } from '../electrical/structure.js'
import { tradeForms } from '../forms/registry.js'
import { reportFieldsProblem } from '../forms/report-fields.js'
import { followUpRefusal } from '../jobs/follow-up.js'
import { revealRefusal } from '../secrets/reveal.js'
import { assigneeRefusal } from '../tasks/assignee.js'
import { formRecordConflictMarks } from './form-record-rights.js'
import { assignNumber } from './number-ranges.js'
import { ruleRefusal } from './record-rules.js'
import { type DeviceScope, narrowedTo, restrictedOnDevices, restrictedOut } from './device-scope.js'
import { readRights } from './read-rights.js'
import { missingReference, missingReferenceOnCall } from './references.js'
import * as schema from './schema/index.js'

// The sync on the server is the foundation's (ADR 0010): applying an
// operation, recording what became of it, the pull by change sequence and the
// conflicts. What this application adds is in here: its rules and tables,
// the questions it asks of an operation before the database does, in the
// order they are asked, and the values the server puts in. The routes a
// device syncs through are bound in `api/sync-routes.ts`.

type Check = SyncCheck<FoundIdentity>

/** A field as the record would stand afterwards: what the operation sets, over what is held. */
/** The definition a filled form names, or null for one this version does not know. */
function definitionOf(key: unknown, version: unknown) {
  return typeof key === 'string' && typeof version === 'number'
    ? tradeForms.definitionFor(key, version)
    : null
}

function standing(values: Record<string, unknown>, current: RecordState | null) {
  return (field: string) => (field in values ? values[field] : current?.[field])
}

/**
 * A path that is not one this system draws is a mistake in the client, like a
 * field it may not set, and not a disagreement between two people. The check
 * in the database would refuse it too, with a sentence nobody on site could
 * act on.
 */
const signature: Check = async ({ tx, operation, values }) => {
  if (operation.kind !== 'create' || operation.entity !== 'document_signatures') {
    return null
  }

  if (typeof values['path'] !== 'string' || !signaturePathIsValid(values['path'])) {
    return {
      kind: 'client',
      message: 'Die Unterschrift ist kein Pfad, wie OpenGewerk ihn zeichnet.',
    }
  }

  const refusal = await signatureRefusal(tx, values)

  return refusal ? { kind: 'conflict', reason: refusal.reason, fields: refusal.fields } : null
}

/**
 * The request for an early start at the door (#292), like a signature under a
 * report: signed under the instructions this server shows for its job, or
 * refused as a conflict.
 */
const earlyStart: Check = async ({ tx, operation, values, sees, sender }) => {
  if (operation.kind !== 'create' || operation.entity !== 'early_start_requests') {
    return null
  }

  // A job out of sight is left to the check of the references, which answers
  // it as one that is not there (GHSA-2g8f-93q4-fqj4): read here first, the
  // answer told whether it exists and whether it is a call of a consumer.
  if (!(await jobInSight(tx, values['jobId'], await referenceSight(tx, sees, sender)))) {
    return null
  }

  const { refusal, wording } = await earlyStartArrival(tx, values)

  if (refusal) {
    return { kind: 'conflict', reason: refusal.reason, fields: refusal.fields }
  }

  wordingsLetThrough.set(operation, wording)

  return null
}

type Sees = (entity: string, recordId: string) => SQL | undefined

/** The sight of the checks, worked out once for each transmission. */
const sights = new WeakMap<Sees, Promise<Sees>>()

/**
 * What the window after a job a person left keeps in sight: what a device
 * records against on site. Never what a right keeps from the person: each
 * only with the right the ordinary routes ask to read it (`readRights`).
 */
const keptAfterLeaving: readonly string[] = [
  'jobs',
  'customers',
  'sites',
  'installations',
  'appliances',
  'distribution_boards',
  'board_sections',
  'circuits',
  'equipment',
  'inverters',
  'pv_strings',
  'pv_modules',
  'defects',
  'documents',
  'attachments',
  'attachment_versions',
]

/**
 * The sight of the checks that ask about what a record names
 * (GHSA-2g8f-93q4-fqj4), wider than the pull in two ways.
 *
 * The jobs its person was taken off in the last `closedJobsStayDays` stay in
 * it with all the pull gave with them: the installations and appliances at
 * their sites, the files on them. What the device recorded while it held such
 * a job, a time, a note, a protocol or a request signed at the door, happened
 * then and arrives, as it did before the check asked about sight. Narrowed as
 * the pull narrows the jobs of a device, restricted customers left out, and
 * only what the person may read; somebody who never was on a job gets the
 * answer of one that is not there.
 *
 * The customer, the site and the installation of every job in it are in it
 * beside the job, though the device does not hold them, each only with the
 * right to read it. A job taken on call
 * (#293) is in sight because its person made it, and what it names is not
 * once no job assigned to the person names it: its customer, and the site and
 * installation the office adds later. What the screen of that job writes names
 * them: a task, a photo, the contact who opened the door, a report of the
 * work. A job out of sight opens nothing, and neither does one marked as
 * deleted. The id handed on with the jobs only exempts what the transmission
 * made; a job it made is in sight by its first entry in the log, which names
 * its person.
 */
function referenceSight(tx: TenantTransaction, sees: Sees, sender: FoundIdentity): Promise<Sees> {
  const known = sights.get(sees)

  if (known) {
    return known
  }

  const sight = widened(tx, sees, sender)

  sights.set(sees, sight)

  return sight
}

async function widened(tx: TenantTransaction, sees: Sees, sender: FoundIdentity): Promise<Sees> {
  const { userId } = sender
  // The id of no record, asked for the jobs as a whole: drawn for this
  // transmission, so that no job it made can carry it and take the condition
  // off, whenever this is first asked.
  const nobody = randomUUID()

  // Whoever sees every job has nothing to widen.
  if (sees('jobs', nobody) === undefined) {
    return sees
  }

  // The device let go of the job at the earlier of two moments: when its
  // person was taken off it, and `closedJobsStayDays` after it was closed,
  // whether or not the person is still on it. The window runs that long
  // again from there.
  const day = 24 * 60 * 60 * 1000
  const since = new Date(Date.now() - closedJobsStayDays * day).toISOString()
  const closedSince = new Date(Date.now() - 2 * closedJobsStayDays * day).toISOString()
  const { rows } = await tx.execute<{ id: string }>(sql`
    select distinct j.id
      from jobs j
      join job_assignments a on a.job_id = j.id and a.tenant_id = j.tenant_id
     where a.user_id = ${userId}
       and (a.deleted_at is null or a.deleted_at >= ${since})
       and j.deleted_at is null
       and (j.status in ('draft', 'active') or j.closed_at >= ${closedSince})
     order by j.id`)
  const left = rows.map((row) => row.id)
  const restricted = await restrictedOnDevices(tx)
  const lately: DeviceScope = { userId, jobIds: left, openJobIds: [], value: '' }

  const seen: Sees = (entity, recordId) => {
    const own = sees(entity, recordId)
    const right = readRights[entity]
    const kept =
      left.length === 0 || !keptAfterLeaving.includes(entity) || !right || !isAllowed(sender, right)
        ? undefined
        : narrowedTo(lately, entity)

    if (own === undefined || kept === undefined) {
      return own
    }

    const away = restrictedOut(restricted, entity)

    return or(own, away === undefined ? kept : and(kept, away))
  }

  // The jobs in sight, asked once and by the id of no record: a place is
  // asked about by its own id, which may be the id of a job the transmission
  // made, and that would take the condition off.
  const jobsInSight = seen('jobs', nobody)

  if (jobsInSight === undefined) {
    return seen
  }

  return (entity, recordId) => {
    const own = seen(entity, recordId)

    const place = {
      customers: schema.jobs.customerId,
      sites: schema.jobs.siteId,
      installations: schema.jobs.installationId,
    }[entity]

    const right = readRights[entity]

    // Never what a right keeps from the person, beside a job either.
    if (own === undefined || place === undefined || !right || !isAllowed(sender, right)) {
      return own
    }

    // A place of a restricted customer stays out of sight beside the job of
    // another one as well, as the pull keeps it off.
    const away = restrictedOut(restricted, entity)
    const beside = sql`exists (select 1 from ${schema.jobs}
        where ${place} = ${recordId} and ${schema.jobs.deletedAt} is null and ${jobsInSight})`

    return or(own, away === undefined ? beside : and(beside, away))
  }
}

/** The job of a time entry of the person, in small letters, or null. */
async function jobOfOwnEntry(
  tx: TenantTransaction,
  entryId: unknown,
  userId: string,
): Promise<string | null> {
  if (typeof entryId !== 'string' || !isUuid(entryId)) {
    return null
  }

  const [entry] = await tx
    .select({ jobId: schema.timeEntries.jobId })
    .from(schema.timeEntries)
    .where(and(eq(schema.timeEntries.id, entryId as never), eq(schema.timeEntries.userId, userId)))

  return entry?.jobId ? String(entry.jobId).toLowerCase() : null
}

/** Whether a job a record names is one the person sees, or no job at all to ask about. */
async function jobInSight(tx: TenantTransaction, jobId: unknown, sees: Sees): Promise<boolean> {
  if (typeof jobId !== 'string' || !isUuid(jobId)) {
    return true
  }

  const kept = sees('jobs', jobId)

  if (kept === undefined) {
    return true
  }

  const found = await tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.id, jobId as never), kept))

  return found.length > 0
}

/**
 * The words a request for an early start was let through under, from the one
 * read of its check (`earlyStartArrival`), until `complete` keeps them with it.
 * A second read could see the settings changed in between and keep words
 * whose fingerprint was never compared.
 */
const wordingsLetThrough = new WeakMap<object, EarlyStartWording>()

/**
 * A service call made on call (#293) by somebody without `job.write`: only
 * in a time of that person's on-call plan, or refused as a conflict.
 */
const onCall: Check = async ({ tx, operation, values, sender }) => {
  if (
    operation.entity !== 'jobs' ||
    operation.kind !== 'create' ||
    isAllowed(sender, 'job.write')
  ) {
    return null
  }

  const refusal = await onCallRefusal(tx, sender.userId, values)

  return refusal ? { kind: 'conflict', reason: refusal.reason, fields: refusal.fields } : null
}

/**
 * A named surcharge changed on a device without its tax (#1083) takes none
 * along (`namedTaxAlong`), before the rules of the job judge it and before it
 * is written: as the route does.
 */
const namedTax: Check = ({ operation, values, current }) => {
  if (operation.entity === 'jobs' && operation.kind === 'update') {
    Object.assign(values, namedTaxAlong(values, current))
  }

  return null
}

/**
 * A payment term outside what `paymentTermProblem` allows is a mistake in the
 * client, like a signature path it did not draw: the form checks the same
 * function before anything is queued. Refused here with that sentence rather
 * than by the check in the database with one nobody can act on.
 */
const paymentTerm: Check = ({ operation, values, current }) => {
  if (operation.entity !== 'documents' && operation.entity !== 'customers') {
    return null
  }

  if (values['paymentTermDays'] !== undefined && values['paymentTermDays'] !== null) {
    const problem = paymentTermProblem(values['paymentTermDays'])

    if (problem !== null) {
      return { kind: 'client', message: problem }
    }
  }

  // The cash discount (#329) as both fields stand after the operation: a
  // change may bring one of them, and the other is then the one stored.
  if (values['cashDiscountHundredths'] === undefined && values['cashDiscountDays'] === undefined) {
    return null
  }

  const after = { ...current, ...values }
  const hundredths = after['cashDiscountHundredths'] ?? null
  const days = after['cashDiscountDays'] ?? null
  // Zero and zero is a document that offers none although its customer has
  // one; a customer simply has none.
  const problem =
    operation.entity === 'customers' && hundredths === 0 && days === 0
      ? 'Ein Kunde ohne Skonto hat beide Felder leer.'
      : cashDiscountProblem(hundredths, days)

  return problem === null ? null : { kind: 'client', message: problem }
}

/**
 * A task goes to somebody who works here. The key in the database would say so
 * too, for the whole transmission at once; said here, it is a conflict about
 * this one operation.
 */
const assignee: Check = async ({ tx, tenantId, operation, values }) => {
  if (operation.entity !== 'tasks' || operation.kind === 'delete') {
    return null
  }

  const refusal = await assigneeRefusal(tx, tenantId, operation.kind === 'create', values)

  return refusal ? { kind: 'conflict', reason: refusal.reason, fields: refusal.fields } : null
}

/**
 * A showing names a value its device can have shown (#286): whoever keeps the
 * ways in sees any at the route, anybody else only a value a pull once handed
 * them (`site_access_deliveries`). Any other would be a trace of something
 * that never was.
 */
const reveal: Check = async ({ tx, operation, values, sender }) => {
  if (operation.entity !== 'site_access_reveals' || operation.kind !== 'create') {
    return null
  }

  const refusal = await revealRefusal(tx, sender, values)

  return refusal ? { kind: 'conflict', reason: refusal.reason, fields: refusal.fields } : null
}

/**
 * A filled form is asked of its definition (#78), as the form asked it before
 * anything was queued: values that do not fit, or a form marked signed that
 * lacks what signing needs, are a mistake of the client. So is a form that
 * hangs on an installation where its definition names an appliance, or the
 * other way round (#303); that it hangs on exactly one, the check in the
 * database holds.
 */
const formRecord: Check = ({ operation, values, current }) => {
  if (operation.entity !== 'form_records' || operation.kind === 'delete') {
    return null
  }

  const at = standing(values, current)
  const problem =
    formRecordProblem(tradeForms, {
      definitionKey: at('definitionKey'),
      definitionVersion: at('definitionVersion'),
      status: at('status') ?? 'draft',
      values: at('values') ?? '{}',
      applianceFacts: at('applianceFacts'),
    }) ??
    formSubjectProblem(definitionOf(at('definitionKey'), at('definitionVersion')), {
      installationId: at('installationId'),
      applianceId: at('applianceId'),
      jobId: at('jobId'),
    })

  return problem === null ? null : { kind: 'client', message: problem }
}

/**
 * A protocol is signed with photos out of the files of what it is about
 * (opengewerk#934): the installation, the appliance of the register, or the
 * job of an acceptance, as its form offers them. A device that names another
 * file, or one the office hung elsewhere while the device was offline, is
 * told so for this protocol alone; so is one that names a file in the bin,
 * which the page of the protocol would leave out. The counter of the tenant
 * is taken first, in the order every logged change takes it: a move of the
 * file at the same moment takes it in the trigger of migration 0144 before
 * it asks, so that it either went before and is seen here, or waits for the
 * signature and is refused. No lock of the row of the file, which a move
 * would take before the counter.
 */
const signedPhotos: Check = async ({ tx, tenantId, operation, values, current, sees, sender }) => {
  if (operation.entity !== 'form_records' || operation.kind === 'delete') {
    return null
  }

  if (standing(values, current)('status') !== 'signed' || current?.['status'] === 'signed') {
    return null
  }

  // The row of the protocol before the counter, as every change of a row
  // takes them: a second writer of the draft that holds the row would wait
  // for the counter while the signature waited for the row. Read again under
  // the lock, so that the check asks what is written after it, and not what
  // the draft was before a writer that held the row changed it.
  let base = current

  if (current) {
    // Every field the check reads: definition, subject and values, all as
    // they stand now.
    const [row] = await tx
      .select({
        status: schema.formRecords.status,
        definitionKey: schema.formRecords.definitionKey,
        definitionVersion: schema.formRecords.definitionVersion,
        installationId: schema.formRecords.installationId,
        applianceId: schema.formRecords.applianceId,
        jobId: schema.formRecords.jobId,
        values: schema.formRecords.values,
      })
      .from(schema.formRecords)
      .where(eq(schema.formRecords.id, operation.recordId as never))
      .for('no key update')

    if (!row || row.status === 'signed') {
      return null
    }

    base = { ...current, ...row }
  }

  const at = standing(values, base)
  const definition = tradeForms.definitionFor(
    String(at('definitionKey')),
    Number(at('definitionVersion')),
  )
  const read = readFormValues(at('values') ?? '{}')

  // What the form check above refuses on its own.
  if (!definition || read === null) {
    return null
  }

  const named = [...chosenPhotos(definition, read).keys()].filter(isUuid)

  if (named.length === 0) {
    return null
  }

  const sight = await referenceSight(tx, sees, sender)

  // The trigger of migration 0144 finds a name in the values as they are
  // written: the id in small letters and spelt out, as every screen writes
  // it. Another spelling would let the file be moved after the signature.
  const written = String(at('values') ?? '')

  if (named.some((id) => id !== id.toLowerCase() || !written.includes(`"${id}"`))) {
    return {
      kind: 'client',
      message: 'Ein Foto nennt die Kennung seiner Datei in Kleinbuchstaben und ausgeschrieben.',
    }
  }

  const column = at('installationId')
    ? 'installationId'
    : at('applianceId')
      ? 'applianceId'
      : 'jobId'
  await tx.execute(sql`select public.file_naming_lock(${tenantId})`)

  const files = await tx
    .select({
      id: schema.attachments.id,
      installationId: schema.attachments.installationId,
      applianceId: schema.attachments.applianceId,
      jobId: schema.attachments.jobId,
      deletedAt: schema.attachments.deletedAt,
    })
    .from(schema.attachments)
    .where(
      // Each as the person sees it (GHSA-2g8f-93q4-fqj4): a file out of sight
      // is answered as one that is not there.
      or(
        ...named.map((id) => {
          const kept = sight('attachments', id)

          return kept === undefined
            ? eq(schema.attachments.id, id as never)
            : and(eq(schema.attachments.id, id as never), kept)
        }),
      ),
    )

  // One that lies elsewhere by now is gone for this protocol as one that was
  // deleted. Said as somebody else's change of the answers, the card offered to
  // take them from the device, and the signature was refused again (#1398).
  return files.length === named.length &&
    files.every(
      (file) => file.deletedAt === null && file[column] !== null && file[column] === at(column),
    )
    ? null
    : { kind: 'conflict', reason: 'record_missing', fields: ['values'] }
}

/**
 * A test of an appliance is signed with the facts the device worked its
 * limits out from (opengewerk#954). Where they are no longer those of the
 * appliance, because the office corrected its protection class or its lead
 * while the device was offline, the signature is refused as a conflict about
 * this protocol: the protocol would keep facts other than the ones the tester
 * signed the verdicts of. The row of the protocol is read again under its
 * lock, as `signedPhotos` takes it, and the counter of the tenant after it:
 * a writer that hung the draft on another appliance since `current` was read
 * went before, and every change of an appliance takes the counter too, so that
 * appliance and facts stay what is read here until the trigger of migration
 * 0146 writes them into the protocol, in this transaction. A device of an
 * older version sends no facts; the trigger reads them all the same.
 */
const signedFacts: Check = async ({ tx, tenantId, operation, values, current, sees, sender }) => {
  if (operation.entity !== 'form_records' || operation.kind === 'delete') {
    return null
  }

  if (standing(values, current)('status') !== 'signed' || current?.['status'] === 'signed') {
    return null
  }

  // A device of an older version signs without the facts. Its appliance is
  // asked about all the same: the signature writes the facts of the
  // appliance into the protocol (migration 0146), and one out of sight would
  // hand them over (GHSA-2g8f-93q4-fqj4).
  const factsSent = values['applianceFacts'] !== undefined
  const sent = factsSent ? readApplianceFacts(values['applianceFacts']) : null

  if (factsSent && sent === null) {
    return {
      kind: 'client',
      message: 'Die Angaben des Geräts sind keine, aus denen ein Grenzwert entsteht.',
    }
  }

  let applianceId: unknown = values['applianceId']

  if (current && !('applianceId' in values)) {
    const [row] = await tx
      .select({ status: schema.formRecords.status, applianceId: schema.formRecords.applianceId })
      .from(schema.formRecords)
      .where(eq(schema.formRecords.id, operation.recordId as never))
      .for('no key update')

    if (!row || row.status === 'signed') {
      return null
    }

    applianceId = row.applianceId
  }

  if (typeof applianceId !== 'string') {
    return null
  }

  const sight = await referenceSight(tx, sees, sender)

  await tx.execute(sql`select public.file_naming_lock(${tenantId})`)

  const [appliance] = await tx
    .select({
      protectionClass: schema.appliances.protectionClass,
      cordLengthMilli: schema.appliances.cordLengthMilli,
      cordCrossSectionMilli: schema.appliances.cordCrossSectionMilli,
      heatingPowerWatts: schema.appliances.heatingPowerWatts,
    })
    .from(schema.appliances)
    .where(
      and(
        eq(schema.appliances.id, applianceId as never),
        // As the person sees it (GHSA-2g8f-93q4-fqj4), before its facts are
        // compared: whether they match tells about the appliance.
        sight('appliances', applianceId),
      ),
    )

  // One the operation names is the reference check's to answer as one that
  // is not there. One the record names already, out of sight now, is
  // answered the same way here, without comparing its facts.
  if (!appliance) {
    return 'applianceId' in values
      ? null
      : { kind: 'conflict', reason: 'record_missing', fields: ['applianceId'] }
  }

  if (sent === null) {
    return null
  }

  return sameApplianceFacts(sent, appliance)
    ? null
    : { kind: 'conflict', reason: 'changed_elsewhere', fields: ['applianceFacts'] }
}

/**
 * The fields a business gives its reports (#78), asked of the version the
 * report names, as the form on site asks them before it saves.
 */
const reportFields: Check = async ({ tx, operation, values, current }) => {
  if (
    operation.entity !== 'documents' ||
    operation.kind === 'delete' ||
    !('fieldsVersion' in values || 'fieldValues' in values)
  ) {
    return null
  }

  const at = standing(values, current)
  const problem = await reportFieldsProblem(tx, {
    kind: at('kind'),
    fieldsVersion: at('fieldsVersion'),
    fieldValues: at('fieldValues'),
  })

  return problem === null ? null : { kind: 'client', message: problem }
}

/**
 * A figure of the structure below an installation out of bounds is a mistake
 * in the client, refused with the sentence its form shows. The check in the
 * database says the same, for the whole transmission at once.
 */
const structure: Check = ({ operation, values, current }) => {
  // Two people at one RCD, not a mistake of the device (#1021).
  const disagreement = selectiveRefusal(
    operation.entity,
    values,
    current,
    operation.kind === 'update' ? operation.baseVersion : null,
  )

  if (disagreement !== null) {
    return { kind: 'conflict', ...disagreement }
  }

  const figures = structureProblem(
    operation.entity,
    circuitAlong(operation.entity, values, current),
    current,
  )

  return figures === null ? null : { kind: 'client', message: figures }
}

/**
 * The checks on the fields of one record that nothing above asks: the service
 * period of a document, the place and amount of a line, the name and device of
 * a signature. Each as the rule the forms ask as well, and whose mistake a
 * broken one is the foundation decides (`recordRuleRefusal`).
 */
const recordRules: Check = ({ operation, values, current }) =>
  ruleRefusal(operation, values, current)

/**
 * A time entry corrects somebody's own entry, and each one once (#76). Its
 * place is kept only with the person's consent: without it the server drops
 * the place and keeps the time, which is still the record the law wants.
 */
const timeEntry: Check = async ({ tx, operation, values }) => {
  if (operation.entity !== 'time_entries' || operation.kind !== 'create') {
    return null
  }

  const refusal = await correctionRefusal(tx, values)

  if (refusal) {
    return { kind: 'conflict', reason: refusal.reason, fields: refusal.fields }
  }

  if (!(await consentGiven(tx))) {
    for (const field of locationFields) {
      if (field in values) {
        values[field] = null
      }
    }
  }

  return null
}

/**
 * A version of an attachment names its file by business and hash, a key the
 * reference check below does not read. Its own question: is the file there,
 * uploaded ahead of the version by the person sending it, or named by a
 * version of a file still in the records, which whoever may read the records
 * opens anyway; and is the size the one it has. Asked by the foundation,
 * where the versions of a file are kept (opengewerk-haustechnik#97).
 *
 * The version that names the file has to be in sight of the device, as the
 * records it names are (GHSA-ghj8-7hg6-r32m): a file of a job the device
 * never held is not opened by its hash, and is answered as one never stored.
 */
const versionFiles: Check = attachmentVersionFiles([
  attachmentVersionPlace({
    attachments: schema.attachments,
    attachmentVersions: schema.attachmentVersions,
  }),
])

const versionFile: Check = async (context) =>
  context.operation.entity !== 'attachment_versions' || context.operation.kind !== 'create'
    ? null
    : versionFiles({
        ...context,
        sees: await referenceSight(context.tx, context.sees, context.sender),
      })

/**
 * A parent that is gone, or that belongs to another business, is a conflict
 * about this one operation, for every entity: the key over tenant and id would
 * refuse it too, but for the whole transmission, and a deleted parent it would
 * take. Then the pairings the keys cannot say alone: the section of a circuit
 * on the circuit's board, and the PV system and inverter an installation
 * belongs to, at its own site (#300). A contact that names no parent at all is
 * asked right after this, by the check of the foundation.
 */
const references: Check = async ({ tx, operation, table, values, current, sees, sender }) => {
  // The customer of a job made on call, without the right to make one at the
  // route, has to be in sight (GHSA-2g8f-93q4-fqj4).
  const check = isAllowed(sender, 'job.write') ? missingReference : missingReferenceOnCall
  const sight = await referenceSight(tx, sees, sender)
  // A correction or a withdrawal of a time of one's own names the job of the
  // entry it corrects, which may have left the sight long ago: it is a trace
  // of what was recorded, and no new time on that job.
  const corrected =
    operation.entity === 'time_entries'
      ? await jobOfOwnEntry(tx, values['correctsEntryId'], sender.userId)
      : null
  const seen: Sees =
    corrected === null
      ? sight
      : (entity, recordId) =>
          entity === 'jobs' && recordId.toLowerCase() === corrected
            ? undefined
            : sight(entity, recordId)
  const missing =
    operation.kind === 'delete'
      ? null
      : await check(tx, table, values, operation.kind === 'create', seen)

  if (missing) {
    return { kind: 'conflict', reason: 'record_missing', fields: [missing.field] }
  }

  const misplaced =
    (await sectionRefusal(schema.boardSections, tx, operation, values, current)) ??
    (await pvLinkRefusal(tx, operation, values, current))

  return misplaced ? { kind: 'conflict', reason: misplaced.reason, fields: misplaced.fields } : null
}

/**
 * A follow-up after a finished job of the same customer, which it names when
 * it is made and never again (#170). The trigger in the database holds the
 * same, for the whole transmission; asked here, a job that was taken up again
 * meanwhile is a conflict about this one operation.
 */
const followUp: Check = async ({ tx, operation, values, current }) => {
  if (operation.entity !== 'jobs' || operation.kind === 'delete') {
    return null
  }

  const refusal = await followUpRefusal(
    tx,
    operation.recordId,
    values,
    operation.kind === 'create' ? null : current,
  )

  if (refusal?.kind === 'client') {
    return { kind: 'client', message: refusal.message }
  }

  return refusal ? { kind: 'conflict', reason: refusal.reason, fields: refusal.fields } : null
}

/**
 * A report from the site moves a job on and does not take a cancelled one up
 * again (#128). The route asked for `job.progress` on the status the change
 * sets, before the record was read; whether the job may leave the status it
 * holds is asked here. Whoever holds `job.write` decides about the order and
 * may take a cancelled job up again.
 */
const jobProgress: Check = ({ operation, values, current, sender }) => {
  if (
    operation.entity !== 'jobs' ||
    operation.kind !== 'update' ||
    !('status' in values) ||
    current === null ||
    isAllowed(sender, 'job.write')
  ) {
    return null
  }

  return leavesByProgress(current['status'])
    ? null
    : { kind: 'conflict', reason: 'record_is_fixed', fields: ['status'] }
}

/**
 * A cancellation invoice is made by the server out of the invoice it cancels
 * and nowhere else, and the cancellation of a reminder out of its reminder
 * (#1261). The database refuses one written by hand, and it would do so for
 * the whole transmission; refused here first, it is a conflict about this one
 * operation, the way a field the server keeps is refused.
 */
const cancellation: Check = ({ operation, values }) =>
  operation.entity === 'documents' &&
  (values['kind'] === 'cancellation_invoice' || values['kind'] === 'dunning_cancellation')
    ? { kind: 'conflict', reason: 'set_by_server', fields: ['kind'] }
    : null

/**
 * Deleting a draft from a device (#786): one's own with the right to write
 * documents, which the route asked for, somebody else's only with
 * `document.delete`. A draft that was fixed in the meantime the policy turns
 * into a conflict before this. Refused with the sentence, the way a right
 * that is missing is: the device shows the one change and lets it go.
 */
const draftDeletion: Check = ({ operation, current, sender }) => {
  if (operation.entity !== 'documents' || operation.kind !== 'delete' || current === null) {
    return null
  }

  return mayDeleteDraft(
    {
      status: current['status'] as DocumentStatus,
      createdBy: (current['createdBy'] as string | null | undefined) ?? null,
    },
    sender.userId,
    (right) => isAllowed(sender, right),
  )
    ? null
    : { kind: 'client', message: notOwnDraft }
}

/** Who made a document on a device (#786): the sender, never a value the device sends. */
function withCreator(
  operation: Operation,
  values: Record<string, unknown>,
  sender: FoundIdentity,
): Record<string, unknown> {
  return operation.kind === 'create' && operation.entity === 'documents'
    ? { ...values, createdBy: sender.userId }
    : values
}

/**
 * The line total, put in by the server on the way to the database.
 *
 * Two numbers decide it, and an operation may carry one, both or neither: a
 * device that corrects only the quantity still changes the total. So the
 * figure is worked out from what the operation sets, falling back to what the
 * row already holds, rather than from the patches alone. It is reserved in
 * the policy, so a device that sends one is refused outright; this is the
 * other half, the figure the server puts in its place.
 */
function withLineTotal(
  entity: string,
  values: Record<string, unknown>,
  current: RecordState | null,
): Record<string, unknown> {
  if (entity !== 'document_lines') {
    return values
  }

  const quantityMilli = Number(values['quantityMilli'] ?? current?.['quantityMilli'] ?? 0)
  const unitPriceCents = Number(values['unitPriceCents'] ?? current?.['unitPriceCents'] ?? 0)
  // A device of a version before #456 sends no price unit, and the column's
  // default is one.
  const priceBase = Number(values['priceBase'] ?? current?.['priceBase'] ?? 1)

  return { ...values, netCents: lineNetCents({ quantityMilli, unitPriceCents, priceBase }) }
}

/**
 * The line of the surcharge changed by hand on a device (#1087): from then on
 * it is the office's, and the server no longer works it out from the hours.
 */
function withSurchargeTakenOver(
  operation: Operation,
  values: Record<string, unknown>,
  current: RecordState | null,
): Record<string, unknown> {
  return operation.kind === 'update' &&
    operation.entity === 'document_lines' &&
    current?.['emergencySurcharge'] === true &&
    takesOverSurcharge(values, current)
    ? { ...values, emergencySurcharge: false }
    : values
}

/** The tables of the sync by entity. */
const tables = syncTables(schema)

/**
 * The entities that hang on a document, with the field that names it
 * (`gateFrom`): an operation on one of them locks that document when it is
 * applied, so a transmission locks it before its first write instead
 * (opengewerk#1094). Read from the policies, so that no entity is missed.
 */
const onADocument: ReadonlyMap<string, string> = new Map(
  Object.entries(syncPolicies).flatMap(([entity, policy]) =>
    policy.gateFrom?.entity === 'documents' ? [[entity, policy.gateFrom.reference] as const] : [],
  ),
)

/**
 * What a transmission notes on its way through (#1087), kept with its
 * transaction, which every hook is shown and which takes it along when it
 * ends.
 */
interface Noted {
  /**
   * The drafts of each operation on a job whose call changes, by the id of
   * the operation, as `lockDocumentsOf` found and locked them: a draft found
   * after the first write would be locked after it.
   */
  readonly drafts: ReadonlyMap<string, readonly string[]>
  /** The drafts its operations touched, worked out once at its end. */
  readonly touched: Set<string>
  /**
   * The drafts whose period its operations changed (#1037): a recurring
   * invoice among them takes the day of the maintenance its period pays for
   * now, as the route gives it. Any other change leaves that day alone, and
   * a contract changed since is for the notice to tell.
   */
  readonly moved: Set<string>
}

const noted = new WeakMap<TenantTransaction, Noted>()

/**
 * The documents a transmission comes to, locked before its first operation
 * writes (opengewerk#1094). Issuing locks its document and writes after; a
 * transmission that wrote first and came to the document later would wait
 * for it in a circle. A document written itself, the document of whatever
 * hangs on one (a line, a signature), the one it leaves and the one it goes
 * to, and the drafts of a call whose moment or named surcharge changes
 * (#1087), all in one statement in the order of their ids.
 */
async function lockDocumentsOf(
  tx: TenantTransaction,
  operations: readonly Operation[],
): Promise<void> {
  const named = new Set<string>()
  const onDocuments = new Map<string, string[]>()
  const calls: Operation[] = []

  for (const operation of operations) {
    const reference = onADocument.get(operation.entity)

    if (operation.entity === 'documents') {
      named.add(canonical(operation.recordId))
    } else if (reference !== undefined) {
      const records = onDocuments.get(operation.entity) ?? []

      records.push(operation.recordId)
      onDocuments.set(operation.entity, records)

      const to = operation.patches.find((patch) => patch.field === reference)?.to

      if (typeof to === 'string') {
        named.add(canonical(to))
      }
    } else if (
      operation.entity === 'jobs' &&
      operation.kind === 'update' &&
      operation.patches.some((patch) => surchargeFieldsOfJob.includes(patch.field))
    ) {
      calls.push(operation)
    }
  }

  const locked = new Set<string>()
  let draftsOfJobs = new Map<string, string[]>()

  // Read once more under the locks: a line another transmission moved between
  // the reading and the locking is on a document not locked yet, and would be
  // locked by its operation, after the first write. Once the document it is
  // on is locked, nothing moves it further, since a move locks the document a
  // line leaves. What turns up late comes out of the order of the ids, so it
  // is taken only where it is free: waiting for it, this transmission could
  // wait in a circle with one that holds it and waits for a document this one
  // holds. Taken or not, nothing is written yet, and a transmission sent
  // again finds the lines where they are now.
  for (let round = 0; ; round += 1) {
    const wanted = new Set([...named, ...(await documentsOf(tx, onDocuments))])

    draftsOfJobs = new Map()

    for (const draft of await surchargeDraftsOf(
      tx,
      calls.map((call) => call.recordId),
    )) {
      const job = canonical(draft.jobId ?? '')
      const drafts = draftsOfJobs.get(job) ?? []

      drafts.push(draft.id)
      draftsOfJobs.set(job, drafts)
      wanted.add(draft.id)
    }

    const fresh = [...wanted].filter((id) => isUuid(id) && !locked.has(id))

    if (fresh.length === 0) {
      break
    }

    if (round === lockRounds) {
      throw documentsMoving()
    }

    const lock = tx
      .select({ id: schema.documents.id })
      .from(schema.documents)
      .where(inArray(schema.documents.id, fresh as DocumentId[]))
      .orderBy(schema.documents.id)

    if (round === 0) {
      await lock.for('no key update')
    } else {
      await lock.for('no key update', { noWait: true }).catch((error: unknown) => {
        // `lock_not_available`: another transaction holds it.
        throw databaseCode(error) === '55P03' ? documentsMoving() : error
      })
    }

    for (const id of fresh) {
      locked.add(id)
    }
  }

  // Removed on a device after the server had taken it away, the line of the
  // surcharge is gone already: the delete is skipped, and `afterWrite` never
  // hears of it. Whoever removed it meant it to stay away all the same, so it
  // loses its mark here, under the lock of its draft, on drafts only. Not for
  // a removal sent before: it has its receipt, perhaps a refusal a person is
  // to decide, and sent again it changes nothing. Nor for one from before the
  // server worked the line out again: it removed what the line was then, and
  // a skipped delete compares no version, so the line keeps its mark and comes
  // back with the surcharge. Taking it away is the one change of a line that
  // went (its version once more), and a removal that missed only that counts.
  const removals = operations.filter(
    (operation) =>
      operation.entity === 'document_lines' &&
      operation.kind === 'delete' &&
      isUuid(operation.recordId) &&
      isUuid(operation.id),
  )
  const seenBefore = new Set(
    removals.length === 0
      ? []
      : (
          await tx
            .select({ id: schema.syncOperations.id })
            .from(schema.syncOperations)
            .where(
              inArray(
                schema.syncOperations.id,
                removals.map((operation) => operation.id),
              ),
            )
        ).map((row) => canonical(row.id)),
  )
  const unseen = removals.filter((operation) => !seenBefore.has(canonical(operation.id)))
  const gone = new Map(
    (unseen.length === 0
      ? []
      : await tx
          .select({
            id: schema.documentLines.id,
            version: schema.documentLines.version,
            documentId: schema.documentLines.documentId,
          })
          .from(schema.documentLines)
          .where(
            and(
              inArray(
                schema.documentLines.id,
                unseen.map((operation) => operation.recordId as DocumentLineId),
              ),
              eq(schema.documentLines.emergencySurcharge, true),
              isNotNull(schema.documentLines.deletedAt),
              inArray(
                schema.documentLines.documentId,
                tx
                  .select({ id: schema.documents.id })
                  .from(schema.documents)
                  .where(eq(schema.documents.status, 'draft')),
              ),
            ),
          )
    ).map((row) => [canonical(row.id), row]),
  )
  const removed = unseen.flatMap((operation) => {
    const line = gone.get(canonical(operation.recordId))

    return line !== undefined &&
      (operation.baseVersion === null || operation.baseVersion >= line.version - 1)
      ? [line]
      : []
  })

  if (removed.length > 0) {
    await tx
      .update(schema.documentLines)
      .set({ emergencySurcharge: false })
      .where(
        inArray(
          schema.documentLines.id,
          removed.map((line) => line.id),
        ),
      )
  }

  // Their drafts no longer follow their call either (#1097): the surcharge was
  // removed by hand, on a device, and does not come back.
  for (const draft of new Set(removed.map((line) => line.documentId))) {
    await stopFollowingCall(tx, draft)
  }

  noted.set(tx, {
    drafts: new Map(
      calls.map((call) => [call.id, draftsOfJobs.get(canonical(call.recordId)) ?? []]),
    ),
    touched: new Set(),
    moved: new Set(),
  })
}

/**
 * The tasks a transmission changes or deletes, locked before its first
 * operation writes, in the order of their ids (opengewerk#1208). The pass of
 * the deadlines locks the tasks it closes or opens before it writes; a
 * transmission that wrote first and came to such a task later would wait for
 * it in a circle.
 *
 * Before them the customers and sites it keys onto, for key share: those its
 * operations name and those of the tasks it changes. A deletion locks the
 * customer or site first and the tasks after; a transmission that held a
 * task and then wrote a row keyed onto that customer would wait for it in a
 * circle as well.
 */
async function lockTasksOf(tx: TenantTransaction, operations: readonly Operation[]): Promise<void> {
  const named = [
    ...new Set(
      operations
        .filter((operation) => operation.entity === 'tasks' && operation.kind !== 'create')
        .map((operation) => canonical(operation.recordId))
        // One that is no id is refused by its operation, which names it.
        .filter(isUuid),
    ),
  ]
  const keyedOnto = (field: string) => [
    ...new Set(
      operations
        .flatMap((operation) => operation.patches)
        .filter((patch) => patch.field === field && typeof patch.to === 'string')
        .map((patch) => canonical(patch.to as string))
        .filter(isUuid),
    ),
  ]
  const customers = keyedOnto('customerId')
  const sites = keyedOnto('siteId')
  // A note of cash (#336) keys onto its job only, and holds the deletion of
  // the job's customer up while it is open: the customer is held for share,
  // which a deletion at the desk, holding it for no key update, waits for and
  // the other way round, so that it sees the note or the note comes after it.
  const notedJobs = [
    ...new Set(
      operations
        .filter((operation) => operation.entity === 'cash_notes')
        .flatMap((operation) => operation.patches)
        .filter((patch) => patch.field === 'jobId' && typeof patch.to === 'string')
        .map((patch) => canonical(patch.to as string))
        .filter(isUuid),
    ),
  ]

  if (customers.length > 0 || named.length > 0) {
    await tx.execute(sql`
      select id from customers
       where id = any(${idArray(customers)})
          or id in (select customer_id from tasks where id = any(${idArray(named)}))
       order by id
         for key share`)
  }

  if (notedJobs.length > 0) {
    await tx.execute(sql`
      select id from customers
       where id in (select customer_id from jobs where id = any(${idArray(notedJobs)}))
       order by id
         for share`)
  }

  if (sites.length > 0 || named.length > 0) {
    await tx.execute(sql`
      select id from sites
       where id = any(${idArray(sites)})
          or id in (select site_id from tasks where id = any(${idArray(named)}))
       order by id
         for key share`)
  }

  if (named.length > 0) {
    await tx.execute(
      sql`select id from tasks where id = any(${idArray(named)}) order by id for no key update`,
    )
  }
}

/** How often `lockDocumentsOf` locks what it found before it gives up. */
const lockRounds = 4

/**
 * The answer where lines of a transmission moved while it locked their
 * documents (503): before anything is written, so the device keeps every
 * operation and sends them again with its next exchange, which the person
 * starts with "Erneut versuchen" or the next change.
 */
function documentsMoving(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Belege dieser Übertragung werden gerade woanders geändert. Bitte gleich noch einmal abgleichen.',
  )
}

/**
 * An id as the database gives it back: a device may send one in capitals,
 * which a column of uuids takes all the same.
 */
function canonical(id: string): string {
  return id.toLowerCase()
}

/** The document each of these records is on, as the server holds it now. */
async function documentsOf(
  tx: TenantTransaction,
  onDocuments: ReadonlyMap<string, readonly string[]>,
): Promise<string[]> {
  const found: string[] = []

  for (const [entity, records] of onDocuments) {
    const table = tables.get(entity)
    const known = records.filter((record) => isUuid(record))

    if (table === undefined || known.length === 0) {
      continue
    }

    const columns = getTableColumns(table) as Record<string, PgColumn | undefined>
    const reference = columns[onADocument.get(entity) ?? '']
    const id = columns['id']

    if (reference === undefined || id === undefined) {
      continue
    }

    for (const row of await tx
      .select({ documentId: reference })
      .from(table)
      .where(inArray(id, known))) {
      if (typeof row.documentId === 'string') {
        found.push(row.documentId)
      }
    }
  }

  return found
}

/**
 * What follows a write on a device for the line of the surcharge of a draft
 * (#1087): a line of the draft, the job of the draft, the call or the
 * surcharge named for it changed, so the draft is noted to be worked out
 * again once the transmission is through (`refreshTouchedDrafts`), once
 * however many of its lines changed.
 */
async function afterSurchargeWrite(
  tx: TenantTransaction,
  operation: Operation,
  values: Record<string, unknown>,
  current: RecordState | null,
): Promise<void> {
  const note = noted.get(tx) ?? {
    drafts: new Map(),
    touched: new Set<string>(),
    moved: new Set<string>(),
  }

  noted.set(tx, note)

  if (operation.entity === 'document_lines') {
    // Removed on a device, the line of the surcharge does not come back; and
    // removed or changed by hand there, its draft no longer follows its call
    // (#1097). The draft the line was on: a line moved to another draft is
    // the surcharge of that one, which its own refresh finds typed in.
    const takenOver =
      current?.['emergencySurcharge'] === true &&
      (operation.kind === 'delete' ||
        (operation.kind === 'update' && values['emergencySurcharge'] === false))

    if (operation.kind === 'delete' && current?.['emergencySurcharge'] === true) {
      await tx
        .update(schema.documentLines)
        .set({ emergencySurcharge: false })
        .where(eq(schema.documentLines.id, operation.recordId as DocumentLineId))
    }

    if (takenOver && typeof current['documentId'] === 'string') {
      await stopFollowingCall(tx, current['documentId'])
    }

    for (const draft of [values['documentId'], current?.['documentId']]) {
      if (typeof draft === 'string') {
        note.touched.add(canonical(draft))
      }
    }
  } else if (operation.kind !== 'update') {
    return
  } else if (
    operation.entity === 'documents' &&
    surchargeTermsOfDocument.some((field) => values[field] !== undefined)
  ) {
    note.touched.add(canonical(operation.recordId))

    if (values['serviceFrom'] !== undefined || values['serviceUntil'] !== undefined) {
      note.moved.add(canonical(operation.recordId))
    }
  } else if (operation.entity === 'jobs') {
    for (const draft of note.drafts.get(operation.id) ?? []) {
      note.touched.add(draft)
    }
  }
}

/**
 * The drafts a transmission touched, worked out once now that every one of
 * its operations is written (#1087), in the order of their ids. Locked before
 * its first write (`lockDocumentsOf`).
 */
async function refreshTouchedDrafts(tx: TenantTransaction): Promise<void> {
  await refreshSurchargeLines(tx, [...(noted.get(tx)?.touched ?? [])].sort())

  // A recurring invoice whose period moved takes the day of the maintenance
  // that period pays for (#1037), as the route gives it; nothing else does.
  for (const draft of [...(noted.get(tx)?.moved ?? [])].sort()) {
    await followPeriod(tx, draft)
  }
}

/**
 * The tax treatment of a document made on a device, proposed here as the
 * route proposes it for one made in the office.
 *
 * Only when the device did not choose one. It may, a draft's treatment is
 * writable; what it may not get is the default by accident, which is what a
 * report written in a cellar for a small business used to arrive with.
 */
async function withProposedTreatment(
  tx: TenantTransaction,
  operation: Operation,
  values: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (
    operation.kind !== 'create' ||
    operation.entity !== 'documents' ||
    values['taxTreatment'] !== undefined ||
    typeof values['customerId'] !== 'string' ||
    typeof values['documentDate'] !== 'string'
  ) {
    return values
  }

  return {
    ...values,
    taxTreatment: await proposedTreatment(
      tx,
      values['customerId'] as CustomerId,
      values['documentDate'] as IsoDate,
    ),
  }
}

/**
 * The number of a job created on a device, drawn here as the route draws it
 * for one created over it (#145). In the same transaction as the insert, so
 * that a transmission refused afterwards takes the number back with it.
 */
async function withJobNumber(
  tx: TenantTransaction,
  tenantId: TenantId,
  operation: Operation,
  values: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (operation.kind !== 'create' || operation.entity !== 'jobs') {
    return values
  }

  return { ...values, number: await assignNumber(tx, tenantId, 'job', new Date()) }
}

/**
 * A request for an early start keeps what it was signed under (see
 * `EarlyStartWording`): the words `earlyStart` let it through under. A device
 * cannot send them, the field is reserved.
 */
function withEarlyStartWording(
  operation: Parameters<Check>[0]['operation'],
  values: Record<string, unknown>,
): Record<string, unknown> {
  if (operation.kind !== 'create' || operation.entity !== 'early_start_requests') {
    return values
  }

  const wording = wordingsLetThrough.get(operation)

  if (!wording) {
    throw new Error('A request for an early start reached the database without its check.')
  }

  return { ...values, wording }
}

/**
 * The sync on the server of this application, for the routes a device syncs
 * through and for the tests that read the stream of a business.
 */
export const sync = serverSync<FoundIdentity>({
  rules: offlineRules,
  // The tables of the schema module itself. A map beside it would be one more
  // place to remember on the next table.
  tables,
  checks: [
    namedTax,
    signature,
    earlyStart,
    onCall,
    paymentTerm,
    assignee,
    reveal,
    formRecord,
    signedPhotos,
    signedFacts,
    reportFields,
    structure,
    recordRules,
    timeEntry,
    versionFile,
    references,
    // A contact that names none of its three parents is missing the one it
    // must have, like any record created without it: a conflict about that
    // one contact, as the foundation asks it (opengewerk-haustechnik#85).
    // Left to the check in the database, it took the whole transmission along.
    contactWithoutParent(tradeContacts),
    jobProgress,
    followUp,
    cancellation,
    draftDeletion,
  ],
  complete: async ({ tx, tenantId, operation, values, current, sender }) =>
    withEarlyStartWording(
      operation,
      await withJobNumber(
        tx,
        tenantId,
        operation,
        await withProposedTreatment(
          tx,
          operation,
          withCreator(
            operation,
            withLineTotal(
              operation.entity,
              withSurchargeTakenOver(
                operation,
                // As the check judged them: a type taken away takes the selective along (#1021).
                { ...circuitAlong(operation.entity, values, current) },
                current,
              ),
              current,
            ),
            sender,
          ),
        ),
      ),
    ),
  afterWrite: async ({ tx, operation, values, current }) =>
    await afterSurchargeWrite(tx, operation, values, current),
  beforeOperations: async ({ tx, operations, sender }) => {
    // Whether the person writes without the right to see customers, for the
    // mark a protocol takes at its write (`written_without_customers`). Said
    // for every transmission and only for its transaction.
    await tx.execute(
      sql`select set_config('app.sees_customers', ${isAllowed(sender, 'customer.read') ? 'on' : 'off'}, true)`,
    )
    // The tasks first: locking the documents may already write.
    await lockTasksOf(tx, operations)
    await lockDocumentsOf(tx, operations)
  },
  afterOperations: async ({ tx }) => await refreshTouchedDrafts(tx),
  conflictMarks: formRecordConflictMarks,
})

export const { changesSince } = sync

export function syncTableFor(entity: string) {
  return sync.tableFor(entity)
}
