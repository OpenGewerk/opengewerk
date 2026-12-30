import {
  berlinClock,
  changedSections,
  defaultPatterns,
  describeProcedures,
  type IsoDate,
  type NumberRangeKey,
  type ProcedureFacts,
  type ProcedureNotes,
  procedureRights,
  type ProcedureSetting,
  type ProcedureUse,
  type TenantId,
  type TenantParameterKey,
} from '@opengewerk/domain'
import {
  backupStatus,
  type Database,
  readInstanceSettings,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'

import {
  chartChoices,
  numberRanges,
  procedureNotes,
  procedureVersions,
  tenantParameters,
} from '../database/schema/index.js'
import { keeperOf } from '../privacy/documents.js'

/**
 * The documentation of the procedures (#346): put together from what the
 * database holds, and kept as a new version whenever it says something else
 * than the last one did.
 */

/** What the instance knows of itself, the same for every business on it. */
export interface ProcedureInstance {
  readonly program: string | null
  readonly backup: ProcedureFacts['backup']
}

/** What the instance says of itself today. */
export async function procedureInstance(
  database: Database,
  program: string | null,
  directory: string | null,
): Promise<ProcedureInstance> {
  if (directory === null) {
    return { program, backup: null }
  }

  const { backupTime } = await readInstanceSettings(database)
  const status = await backupStatus(directory, new Date(), new Date(), backupTime)

  return {
    program,
    backup: {
      time: backupTime,
      encrypted: status.state === 'recorded' ? status.encrypted : null,
    },
  }
}

/** What the business uses, told by its records and not by its rights. */
async function usesOf(tx: TenantTransaction): Promise<ReadonlySet<ProcedureUse>> {
  const { rows } = await tx.execute<Record<ProcedureUse, boolean>>(sql`
    select
      exists (select 1 from documents where number is not null
               and kind in ('cost_estimate', 'quote', 'order_confirmation')) as offers,
      -- Signed on site, these two hold without a number until the office gives them one.
      exists (select 1 from documents where (number is not null or status = 'signed')
               and kind = 'time_and_material_report') as reports,
      exists (select 1 from documents where (number is not null or status = 'signed')
               and kind = 'delivery_note') as deliveries,
      exists (select 1 from documents where number is not null
               and kind in ('progress_invoice', 'partial_invoice', 'final_invoice', 'credit_note',
                            'cancellation_invoice', 'recurring_invoice')) as invoices,
      -- A mailbox takes invoices in from the day it is set up, before the first has come.
      exists (select 1 from incoming_invoices) or exists (select 1 from received_invoices)
        or exists (select 1 from invoice_mailboxes) as incoming,
      exists (select 1 from payments) as payments,
      exists (select 1 from bank_statements) as bank,
      exists (select 1 from cash_entries) or exists (select 1 from cash_notes) as cash,
      exists (select 1 from dunning_notices) as dunning,
      exists (select 1 from chart_choices) as journal,
      exists (select 1 from time_entries) as time,
      exists (select 1 from payroll_exports) as payroll,
      exists (select 1 from mail_settings) as mail,
      exists (select 1 from invoice_mailboxes) as mailbox`)
  const found = rows[0] ?? ({} as Record<ProcedureUse, boolean>)

  return new Set((Object.keys(found) as ProcedureUse[]).filter((use) => found[use]))
}

export async function procedureNotesOf(tx: TenantTransaction): Promise<ProcedureNotes> {
  const [row] = await tx
    .select({
      paper: procedureNotes.paper,
      controls: procedureNotes.controls,
      outside: procedureNotes.outside,
      operation: procedureNotes.operation,
    })
    .from(procedureNotes)

  return row ?? { paper: null, controls: null, outside: null, operation: null }
}

/** What the business has go out by itself: the invoices of contracts and the reminders of customers. */
async function byItselfOf(tx: TenantTransaction, on: IsoDate): Promise<ProcedureFacts['byItself']> {
  const { rows } = await tx.execute<{ invoices: boolean; dunning: boolean }>(sql`
    select exists (select 1 from maintenance_contracts
                    where issue_by_itself and (ends_on is null or ends_on >= ${on})) as invoices,
           exists (select 1 from customer_dunning where mode = 'automatic') as dunning`)

  return rows[0] ?? { invoices: false, dunning: false }
}

/**
 * The settings of the day, all in one statement: some are saved together, and
 * a version that names one from before and one from after would stay for good.
 */
async function settingsOf(tx: TenantTransaction, on: IsoDate): Promise<ProcedureFacts['settings']> {
  const keys = {
    smallBusiness: 'small_business.claimed',
    cashAccounting: 'cash_accounting.permitted',
    vatReturn: 'vat_return.months',
    extension: 'vat_return.extension',
    paymentTerm: 'invoice.payment_term_days',
  } as const satisfies Record<keyof ProcedureFacts['settings'], TenantParameterKey>
  const rows = await tx
    .select({
      key: tenantParameters.key,
      value: tenantParameters.value,
      from: tenantParameters.validFrom,
    })
    .from(tenantParameters)
    .where(
      and(
        inArray(tenantParameters.key, Object.values(keys)),
        lte(tenantParameters.validFrom, on),
        or(isNull(tenantParameters.validUntil), sql`${tenantParameters.validUntil} >= ${on}`),
      ),
    )
    .orderBy(desc(tenantParameters.validFrom))
  const setting = (key: TenantParameterKey): ProcedureSetting | null => {
    const row = rows.find((each) => each.key === key)

    return row === undefined ? null : { value: row.value, from: row.from as IsoDate }
  }

  return {
    smallBusiness: setting(keys.smallBusiness),
    cashAccounting: setting(keys.cashAccounting),
    vatReturn: setting(keys.vatReturn),
    extension: setting(keys.extension),
    paymentTerm: setting(keys.paymentTerm),
  }
}

async function factsOf(
  tx: TenantTransaction,
  instance: ProcedureInstance,
  on: IsoDate,
): Promise<ProcedureFacts> {
  const keeper = await keeperOf(tx)
  const [choice] = await tx.select({ chart: chartChoices.chart }).from(chartChoices)
  const ranges = await tx
    .select({ key: numberRanges.key, pattern: numberRanges.pattern })
    .from(numberRanges)
  const { rows: roles } = await tx.execute<{
    label: string
    rights: string[]
    second_factor: boolean
  }>(sql`
    select r.label, r.rights, r.second_factor from tenant_roles r
     where exists (select 1 from memberships m where m.tenant_id = r.tenant_id
                      and m.blocked_at is null and (m.last_day is null or m.last_day >= ${on})
                      and r.key = any (m.roles))
     order by r.leads desc, r.label`)

  return {
    business: keeper.name,
    address: keeper.address,
    ...instance,
    uses: await usesOf(tx),
    byItself: await byItselfOf(tx, on),
    chart: choice?.chart.toUpperCase() ?? null,
    settings: await settingsOf(tx, on),
    patterns: {
      ...defaultPatterns,
      ...(Object.fromEntries(ranges.map(({ key, pattern }) => [key, pattern])) as Partial<
        Record<NumberRangeKey, string>
      >),
    },
    roles: roles.map((role) => ({
      label: role.label,
      rights: role.rights.filter((right) => (procedureRights as readonly string[]).includes(right)),
      secondFactor: role.second_factor,
    })),
    notes: await procedureNotesOf(tx),
    on,
  }
}

/**
 * One at a time per business: the night and somebody saving a text would
 * otherwise both write the same number. Taken before the texts are written as
 * well, or the two would wait for each other.
 */
async function procedureLock(tx: TenantTransaction, tenantId: TenantId): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`procedures:${tenantId}`}, 0))`,
  )
}

/** Writes a new version where the text differs from the last one, and says its number, or null. */
export async function keepProcedureVersion(
  tx: TenantTransaction,
  tenantId: TenantId,
  instance: ProcedureInstance,
  on: IsoDate,
): Promise<number | null> {
  await procedureLock(tx, tenantId)

  const facts = await factsOf(tx, instance, on)
  const content = describeProcedures(facts)
  const [last] = await tx
    .select({ number: procedureVersions.number, content: procedureVersions.content })
    .from(procedureVersions)
    .orderBy(desc(procedureVersions.number))
    .limit(1)

  if (last?.content === content) {
    return null
  }

  const number = (last?.number ?? 0) + 1

  await tx.insert(procedureVersions).values({
    tenantId,
    number,
    content,
    business: facts.business,
    changed: changedSections(last?.content ?? null, content),
    program: instance.program,
  })

  return number
}

/** The versions, the newest first, without their text. */
export async function procedureVersionsOf(tx: TenantTransaction) {
  const rows = await tx
    .select({
      id: procedureVersions.id,
      number: procedureVersions.number,
      changed: procedureVersions.changed,
      program: procedureVersions.program,
      createdAt: procedureVersions.createdAt,
    })
    .from(procedureVersions)
    .orderBy(desc(procedureVersions.number))

  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }))
}

export async function procedureVersionOf(tx: TenantTransaction, id: string) {
  const [row] = await tx
    .select()
    .from(procedureVersions)
    .where(eq(procedureVersions.id, id as never))

  return row
}

/** Keeps the texts handed in and leaves the others as they are. */
export async function keepProcedureNotes(
  tx: TenantTransaction,
  tenantId: TenantId,
  notes: Partial<ProcedureNotes>,
): Promise<void> {
  await procedureLock(tx, tenantId)
  await tx
    .insert(procedureNotes)
    .values({ tenantId, ...notes })
    .onConflictDoUpdate({
      target: procedureNotes.tenantId,
      set: { ...notes, updatedAt: new Date() },
    })
}

/** On which day a business was last compared by this process. */
const compared = new Map<TenantId, IsoDate>()

/**
 * Compares the documentation of a business once a day, and after a start,
 * which an update of the application brings. The cycle that calls it comes by
 * every minute.
 */
export async function compareProceduresOfTheDay(
  database: Database,
  tenantId: TenantId,
  instance: () => Promise<ProcedureInstance>,
  now: Date,
): Promise<void> {
  const today = berlinClock(now).day as IsoDate

  if (compared.get(tenantId) === today) {
    return
  }

  const told = await instance()

  await database.forTenant({ tenantId, reason: 'procedures.compared' }, (tx) =>
    keepProcedureVersion(tx, tenantId, told, today),
  )
  compared.set(tenantId, today)
}
