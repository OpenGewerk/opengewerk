import type { TaxFirmScope } from '@opengewerk/domain'
import { primaryId, reference, tenantIsolation, timestamps } from '@opengewerk/platform-server'
import { tenantColumn } from '@opengewerk/platform-server/schema'
import { sql } from 'drizzle-orm'
import {
  check,
  foreignKey,
  integer,
  pgPolicy,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core'

/** For `tax_firm_for`, which runs as the owner: under FORCE it would see no row. */
const readableByTheOwner = () =>
  pgPolicy('readable_by_the_owner', {
    as: 'permissive',
    for: 'select',
    to: 'current_user',
    using: sql`true`,
  })

/**
 * A tax firm somebody invited (#351), from the invitation on: the code is
 * shown once and kept as its hash, and the connection it makes is the same
 * row. Nothing is removed; what a firm was shown hangs on it in the access log.
 */
export const taxFirms = pgTable(
  'tax_firms',
  {
    id: primaryId<'tax-firm'>(),
    ...tenantColumn,
    name: text('name').notNull(),
    scopes: text('scopes').array().$type<TaxFirmScope[]>().notNull(),
    invitationHash: text('invitation_hash').notNull(),
    invitedUntil: timestamp('invited_until', { withTimezone: true }).notNull(),
    connectedAt: timestamp('connected_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    /** Cut by the business, or locked because a spent token came back. */
    endedBecause: text('ended_because', { enum: ['cut', 'copied'] }),
    createdBy: text('created_by').notNull(),
    ...timestamps,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    readableByTheOwner(),
    unique('tax_firms_tenant_id_key').on(table.tenantId, table.id),
    unique('tax_firms_invitation').on(table.invitationHash),
    check('tax_firms_invitation_shaped', sql`${table.invitationHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'tax_firms_ended_together',
      sql`(${table.endedAt} is null) = (${table.endedBecause} is null)`,
    ),
  ],
)

/**
 * The pairs of tokens a hub was handed (#351), as hashes. A pair counts until
 * the one after it was used for the first time, so that an answer lost on the
 * way costs nothing; the refresh token of a pair before that can then only be
 * a copy. Not in the change log: a hub fetches a new pair every hour.
 */
export const taxFirmTokens = pgTable(
  'tax_firm_tokens',
  {
    id: primaryId<'tax-firm-token'>(),
    ...tenantColumn,
    taxFirmId: reference<'tax-firm'>('tax_firm_id').notNull(),
    generation: integer('generation').notNull(),
    accessHash: text('access_hash').notNull(),
    refreshHash: text('refresh_hash').notNull(),
    accessUntil: timestamp('access_until', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    tenantIsolation(table.tenantId),
    readableByTheOwner(),
    foreignKey({
      columns: [table.tenantId, table.taxFirmId],
      foreignColumns: [taxFirms.tenantId, taxFirms.id],
      name: 'tax_firm_tokens_firm_in_tenant',
    }).onDelete('restrict'),
    unique('tax_firm_tokens_generation').on(table.taxFirmId, table.generation),
    unique('tax_firm_tokens_access').on(table.accessHash),
    unique('tax_firm_tokens_refresh').on(table.refreshHash),
  ],
)
