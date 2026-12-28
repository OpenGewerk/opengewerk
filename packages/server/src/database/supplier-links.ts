import type { TenantTransaction } from '@opengewerk/platform-server'
import { type SQL, sql } from 'drizzle-orm'

/**
 * Holds every link of these articles to a supplier, in the order of their
 * ids, before a route removes one of them (#1372). When the main one goes, the
 * trigger of 0099 makes another the main one, and by then the route has
 * written to the change log and holds its chain. An import that holds that
 * other link needs the chain for its own last entry: each waited for the
 * other, and the database ended the import. Held here, the route waits for
 * the import before it holds anything the import needs.
 *
 * `articles` is one id, or a query for them.
 */
export async function holdLinksOf(tx: TenantTransaction, articles: SQL): Promise<void> {
  await tx.execute(sql`
    select id from supplier_articles
     where article_id in (${articles})
     order by id
       for update`)
}
