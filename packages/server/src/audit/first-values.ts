import { auditLanguage, auditVocabulary } from '@opengewerk/domain'
import { type AuditFirstValues, idArray } from '@opengewerk/platform-server'
import { sql } from 'drizzle-orm'

/**
 * The tables whose rows come in bulk and are told in the change log by one
 * entry of what brought them: an import from DATANORM (0062) and a statement
 * of the bank (0213). An entry written later by hand names only what it
 * changed, so the log alone does not know which record it is about.
 */
const inBulk = [
  'articles',
  'article_prices',
  'supplier_articles',
  'purchase_prices',
  'list_prices',
  'bank_transactions',
] as const

const language = auditLanguage(auditVocabulary)

/** What names such a record, read from its row: these fields and no others of it. */
export const bulkFirstValues: AuditFirstValues = async (tx, places) => {
  const values = new Map<string, Readonly<Record<string, string | null>>>()

  for (const table of inBulk) {
    const ids = places.filter((place) => place.table === table).map((place) => place.id)

    if (ids.length === 0) {
      continue
    }

    const fields = [...language.titleFields(table), ...language.standsAtFields(table)]
    const { rows } = await tx.execute<{ id: string; named: Record<string, string | null> }>(sql`
      select t.id::text as id,
             (select jsonb_object_agg(f.key, f.value) from jsonb_each_text(to_jsonb(t)) f
               where f.key = any(${sql.param(fields)}::text[])) as named
        from ${sql.identifier(table)} t
       where t.id = any(${idArray(ids)})`)

    for (const { id, named } of rows) {
      values.set(id, named)
    }
  }

  return values
}
