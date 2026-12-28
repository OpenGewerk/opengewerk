import type {
  IsoDate,
  LineUnit,
  Metal,
  MetalContent,
  MetalScale,
  ScaleStep,
  PriceBase,
  SupplierId,
} from '@opengewerk/domain'
import type { TenantTransaction } from '@opengewerk/platform-server'
import { type SQL, sql } from 'drizzle-orm'

import type { HeldArticle, HeldLink, HeldMarkup, HeldPrice, Holdings } from './plan.js'

/**
 * What the business holds, as far as an import of one supplier needs to know
 * it (#297): its articles, the supplier's links, and the prices in effect on
 * the day the import's prices begin. Read in the transaction that plans, so
 * that the takeover plans against what it is about to write into.
 *
 * All articles and not only the supplier's, since a number is taken by any
 * article and an EAN finds any; where the files bring no article, only what
 * hangs off the links they name (`holdingsOf`).
 */

interface PriceRow {
  readonly id: string
  readonly owner: string
  readonly valid_from: string
  readonly cents: number
  readonly price_base: number
  readonly from_import: boolean
}

function heldPrices(rows: readonly Record<string, unknown>[]): Map<string, HeldPrice> {
  return new Map(
    (rows as unknown as readonly PriceRow[]).map((row) => [
      row.owner,
      {
        id: row.id,
        validFrom: row.valid_from as IsoDate,
        cents: Number(row.cents),
        priceBase: Number(row.price_base) as PriceBase,
        fromImport: row.from_import,
      },
    ]),
  )
}

/**
 * What the business holds that a plan compares with. `numbers` narrows it to
 * the links under those numbers of the supplier, their articles and their
 * prices (#297), for files with prices and deletions only (`numbersOnly`):
 * the price changes of a month need a few thousand links, and the whole
 * catalogue of a wholesaler took seconds to load and its memory twice, here
 * and in the thread that plans.
 */
export async function holdingsOf(
  tx: TenantTransaction,
  supplierId: SupplierId,
  validFrom: IsoDate,
  numbers: readonly string[] | null = null,
): Promise<Holdings> {
  // One parameter, whatever the count: a price file of a whole catalogue
  // names 700,000 numbers, ten times what a statement takes as parameters.
  const named = numbers === null ? null : sql`${sql.param([...numbers])}::text[]`
  const underThem = named === null ? sql`` : sql`and s.supplier_number = any(${named})`

  // A link without the supplier's number cannot be found by one; the oldest
  // where a number stands twice.
  const linkRows = await tx.execute(sql`
    select s.id, s.article_id, s.supplier_number, s.discount_group, s.main
      from supplier_articles s
     where s.supplier_id = ${supplierId}
       and s.supplier_number is not null ${underThem}
     order by s.created_at desc, s.id desc`)

  // By their ids and not by a join: right after an import the database knows
  // nothing of the rows it wrote, and went through every link anew for every
  // article, until the time limit ended the next file with prices (#1372).
  // And by the ids of the links and not by their numbers again: a link that
  // somebody gave another number meanwhile was left without its metals.
  const idsOf = (key: 'id' | 'article_id') =>
    sql`any(${sql.param(linkRows.rows.map((row) => row[key]))}::uuid[])`
  const ofLinks = (column: SQL) =>
    named === null
      ? sql`${column} in (select s.id from supplier_articles s where s.supplier_id = ${supplierId})`
      : sql`${column} = ${idsOf('id')}`
  const ofArticles = (column: SQL) =>
    named === null ? sql`` : sql`and ${column} = ${idsOf('article_id')}`

  // Whether an article has a main supplier already (#463): a link added to
  // one that has none becomes the main one, by the trigger of 0099.
  const articleRows = await tx.execute(sql`
    select a.id, a.number, a.designation, a.unit, a.ean, s.id is not null as supplied
      from articles a
      left join supplier_articles s on s.article_id = a.id and s.main
     where a.deleted_at is null ${ofArticles(sql`a.id`)}
     order by a.created_at, a.id`)

  const articles = new Map<string, HeldArticle>(
    articleRows.rows.map((row) => [
      row['id'] as string,
      {
        id: row['id'] as string,
        number: row['number'] as string,
        designation: row['designation'] as string,
        unit: row['unit'] as LineUnit,
        ean: (row['ean'] as string | null) ?? null,
        supplied: row['supplied'] === true,
      },
    ]),
  )

  // The metals of the links stand beside them since #462, each in a row of its
  // own, and so do the lines of a table (#798). Read by themselves and put
  // together here for the same reason: gathered in the statement of the links
  // they were gone through anew for every link. Both in one statement, which
  // sees one moment: somebody who turned a table into a base and a weight
  // between two of them left the metal out of both.
  const metalRows = await tx.execute(sql`
    select m.supplier_article_id as link, false as scaled, m.metal, m.base_euros, m.grams_per_thousand,
           null as kilograms, null as per, null as from_euros, null as to_euros, null as cents
      from supplier_article_metals m
     where ${ofLinks(sql`m.supplier_article_id`)}
     union all
    select c.supplier_article_id, true, c.metal, null, null,
           c.kilograms, c.per, c.from_euros, c.to_euros, c.cents
      from supplier_article_metal_scales c
     where ${ofLinks(sql`c.supplier_article_id`)}
     order by metal, from_euros`)
  const weighed = metalRows.rows.filter((row) => row['scaled'] !== true)
  const scaleLines = metalRows.rows.filter((row) => row['scaled'] === true)
  const weighedOf = byLink(weighed, (row): WeighedMetal => [
    row['metal'] as Metal,
    row['base_euros'] as number,
    row['grams_per_thousand'] as number,
  ])
  const linesOf = byLink(scaleLines, (row): ScaleLine => [
    row['metal'] as Metal,
    row['kilograms'] as 1 | 100,
    row['per'] as PriceBase,
    row['from_euros'] as number,
    row['to_euros'] as number,
    row['cents'] as number,
  ])

  const links = new Map<string, HeldLink>(
    linkRows.rows.map((row) => [
      row['supplier_number'] as string,
      {
        id: row['id'] as string,
        articleId: row['article_id'] as string,
        supplierNumber: row['supplier_number'] as string,
        discountGroup: (row['discount_group'] as string | null) ?? null,
        metals: metalsOfLink(
          weighedOf.get(row['id'] as string) ?? [],
          linesOf.get(row['id'] as string) ?? [],
        ),
        main: row['main'] === true,
      },
    ]),
  )

  const listPrices = await tx.execute(sql`
    select distinct on (p.supplier_article_id)
           p.id, p.supplier_article_id as owner, p.valid_from::text as valid_from,
           p.unit_price_cents as cents, p.price_base, p.import_id is not null as from_import
      from list_prices p
     where ${ofLinks(sql`p.supplier_article_id`)}
       and p.valid_from <= ${validFrom}
     order by p.supplier_article_id, p.valid_from desc`)

  const purchasePrices = await tx.execute(sql`
    select distinct on (p.supplier_article_id)
           p.id, p.supplier_article_id as owner, p.valid_from::text as valid_from,
           p.unit_price_cents as cents, p.price_base, p.import_id is not null as from_import
      from purchase_prices p
     where ${ofLinks(sql`p.supplier_article_id`)}
       and p.valid_from <= ${validFrom}
     order by p.supplier_article_id, p.valid_from desc`)

  const sellingPrices = await tx.execute(sql`
    select distinct on (p.article_id)
           p.id, p.article_id as owner, p.valid_from::text as valid_from,
           p.unit_price_cents as cents, p.price_base, p.import_id is not null as from_import
      from article_prices p
     where p.deleted_at is null
       and p.valid_from <= ${validFrom} ${ofArticles(sql`p.article_id`)}
     order by p.article_id, p.valid_from desc`)

  // What the articles say about their selling prices (#463): only those
  // that are fixed or have a markup of their own have a row.
  const markupRows = await tx.execute(sql`
    select article_id, fixed, basis_points from article_markups
     where true ${ofArticles(sql`article_id`)}`)

  const articleMarkups = new Map<string, HeldMarkup>(
    markupRows.rows.map((row) => [
      row['article_id'] as string,
      {
        fixed: row['fixed'] === true,
        basisPoints: row['basis_points'] === null ? null : Number(row['basis_points']),
      },
    ]),
  )

  return {
    articles,
    links,
    articleMarkups,
    listPrices: heldPrices(listPrices.rows),
    purchasePrices: heldPrices(purchasePrices.rows),
    sellingPrices: heldPrices(sellingPrices.rows),
  }
}

/** A metal of a link by base and weight, as its row holds it. */
type WeighedMetal = readonly [Metal, number, number]

/** A line of the table of a metal, as its row holds it. */
type ScaleLine = readonly [Metal, 1 | 100, PriceBase, number, number, number]

/** The rows of the links, by the link they belong to, in the order they came. */
function byLink<Held>(
  rows: readonly Record<string, unknown>[],
  held: (row: Record<string, unknown>) => Held,
): Map<string, Held[]> {
  const found = new Map<string, Held[]>()

  for (const row of rows) {
    const link = row['link'] as string
    const ofIt = found.get(link)

    if (ofIt) {
      ofIt.push(held(row))
    } else {
      found.set(link, [held(row)])
    }
  }

  return found
}

/**
 * The metals of a link: base and weight, and the table of a metal without
 * them (#798), whose lines come from the lowest bound on.
 */
function metalsOfLink(
  weighed: readonly WeighedMetal[],
  lines: readonly ScaleLine[],
): Map<Metal, MetalContent> {
  const metals = new Map<Metal, MetalContent>(
    weighed.map(([metal, baseEuros, gramsPerThousand]) => [
      metal,
      { baseEuros: Number(baseEuros), gramsPerThousand: Number(gramsPerThousand) },
    ]),
  )
  const scales = new Map<Metal, MetalScale & { readonly steps: ScaleStep[] }>()

  for (const [metal, kilograms, per, fromEuros, toEuros, cents] of lines) {
    const step = { fromEuros: Number(fromEuros), toEuros: Number(toEuros), cents: Number(cents) }
    const held = scales.get(metal)

    if (held) {
      held.steps.push(step)
    } else {
      scales.set(metal, {
        kilograms: Number(kilograms) as 1 | 100,
        per: Number(per) as PriceBase,
        steps: [step],
      })
    }
  }

  for (const [metal, scale] of scales) {
    if (!metals.has(metal)) {
      metals.set(metal, scale)
    }
  }

  return metals
}
