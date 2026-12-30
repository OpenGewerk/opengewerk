import { primaryId, reference, tenantIsolation, timestamps } from '@opengewerk/platform-server'
import { files, tenantColumn } from '@opengewerk/platform-server/schema'
import type { LetterPaperLayout } from '@opengewerk/domain'
import { type AnyColumn, type SQL, sql } from 'drizzle-orm'
import { check, foreignKey, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core'

/**
 * A letter paper is there with its layout or not at all, and the layout has
 * the shape and the limits of `LetterPaperLayout`. Compared as jsonb: a text
 * or a missing value is then outside the limits rather than an error, and a
 * missing one is caught by the coalesce, because a check lets null through.
 * The last line takes whole millimetres only, as the screen and the route do.
 */
function paperWhole(file: AnyColumn, layout: AnyColumn): SQL {
  return sql`(${file} IS NULL AND ${layout} IS NULL) OR (${file} IS NOT NULL AND coalesce(
    ${layout} -> 'version' = '1'::jsonb
    AND ${layout} -> 'pages' IN ('"all"'::jsonb, '"first"'::jsonb)
    AND ${layout} -> 'followingPagesTopMm' >= '15'::jsonb
    AND ${layout} -> 'followingPagesTopMm' <= '80'::jsonb
    AND ${layout} -> 'senderLine' IN ('true'::jsonb, 'false'::jsonb)
    AND ${layout} -> 'footerRaiseMm' >= '0'::jsonb
    AND ${layout} -> 'footerRaiseMm' <= '20'::jsonb
    AND ${layout} @@ '$.followingPagesTopMm == $.followingPagesTopMm.floor() && $.footerRaiseMm == $.footerRaiseMm.floor()', false))`
}

/**
 * What a business prints at the top and the bottom of its documents. One row
 * per business, which the unique index holds.
 *
 * A table of its own and not columns on `tenants`, although there is exactly
 * one of each. `tenants` is readable from outside a business as far as a
 * person's memberships reach, because the chooser after signing in has to
 * show names; a bank account and a tax number have no business in that list.
 * Here the ordinary isolation applies and nothing else.
 *
 * No sync columns. A device does not change the letterhead in a basement, and
 * a document is printed on the server.
 */
export const letterheads = pgTable(
  'letterheads',
  {
    id: primaryId<'letterhead'>(),
    ...tenantColumn,
    companyName: text('company_name'),

    street: text('street'),
    houseNumber: text('house_number'),
    postalCode: text('postal_code'),
    city: text('city'),
    country: text('country').notNull().default('DE'),

    phone: text('phone'),
    email: text('email'),
    website: text('website'),

    taxNumber: text('tax_number'),
    vatId: text('vat_id'),

    iban: text('iban'),
    bic: text('bic'),
    bankName: text('bank_name'),

    registerCourt: text('register_court'),
    registerNumber: text('register_number'),
    managingDirectors: text('managing_directors'),

    logoFileId: reference<'file'>('logo_file_id'),

    // The letter paper in use and the one not activated yet (#1411), each a
    // picture with how a document is laid out on it.
    paperFileId: reference<'file'>('paper_file_id'),
    paperLayout: jsonb('paper_layout').$type<LetterPaperLayout>(),
    paperDraftFileId: reference<'file'>('paper_draft_file_id'),
    paperDraftLayout: jsonb('paper_draft_layout').$type<LetterPaperLayout>(),
    ...timestamps,
  },
  (table) => [
    tenantIsolation(table.tenantId),
    foreignKey({
      columns: [table.tenantId, table.logoFileId],
      foreignColumns: [files.tenantId, files.id],
      name: 'letterheads_logo_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.paperFileId],
      foreignColumns: [files.tenantId, files.id],
      name: 'letterheads_paper_in_tenant',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.paperDraftFileId],
      foreignColumns: [files.tenantId, files.id],
      name: 'letterheads_paper_draft_in_tenant',
    }).onDelete('restrict'),
    check('letterheads_paper_whole', paperWhole(table.paperFileId, table.paperLayout)),
    check(
      'letterheads_paper_draft_whole',
      paperWhole(table.paperDraftFileId, table.paperDraftLayout),
    ),
    uniqueIndex('letterheads_tenant').on(table.tenantId),
  ],
)
