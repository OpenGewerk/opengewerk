import type {
  ArticleId,
  ArticleImportId,
  ArticlePriceId,
  IsoDate,
  ListPriceId,
  Metal,
  MetalContent,
  PurchasePriceId,
  SupplierArticleId,
  SupplierId,
  TenantId,
} from '@opengewerk/domain'
import { isScale } from '@opengewerk/domain'
import { idArray, type TenantTransaction } from '@opengewerk/platform-server'
import { inArray, sql } from 'drizzle-orm'

import {
  articlePriceOrigins,
  articlePrices,
  articles,
  listPrices,
  purchasePrices,
  supplierArticleMetalScales,
  supplierArticleMetals,
  supplierArticles,
} from '../database/schema/index.js'
import { articlesOnDevices } from '../database/device-scope.js'
import { type Holdings, type ImportPlan, ImportRefused } from './plan.js'

/**
 * Writes a plan (#297), inside the transaction that names the import in
 * `app.article_import` and whose import is applying: the log and the stamp of
 * the sync pass over these rows then (migration 0062), and what they would
 * have written is written here.
 *
 * The five columns of the stamp go in with each synced row, the number of
 * the sync as 1 (#297, decided by Moritz on 30.10.2026). Below every cursor, a
 * device never fetches such a row by its number, only when the article joins
 * the set the devices hold and each fetches the set anew from 0. That is all a
 * row of an article no device holds needs, and in a catalogue that is nearly
 * every row: numbered at the end like the others, the 1.4 million rows of a
 * wholesaler's catalogue held the counter for two minutes, and every device
 * waited that long to send.
 *
 * The rows of the articles the devices do hold get real numbers at the very
 * end, as one run of the counter, because the counter row stays locked from
 * the first number a transaction takes until it commits. The set is read
 * there and not before, so that an article that joined it while the takeover
 * ran is numbered as well; one that joins between that and the commit keeps
 * its 1, and a device that fetched the set in those milliseconds keeps the
 * article as it was until it next changes.
 */

export interface Takeover {
  readonly tenantId: TenantId
  readonly importId: ArticleImportId
  readonly supplierId: SupplierId
  readonly userId: string
  readonly validFrom: IsoDate
  /** Told after each batch how many rows are written, and how many there are. */
  readonly progress?: (done: number, total: number) => void
}

/** Rows per statement, far below the 65,535 parameters of one statement. */
const batchSize = 1000

function batches<Row>(rows: readonly Row[]): (readonly Row[])[] {
  const cut: (readonly Row[])[] = []

  for (let start = 0; start < rows.length; start += batchSize) {
    cut.push(rows.slice(start, start + batchSize))
  }

  return cut
}

/** How many rows a plan writes, for the progress of the takeover. */
export function rowsOf(plan: ImportPlan): number {
  return (
    plan.removedLinks.length +
    plan.articles.length +
    plan.links.length +
    plan.discountGroups.length +
    plan.metals.length +
    plan.listPrices.length +
    plan.purchasePrices.length +
    plan.sellingPrices.length
  )
}

/**
 * Holds the links a plan writes to until the takeover commits, and refuses it
 * where one of them no longer has the number the files name (#1372). The plan
 * knows them by that number and writes by their ids: a price for a number
 * would otherwise go to a link that somebody gave another one after it was
 * read, and take the place of the price of that day. The same where it became
 * the main one or no longer is, which decides whether a selling price follows.
 *
 * The articles of the business that get this supplier as a new one are held
 * as well, and first, as a route that deletes an article does: one deleted
 * meanwhile would be left with a link that nothing removes any more. They
 * were found by their EAN, so one that lost it is not the article any more.
 */
export async function holdLinks(
  tx: TenantTransaction,
  plan: ImportPlan,
  holdings: Holdings,
): Promise<void> {
  const made = new Set(plan.articles.map((article) => article.id))
  const joined = plan.links.filter((link) => !made.has(link.articleId))

  if (joined.length > 0) {
    const there = await tx.execute(sql`
      select id, ean from articles
       where id = any(${sql.param(joined.map((link) => link.articleId))}::uuid[])
         and deleted_at is null
       order by id
         for share`)
    const left = new Map(there.rows.map((row) => [row['id'], row['ean']]))
    const gone = joined.find(
      (link) =>
        !left.has(link.articleId) ||
        left.get(link.articleId) !== holdings.articles.get(link.articleId)?.ean,
    )

    if (gone) {
      throw changedMeanwhile(gone.supplierNumber)
    }
  }

  const links = new Set([
    ...plan.removedLinks,
    ...[...plan.discountGroups, ...plan.metals].map((row) => row.linkId),
    ...[...plan.listPrices, ...plan.purchasePrices].map((price) => price.ownerId),
  ])
  const articlesPriced = new Set(plan.sellingPrices.map((price) => price.ownerId))
  const touched = [...holdings.links.values()].filter(
    (link) => links.has(link.id) || articlesPriced.has(link.articleId),
  )

  if (touched.length === 0) {
    return
  }

  // Where a link goes, the trigger of 0099 may make another of its article the
  // main one, so those are held as well: in one statement and in the order of
  // `holdLinksOf`, or a route that holds them would wait for this and this for it.
  const removed = new Set(plan.removedLinks)
  const losing = touched.filter((link) => removed.has(link.id)).map((link) => link.articleId)

  // Compared here and not in the statement: it waits for a change under way
  // and then returns the row as changed, which a condition on the number would
  // have passed over before it waited. The ids go as one parameter: a
  // catalogue changes more links than a statement takes parameters.
  const held = await tx.execute(sql`
    select id, supplier_number, main from supplier_articles
     where id = any(${sql.param(touched.map((link) => link.id))}::uuid[])
        or article_id = any(${sql.param(losing)}::uuid[])
     order by id
       for share`)
  const now = new Map(held.rows.map((row) => [row['id'], row]))
  const changed = touched.find((link) => {
    const row = now.get(link.id)

    return row?.['supplier_number'] !== link.supplierNumber || row['main'] !== link.main
  })

  if (changed) {
    throw changedMeanwhile(changed.supplierNumber)
  }
}

/**
 * Refuses the takeover where the main supplier of an article is not what the
 * plan took it for: gone with a supplier or a link deleted meanwhile, which
 * neither side saw of the other (#1446). The selling price follows the main
 * one, so that the plan would have made another. Asked as the last thing, once
 * the log has the entry of the import and nobody else can change it before the
 * takeover commits.
 */
export async function requireMainSuppliers(
  tx: TenantTransaction,
  plan: ImportPlan,
  holdings: Holdings,
): Promise<void> {
  const made = new Set(plan.articles.map((article) => article.id))
  const joined = new Map(
    plan.links
      .filter((link) => !made.has(link.articleId))
      .map((link) => [link.id, holdings.articles.get(link.articleId)?.supplied !== true]),
  )
  const removed = new Set(plan.removedLinks)
  const touched = [
    ...plan.links.filter((link) => joined.has(link.id)),
    // One that had no main supplier before is not what changed meanwhile.
    ...[...holdings.links.values()].filter(
      (link) => removed.has(link.id) && holdings.articles.get(link.articleId)?.supplied === true,
    ),
  ].map((link) => link.articleId)

  if (touched.length === 0) {
    return
  }

  const { rows } = await tx.execute(sql`
    select l.id, l.main, a.number,
           bool_or(l.main) over (partition by l.article_id) as supplied
      from supplier_articles l
      join articles a on a.id = l.article_id
     where l.article_id = any(${sql.param(touched)}::uuid[])`)
  const other = rows.find(
    (row) =>
      row['supplied'] !== true ||
      (joined.has(row['id'] as string) && row['main'] !== joined.get(row['id'] as string)),
  )

  if (other) {
    throw new ImportRefused(
      `Während der Übernahme hat sich der Hauptlieferant des Artikels ${String(other['number'])} ` +
        'geändert. Übernommen wurde nichts; wird der Import neu eingelesen, gilt der neue Stand.',
    )
  }
}

function changedMeanwhile(supplierNumber: string): ImportRefused {
  return new ImportRefused(
    `Während der Übernahme hat jemand den Artikel mit der Nummer ${supplierNumber} bei ` +
      'diesem Lieferanten geändert oder entfernt. Übernommen wurde nichts; wird der Import neu ' +
      'eingelesen, gilt der neue Stand.',
  )
}

export async function takeOver(
  tx: TenantTransaction,
  plan: ImportPlan,
  takeover: Takeover,
): Promise<void> {
  const { tenantId, importId, supplierId, userId, validFrom } = takeover
  const total = rowsOf(plan)
  let done = 0

  const advance = (rows: number) => {
    done += rows
    takeover.progress?.(done, total)
  }

  const now = new Date()
  const stamp = () => ({
    version: 1,
    updatedAt: now,
    updatedBy: userId,
    deviceId: null,
    changeSequence: unnumbered,
  })

  // The links the files delete first; their prices go with them over the keys.
  for (const ids of batches(plan.removedLinks)) {
    await tx
      .delete(supplierArticles)
      .where(
        inArray(supplierArticles.id, ids as readonly SupplierArticleId[] as SupplierArticleId[]),
      )
    advance(ids.length)
  }

  for (const rows of batches(plan.articles)) {
    await tx.insert(articles).values(
      rows.map((article) => ({
        id: article.id as ArticleId,
        tenantId,
        number: article.number,
        designation: article.designation,
        description: article.description,
        ean: article.ean,
        unit: article.unit,
        groupOfGoods: article.groupOfGoods,
        importId,
        ...stamp(),
      })),
    )
    advance(rows.length)
  }

  for (const rows of batches(plan.links)) {
    await tx.insert(supplierArticles).values(
      rows.map((link) => ({
        id: link.id as SupplierArticleId,
        tenantId,
        articleId: link.articleId as ArticleId,
        supplierId,
        supplierNumber: link.supplierNumber,
        discountGroup: link.discountGroup,
        importId,
      })),
    )
    await insertMetals(
      tx,
      tenantId,
      rows.flatMap((link) =>
        link.metals.map(({ metal, content }) => ({ linkId: link.id, metal, content })),
      ),
    )
    advance(rows.length)
  }

  for (const rows of batches(plan.discountGroups)) {
    const changes = sql.join(
      rows.map((row) => sql`(${row.linkId}::uuid, ${row.discountGroup})`),
      sql`, `,
    )

    await tx.execute(sql`
      update supplier_articles as s
         set discount_group = u.discount_group, import_id = ${importId}, updated_at = now()
        from (values ${changes}) as u(id, discount_group)
       where s.id = u.id`)
    advance(rows.length)
  }

  // A changed metal is written anew (#462, #782), by base and weight or by a
  // table (#798), and what it was before goes either way; one the catalogue
  // says the article has none of goes, and the link counts as last set by
  // this import.
  for (const rows of batches(plan.metals)) {
    const ids = [...new Set(rows.map((row) => row.linkId))] as SupplierArticleId[]
    const pairs = sql.join(
      rows.map((row) => sql`(${row.linkId}::uuid, ${row.metal}::metal)`),
      sql`, `,
    )

    await tx.execute(sql`
      delete from supplier_article_metals
       where (supplier_article_id, metal) in (values ${pairs})`)
    await tx.execute(sql`
      delete from supplier_article_metal_scales
       where (supplier_article_id, metal) in (values ${pairs})`)
    await insertMetals(
      tx,
      tenantId,
      rows.flatMap(({ linkId, metal, content }) =>
        content === null ? [] : [{ linkId, metal, content }],
      ),
    )
    await tx
      .update(supplierArticles)
      .set({ importId, updatedAt: sql`now()` })
      .where(inArray(supplierArticles.id, ids))
    advance(rows.length)
  }

  // A list or purchase price of the same day gives way: removed, as those
  // two tables never change a price, and written anew.
  for (const rows of batches(plan.listPrices)) {
    const replaced = rows.flatMap((price) => (price.replaces === null ? [] : [price.replaces]))

    if (replaced.length > 0) {
      await tx.delete(listPrices).where(inArray(listPrices.id, replaced as ListPriceId[]))
    }

    await tx.insert(listPrices).values(
      rows.map((price) => ({
        tenantId,
        supplierArticleId: price.ownerId as SupplierArticleId,
        validFrom,
        unitPriceCents: price.cents,
        priceBase: price.priceBase,
        importId,
      })),
    )
    advance(rows.length)
  }

  for (const rows of batches(plan.purchasePrices)) {
    const replaced = rows.flatMap((price) => (price.replaces === null ? [] : [price.replaces]))

    if (replaced.length > 0) {
      await tx
        .delete(purchasePrices)
        .where(inArray(purchasePrices.id, replaced as PurchasePriceId[]))
    }

    await tx.insert(purchasePrices).values(
      rows.map((price) => ({
        tenantId,
        supplierArticleId: price.ownerId as SupplierArticleId,
        validFrom,
        unitPriceCents: price.cents,
        priceBase: price.priceBase,
        importId,
      })),
    )
    advance(rows.length)
  }

  // A selling price is never removed, only marked, so that a document of
  // that day still finds what it was priced at. Marked like the stamp would.
  for (const rows of batches(plan.sellingPrices)) {
    const replaced = rows.flatMap((price) => (price.replaces === null ? [] : [price.replaces]))

    if (replaced.length > 0) {
      await tx.execute(sql`
        update article_prices as p
           set deleted_at = now(), version = p.version + 1, updated_at = now(),
               updated_by = ${userId}, device_id = null, change_sequence = ${unnumbered}
         where p.id = any(${idArray(replaced)})`)
    }

    await tx.insert(articlePrices).values(
      rows.map((price) => ({
        id: price.id as ArticlePriceId,
        tenantId,
        articleId: price.ownerId as ArticleId,
        validFrom,
        unitPriceCents: price.cents,
        priceBase: price.priceBase,
        importId,
        ...stamp(),
      })),
    )
    // What each came from (#463), for the office only.
    await tx.insert(articlePriceOrigins).values(
      rows.map((price) => ({
        tenantId,
        articlePriceId: price.id as ArticlePriceId,
        purchaseCents: price.origin.purchaseCents,
        basisPoints: price.origin.basisPoints,
      })),
    )
    advance(rows.length)
  }

  await numberWhatDevicesHold(tx, tenantId, importId)
}

/** The number of a synced row no device holds, below every cursor. */
const unnumbered = 1

/**
 * Real numbers for the rows of this takeover whose article the devices hold:
 * first a placeholder below zero for each, then one run of the counter. Rows
 * of this takeover are the ones it wrote, with its import, and the selling
 * prices it marked as deleted, at the time of its transaction.
 */
async function numberWhatDevicesHold(
  tx: TenantTransaction,
  tenantId: TenantId,
  importId: ArticleImportId,
): Promise<void> {
  const held = idArray((await articlesOnDevices(tx)).articleIds)
  let placeholders = 0

  for (const [table, article] of [
    ['articles', 'id'],
    ['article_prices', 'article_id'],
  ] as const) {
    const marked = await tx.execute(sql`
      with ours as (
        select id, row_number() over (order by id) as n
          from ${sql.identifier(table)}
         where tenant_id = ${tenantId} and change_sequence = ${unnumbered}
           and (import_id = ${importId} or deleted_at = now())
           and ${sql.identifier(article)} = any(${held}))
      update ${sql.identifier(table)} as t
         set change_sequence = -(${placeholders} + ours.n)
        from ours
       where t.id = ours.id`)

    placeholders += marked.rowCount ?? 0
  }

  if (placeholders === 0) {
    return
  }

  // The run of numbers, and from here to the commit the counter row is held.
  const reserved = await tx.execute(sql`select reserve_sync_sequences(${placeholders}) as first`)
  const first = Number(reserved.rows[0]?.['first'])

  for (const table of ['articles', 'article_prices']) {
    await tx.execute(sql`
      update ${sql.identifier(table)}
         set change_sequence = ${first - 1} - change_sequence
       where tenant_id = ${tenantId} and change_sequence < 0`)
  }
}

/** The metals of these links, as the catalogue states them: base and weight, or the lines of a table. */
async function insertMetals(
  tx: TenantTransaction,
  tenantId: TenantId,
  metals: readonly {
    readonly linkId: string
    readonly metal: Metal
    readonly content: MetalContent
  }[],
): Promise<void> {
  const weighed = metals.flatMap(({ linkId, metal, content }) =>
    isScale(content)
      ? []
      : [
          {
            tenantId,
            supplierArticleId: linkId as SupplierArticleId,
            metal,
            baseEuros: content.baseEuros,
            gramsPerThousand: content.gramsPerThousand,
          },
        ],
  )
  // Up to 45 lines a table: cut again, so that one statement stays below its parameters.
  const lines = metals.flatMap(({ linkId, metal, content }) =>
    isScale(content)
      ? content.steps.map((step) => ({
          tenantId,
          supplierArticleId: linkId as SupplierArticleId,
          metal,
          kilograms: content.kilograms,
          per: content.per,
          fromEuros: step.fromEuros,
          toEuros: step.toEuros,
          cents: step.cents,
        }))
      : [],
  )

  if (weighed.length > 0) {
    await tx.insert(supplierArticleMetals).values(weighed)
  }

  for (const rows of batches(lines)) {
    await tx.insert(supplierArticleMetalScales).values([...rows])
  }
}
