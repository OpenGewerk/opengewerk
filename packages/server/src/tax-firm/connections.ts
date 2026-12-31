import { randomBytes } from 'node:crypto'

import {
  invitationHours,
  renewalDays,
  renewalOverdue,
  type TaxFirmScope,
  taxFirmState,
  type TenantId,
} from '@opengewerk/domain'
import {
  type Database,
  hashToken,
  mintToken,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { and, desc, eq, gt, isNotNull, isNull, lt, max, ne, sql } from 'drizzle-orm'

import { accessLog, taxFirms, taxFirmTokens } from '../database/schema/index.js'

/**
 * The connections of tax firms (#351): an invitation, the tokens a hub trades
 * it for, and the end. After `POST /token` of the contract.
 */

/** How long an access token is good for, in seconds. */
export const accessSeconds = 3600

/** Without the letters that read like a digit. */
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** A code of 140 random bits in groups of four, as somebody reads it out on the telephone. */
function mintCode(): string {
  const letters = [...randomBytes(28)].map((byte) => alphabet[byte % 32] ?? '0').join('')

  return letters.replace(/(.{4})(?=.)/g, '$1-')
}

/** The code as it is compared: somebody types it with small letters, and an O for a zero. */
function plainCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
}

type Firm = typeof taxFirms.$inferSelect

export interface InvitedFirm {
  readonly id: string
  /** Shown once, in this answer. */
  readonly code: string
  readonly until: Date
}

export async function inviteFirm(
  tx: TenantTransaction,
  by: { readonly tenantId: TenantId; readonly userId: string },
  invited: { readonly name: string; readonly scopes: readonly TaxFirmScope[] },
  now: Date,
): Promise<InvitedFirm> {
  const code = mintCode()
  const until = new Date(now.getTime() + invitationHours * 3_600_000)
  const [row] = await tx
    .insert(taxFirms)
    .values({
      tenantId: by.tenantId,
      name: invited.name.trim(),
      scopes: [...new Set(invited.scopes)],
      invitationHash: hashToken(plainCode(code)),
      invitedUntil: until,
      createdBy: by.userId,
    })
    .returning({ id: taxFirms.id })

  if (row === undefined) {
    throw new Error('The invitation was not written')
  }

  return { id: row.id, code, until }
}

/** The firms of a business, those that see something first. */
export async function firmsOf(tx: TenantTransaction, now: Date) {
  const rows = await tx
    .select({
      firm: taxFirms,
      renewedAt: sql<string | null>`(
        select max(t.created_at) from tax_firm_tokens t
         where t.tax_firm_id = ${sql.identifier('tax_firms')}.${sql.identifier('id')})`,
      // Only what was shown: a refusal is no access.
      lastAccess: sql<string | null>`(
        select max(l.occurred_at) from access_log l
         where l.tenant_id = ${sql.identifier('tax_firms')}.${sql.identifier('tenant_id')}
           and l.tax_firm_id = ${sql.identifier('tax_firms')}.${sql.identifier('id')}
           and l.status_code in (200, 304))`,
    })
    .from(taxFirms)
    .orderBy(desc(isNull(taxFirms.endedAt)), desc(taxFirms.createdAt), desc(taxFirms.id))

  return rows.map(({ firm, renewedAt, lastAccess }) => ({
    id: firm.id,
    name: firm.name,
    scopes: firm.scopes,
    state: taxFirmState(
      { ...firm, renewedAt: renewedAt === null ? null : new Date(renewedAt) },
      now,
    ),
    invitedUntil: firm.invitedUntil.toISOString(),
    connectedAt: firm.connectedAt?.toISOString() ?? null,
    lastAccessAt: lastAccess === null ? null : new Date(lastAccess).toISOString(),
    endedAt: firm.endedAt?.toISOString() ?? null,
    endedBecause: firm.endedBecause,
  }))
}

/** What a firm may see from now on. False where there is none to change. */
export async function setScopes(
  tx: TenantTransaction,
  id: string,
  scopes: readonly TaxFirmScope[],
): Promise<boolean> {
  const changed = await tx
    .update(taxFirms)
    .set({ scopes: [...new Set(scopes)], updatedAt: new Date() })
    .where(and(eq(taxFirms.id, id as never), isNull(taxFirms.endedAt)))
    .returning({ id: taxFirms.id })

  return changed.length > 0
}

/** Ends a connection, or takes an invitation back; no token of it counts any more. */
export async function cutFirm(
  tx: TenantTransaction,
  id: string,
  because: 'cut' | 'copied',
  now: Date,
): Promise<boolean> {
  const changed = await tx
    .update(taxFirms)
    .set({ endedAt: now, endedBecause: because, updatedAt: now })
    .where(and(eq(taxFirms.id, id as never), isNull(taxFirms.endedAt)))
    .returning({ id: taxFirms.id })

  if (changed.length > 0 && because === 'cut') {
    await tx.delete(taxFirmTokens).where(eq(taxFirmTokens.taxFirmId, id as never))
  }

  return changed.length > 0
}

// --- The hub ---------------------------------------------------------------------------------

/** The refusals of RFC 6749, section 5.2, that the contract knows. */
export type GrantRefusal = 'invalid_request' | 'invalid_grant' | 'unsupported_grant_type'

export interface TokenPair {
  readonly access_token: string
  readonly token_type: 'Bearer'
  readonly expires_in: number
  readonly refresh_token: string
  readonly scope: string
}

const refusalWords: Readonly<Record<GrantRefusal, string>> = {
  invalid_request:
    'In der Anfrage fehlt etwas oder steht doppelt: grant_type und dazu code oder refresh_token.',
  invalid_grant: 'Der Code oder Token ist unbekannt, abgelaufen oder verbraucht.',
  unsupported_grant_type: 'Möglich sind authorization_code und refresh_token.',
}

export interface GrantRefused {
  readonly error: GrantRefusal
  readonly error_description: string
}

const refused = (error: GrantRefusal): GrantRefused => ({
  error,
  error_description: refusalWords[error],
})

/** The business and the firm behind a code or a token, asked for in no tenant. */
async function firmFor(
  database: Database,
  hash: string,
): Promise<{ readonly tenantId: TenantId; readonly firmId: string } | null> {
  const { rows } = await database.forInstance((tx) =>
    tx.execute<{ business: string; firm: string }>(sql`select * from tax_firm_for(${hash})`),
  )
  const [found] = rows

  return found === undefined ? null : { tenantId: found.business as TenantId, firmId: found.firm }
}

/** The firm, held against everything else that changes its tokens. */
async function heldFirm(tx: TenantTransaction, id: string): Promise<Firm | null> {
  const [firm] = await tx
    .select()
    .from(taxFirms)
    .where(eq(taxFirms.id, id as never))
    .for('update')

  return firm ?? null
}

/** Writes the newest pair and hands it out. One that was never used gives way to it (`outdated`). */
async function nextPair(tx: TenantTransaction, firm: Firm, now: Date, shownId: string | null) {
  const [access, refresh] = [mintToken(), mintToken()]
  const [newest] = await tx
    .select({ generation: max(taxFirmTokens.generation) })
    .from(taxFirmTokens)
    .where(eq(taxFirmTokens.taxFirmId, firm.id))

  // Kept as long as a copy of one could still be shown, and the one shown now in any case: should
  // this answer be lost as well, it is the one the hub comes back with.
  await tx
    .delete(taxFirmTokens)
    .where(
      and(
        eq(taxFirmTokens.taxFirmId, firm.id),
        lt(taxFirmTokens.createdAt, new Date(now.getTime() - 2 * renewalDays * 86_400_000)),
        shownId === null ? undefined : ne(taxFirmTokens.id, shownId as never),
      ),
    )
  await tx.insert(taxFirmTokens).values({
    tenantId: firm.tenantId,
    taxFirmId: firm.id,
    generation: (newest?.generation ?? 0) + 1,
    accessHash: access.hash,
    refreshHash: refresh.hash,
    accessUntil: new Date(now.getTime() + accessSeconds * 1000),
    createdAt: now,
  })

  return {
    access_token: access.token,
    token_type: 'Bearer',
    expires_in: accessSeconds,
    refresh_token: refresh.token,
    scope: firm.scopes.join(' '),
  } as const satisfies TokenPair
}

/**
 * Whether a pair counts no more: one after it was used, or it was handed out
 * and replaced before anybody used it. Whoever comes with one of those has a
 * copy, or somebody else has.
 */
async function outdated(
  tx: TenantTransaction,
  firmId: string,
  pair: { readonly generation: number; readonly usedAt: Date | null },
): Promise<boolean> {
  const [later] = await tx
    .select({ id: taxFirmTokens.id })
    .from(taxFirmTokens)
    .where(
      and(
        eq(taxFirmTokens.taxFirmId, firmId as never),
        gt(taxFirmTokens.generation, pair.generation),
        pair.usedAt === null ? undefined : isNotNull(taxFirmTokens.usedAt),
      ),
    )
    .limit(1)

  return later !== undefined
}

async function redeem(
  tx: TenantTransaction,
  id: string,
  hash: string,
  now: Date,
): Promise<TokenPair | GrantRefused> {
  const firm = await heldFirm(tx, id)

  if (
    firm === null ||
    firm.invitationHash !== hash ||
    firm.endedAt !== null ||
    firm.invitedUntil <= now
  ) {
    return refused('invalid_grant')
  }

  if (firm.connectedAt !== null) {
    // Two know the code, and nobody can say which of them is the firm (RFC 6749, 4.1.2).
    await cutFirm(tx, firm.id, 'copied', now)

    return refused('invalid_grant')
  }

  await tx
    .update(taxFirms)
    .set({ connectedAt: now, updatedAt: now })
    .where(eq(taxFirms.id, firm.id))

  return nextPair(tx, firm, now, null)
}

async function renew(
  tx: TenantTransaction,
  id: string,
  hash: string,
  now: Date,
): Promise<TokenPair | GrantRefused> {
  const firm = await heldFirm(tx, id)
  const [pair] = await tx.select().from(taxFirmTokens).where(eq(taxFirmTokens.refreshHash, hash))

  if (firm === null || firm.endedAt !== null || pair === undefined) {
    return refused('invalid_grant')
  }

  // Before its age: a copy says as much after ninety days as after one.
  if (await outdated(tx, firm.id, pair)) {
    // Two have a pair of this connection, and nobody can say which of them is the firm.
    await cutFirm(tx, firm.id, 'copied', now)

    return refused('invalid_grant')
  }

  // Since the last renewal, and not since this pair: the answer to that one may have been lost.
  const [newest] = await tx
    .select({ at: max(taxFirmTokens.createdAt) })
    .from(taxFirmTokens)
    .where(eq(taxFirmTokens.taxFirmId, firm.id))

  if (renewalOverdue(newest?.at ?? pair.createdAt, now)) {
    return refused('invalid_grant')
  }

  // Renewed without having been used: the hub has it, and the one before is spent.
  await tx
    .update(taxFirmTokens)
    .set({ usedAt: now })
    .where(and(eq(taxFirmTokens.id, pair.id), isNull(taxFirmTokens.usedAt)))

  return nextPair(tx, firm, now, pair.id)
}

/** Trades a code or a refresh token for a new pair. */
export async function grantToken(
  database: Database,
  form: URLSearchParams,
  now: Date,
): Promise<TokenPair | GrantRefused> {
  const names = [...form.keys()]
  const grant = form.get('grant_type') ?? ''

  // One that says something twice could mean either (section 5.2 of the RFC).
  if (grant === '' || new Set(names).size < names.length) {
    return refused('invalid_request')
  }

  if (grant !== 'authorization_code' && grant !== 'refresh_token') {
    return refused('unsupported_grant_type')
  }

  const shown =
    grant === 'authorization_code'
      ? plainCode(form.get('code') ?? '')
      : (form.get('refresh_token') ?? '')

  if (shown === '') {
    return refused('invalid_request')
  }

  const hash = hashToken(shown)
  const found = await firmFor(database, hash)

  if (found === null) {
    return refused('invalid_grant')
  }

  return database.forTenant({ tenantId: found.tenantId, reason: 'tax-firm' }, (tx) =>
    grant === 'authorization_code'
      ? redeem(tx, found.firmId, hash, now)
      : renew(tx, found.firmId, hash, now),
  )
}

/** A firm that asks, with what it may see right now. */
export interface AskingFirm {
  readonly tenantId: TenantId
  readonly id: string
  readonly name: string
  readonly scopes: readonly TaxFirmScope[]
}

/** The firm behind an access token, and whether the token still counts. */
export interface FirmOfToken {
  readonly firm: AskingFirm
  readonly counts: boolean
}

/** The firm behind an access token, or null where nobody was given it. */
export async function askingFirm(
  database: Database,
  token: string,
  now: Date,
): Promise<FirmOfToken | null> {
  const hash = hashToken(token)
  const found = await firmFor(database, hash)

  if (found === null) {
    return null
  }

  return database.forTenant({ tenantId: found.tenantId, reason: 'tax-firm' }, async (tx) => {
    const read = async () => {
      const [pair] = await tx.select().from(taxFirmTokens).where(eq(taxFirmTokens.accessHash, hash))

      return pair
    }
    let pair = await read()

    if (pair !== undefined && pair.usedAt === null && pair.accessUntil > now) {
      // The first use ends the pair before it, and a renewal may be under way. One that is
      // refused for its age is no use: the answer it came with may have been lost.
      await heldFirm(tx, found.firmId)
      pair = await read()

      if (pair !== undefined && !(await outdated(tx, found.firmId, pair))) {
        await tx.update(taxFirmTokens).set({ usedAt: now }).where(eq(taxFirmTokens.id, pair.id))
      }
    }

    const [firm] = await tx
      .select()
      .from(taxFirms)
      .where(eq(taxFirms.id, found.firmId as never))

    if (firm === undefined || pair === undefined) {
      return null
    }

    return {
      firm: { tenantId: found.tenantId, id: firm.id, name: firm.name, scopes: firm.scopes },
      counts:
        firm.endedAt === null && pair.accessUntil > now && !(await outdated(tx, firm.id, pair)),
    }
  })
}

/** How many requests with a token that no longer counts are written down for a firm in an hour. */
export const staleTokensLogged = 10

/**
 * Whether one more of them is written down. Whoever has a copy of such a
 * token could fill the log with it otherwise, and after the end of a
 * connection nobody could stop that.
 */
export async function logsStaleToken(tx: TenantTransaction, firmId: string): Promise<boolean> {
  const room = async () => {
    const lately = await tx
      .select({ id: accessLog.id })
      .from(accessLog)
      .where(
        and(
          eq(accessLog.taxFirmId, firmId as never),
          eq(accessLog.statusCode, 401),
          gt(accessLog.occurredAt, sql`now() - interval '1 hour'`),
        ),
      )
      .limit(staleTokensLogged)

    return lately.length < staleTokensLogged
  }

  // Looked at first without holding the firm, whose own hub needs it, and then one after the other.
  if (!(await room())) {
    return false
  }

  await heldFirm(tx, firmId)

  return room()
}

/** The lines of the access log of one firm, the newest first, from `before` on. */
export function firmAccesses(
  tx: TenantTransaction,
  firmId: string,
  limit: number,
  before: { readonly at: string; readonly id: string } | null,
) {
  return tx
    .select({
      id: accessLog.id,
      // To the microsecond, as the next page goes on from it.
      at: sql<string>`to_char(${accessLog.occurredAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      method: accessLog.method,
      path: accessLog.path,
      statusCode: accessLog.statusCode,
      scope: accessLog.scope,
      missingScope: accessLog.missingScope,
      resourceType: accessLog.resourceType,
      resourceId: accessLog.resourceId,
      userReference: accessLog.userReference,
      requestId: accessLog.requestId,
    })
    .from(accessLog)
    .where(
      and(
        eq(accessLog.taxFirmId, firmId as never),
        before === null
          ? undefined
          : sql`(${accessLog.occurredAt}, ${accessLog.id}) < (${before.at}::timestamptz, ${before.id}::uuid)`,
      ),
    )
    .orderBy(desc(accessLog.occurredAt), desc(accessLog.id))
    .limit(limit)
}
