import { readFileSync } from 'node:fs'

import {
  auditCsv,
  auditDtdFile,
  auditFileOf,
  auditIndex,
  type AuditPeriod,
  type AuditRow,
  type AuditTable,
  auditTables,
  type AuditValue,
  auditValueWritten,
  type IsoDate,
  taxAuditProblem,
  type TenantId,
} from '@opengewerk/domain'
import { isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import { tenants } from '@opengewerk/platform-server/schema'
import { and, desc, eq, gte, isNull } from 'drizzle-orm'

import { letterheads, taxAudits } from '../database/schema/index.js'
import type { ZipEntry } from '../privacy/zip.js'
import { auditRows } from './tables.js'

/**
 * The tax audits of a business (#345): which days an auditor looks at and
 * until when the access is open. The reading access sees an open audit and
 * nothing else, and the files handed over are made for one.
 */

/** Something the request cannot have, with the sentence that says why. */
export class TaxAuditRefused extends Error {}

export interface TaxAudit extends AuditPeriod {
  readonly id: string
  readonly openUntil: IsoDate
  readonly closedAt: string | null
  readonly exportedAt: string | null
}

const shown = (row: typeof taxAudits.$inferSelect): TaxAudit => ({
  id: row.id,
  from: row.fromDay as IsoDate,
  until: row.untilDay as IsoDate,
  openUntil: row.openUntil as IsoDate,
  closedAt: row.closedAt?.toISOString() ?? null,
  exportedAt: row.exportedAt?.toISOString() ?? null,
})

export async function taxAuditsOf(tx: TenantTransaction): Promise<readonly TaxAudit[]> {
  const rows = await tx.select().from(taxAudits).orderBy(desc(taxAudits.createdAt))

  return rows.map(shown)
}

/** The audits an auditor may look into today. */
export async function openAudits(
  tx: TenantTransaction,
  today: IsoDate,
): Promise<readonly TaxAudit[]> {
  const rows = await tx
    .select()
    .from(taxAudits)
    .where(and(isNull(taxAudits.closedAt), gte(taxAudits.openUntil, today)))
    .orderBy(desc(taxAudits.createdAt))

  return rows.map(shown)
}

export async function setUpAudit(
  tx: TenantTransaction,
  who: { readonly tenantId: TenantId; readonly userId: string },
  values: { readonly from?: unknown; readonly until?: unknown; readonly openUntil?: unknown },
  today: IsoDate,
): Promise<{ readonly id: string }> {
  const { from, until, openUntil } = values
  const problem = taxAuditProblem({ from, until, openUntil }, today)

  if (problem !== null) {
    throw new TaxAuditRefused(problem)
  }

  const [made] = await tx
    .insert(taxAudits)
    .values({
      tenantId: who.tenantId,
      fromDay: String(from),
      untilDay: String(until),
      openUntil: String(openUntil),
      // `record_note_author` holds it to the person of the transaction.
      createdBy: who.userId,
    })
    .returning({ id: taxAudits.id })

  if (made === undefined) {
    throw new Error('The audit was not written.')
  }

  return made
}

/** Ends the reading access of an audit, which stays with its days. */
export async function closeAudit(tx: TenantTransaction, id: string): Promise<void> {
  const closed = isUuid(id)
    ? await tx
        .update(taxAudits)
        .set({ closedAt: new Date() })
        .where(and(eq(taxAudits.id, id as never), isNull(taxAudits.closedAt)))
        .returning({ id: taxAudits.id })
    : []

  if (closed.length === 0) {
    throw new TaxAuditRefused('Diese Prüfung gibt es nicht, oder sie ist schon beendet.')
  }
}

/** Notes at an audit who took its files, and when. */
export async function noteExport(tx: TenantTransaction, userId: string, id: string): Promise<void> {
  await tx
    .update(taxAudits)
    .set({ exportedAt: new Date(), exportedBy: userId })
    .where(eq(taxAudits.id, id as never))
}

/**
 * The document type `index.xml` names. The standard wants it handed over with
 * every set of files, and as it is: the repository keeps its lines with a
 * line feed, like every text of its own, and they go out as they came.
 */
let dtd: string | null = null

function auditDtd(): string {
  dtd ??= readFileSync(new URL(`../../schemas/gdpdu/${auditDtdFile}`, import.meta.url), 'utf8')
    .split('\n')
    .join('\r\n')

  return dtd
}

/**
 * The files of an audit: each table and the description of them all. The
 * caller reads them as they stood at one moment (`readingTenant`): a booking
 * made meanwhile is in every file or in none.
 */
export async function auditFiles(
  tx: TenantTransaction,
  tenantId: TenantId,
  id: string,
  madeOn: IsoDate,
): Promise<{ readonly audit: TaxAudit; readonly entries: readonly ZipEntry[] }> {
  const [row] = isUuid(id)
    ? await tx
        .select()
        .from(taxAudits)
        .where(eq(taxAudits.id, id as never))
    : []

  if (row === undefined) {
    throw new TaxAuditRefused('Diese Prüfung gibt es nicht.')
  }

  const audit = shown(row)
  const [business] = await tx
    .select({ name: tenants.name, company: letterheads.companyName, city: letterheads.city })
    .from(tenants)
    .leftJoin(letterheads, eq(letterheads.tenantId, tenants.id))
    .where(eq(tenants.id, tenantId))
  const files: { readonly name: string; readonly text: string }[] = [
    {
      name: 'index.xml',
      text: auditIndex({
        business: business?.company ?? business?.name ?? '',
        place: business?.city ?? '',
        period: audit,
        madeOn,
      }),
    },
    { name: auditDtdFile, text: auditDtd() },
  ]

  for (const table of auditTables) {
    files.push({
      name: auditFileOf(table.key),
      text: auditCsv(table, await auditRows(tx, table.key, audit)),
    })
  }

  return {
    audit,
    entries: files.map(({ name, text }) => ({
      name,
      bytes: () => Promise.resolve(new TextEncoder().encode(text)),
    })),
  }
}

export const auditPageSize = 100

// One for all: `localeCompare` with options builds a new one at every call,
// and a journal of some years has hundreds of thousands of lines to sort.
const inWords = new Intl.Collator('de', { numeric: true })

/**
 * A page of a table as the auditor asks for it: the rows that hold a text in
 * any column, sorted by one of them. Read as a whole and not by the database:
 * the file and the screen come from the same rows, and a search finds what is
 * written there, an amount or a day as well.
 */
export function auditPage(
  table: AuditTable,
  rows: readonly AuditRow[],
  asked: {
    readonly find: string
    readonly sort: string | null
    readonly down: boolean
    readonly page: number
  },
): { readonly rows: readonly AuditRow[]; readonly total: number } {
  const needle = asked.find.trim().toLowerCase()
  // Beside an amount the screen shows a currency sign, which the value has not.
  const amount = needle.replace(/\s*€$/, '')
  const found =
    needle === ''
      ? rows
      : rows.filter((row) =>
          table.columns.some((column) =>
            auditValueWritten(row[column.key], column.kind)
              .toLowerCase()
              .includes(column.kind === 'amount' && amount !== '' ? amount : needle),
          ),
        )
  const by = table.columns.find((column) => column.key === asked.sort)
  const inOrder = (one: AuditValue | undefined, other: AuditValue | undefined): number => {
    // Nothing comes last, whichever way it goes.
    if ((one ?? null) === null || (other ?? null) === null) {
      return (one ?? null) === (other ?? null) ? 0 : (one ?? null) === null ? 1 : -1
    }

    const order =
      by?.kind === 'amount' || by?.kind === 'number'
        ? Number(one) - Number(other)
        : inWords.compare(String(one), String(other))

    return asked.down ? -order : order
  }
  const sorted =
    by === undefined ? found : [...found].sort((one, other) => inOrder(one[by.key], other[by.key]))

  return {
    rows: sorted.slice(asked.page * auditPageSize, (asked.page + 1) * auditPageSize),
    total: found.length,
  }
}
