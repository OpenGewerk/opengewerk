import { ConflictException, UnprocessableEntityException } from '@nestjs/common'
import {
  addressInOne,
  type CustomerId,
  type ImportHoldings,
  type ImportKind,
  importKindWords,
  type ImportValues,
  installationKindLabel,
  type IsoDate,
  lineUnitLabel,
  noHoldings,
  type PlannedRow,
  type SiteId,
  type TenantId,
  valueWords,
  type PriceBase,
  outgoingTableRows,
} from '@opengewerk/domain'
import {
  isUniqueViolation,
  type OutgoingTable,
  type TableCell,
  type TenantTransaction,
} from '@opengewerk/platform-server'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'

import {
  articleMarkups,
  articlePrices,
  articles,
  contacts,
  customers,
  installations,
  sites,
} from '../database/schema/index.js'
import { notRestricted } from '../privacy/customer-erasure.js'

/**
 * Master data taken over from a table, and taken away as one (#349). What a
 * row becomes is asked in `domain`; here is what is there already, and the
 * writing, all rows or none.
 */

/** The customers somebody may see: one restricted on a request for deletion is in no list (#1169). */
const inLists = and(isNull(customers.deletedAt), notRestricted(customers.id))

/** The columns of an address, of a customer or a site. */
const placeOf = <Table extends typeof customers | typeof sites>(table: Table) => ({
  street: table.street,
  houseNumber: table.houseNumber,
  postalCode: table.postalCode,
  city: table.city,
})

/** What the rows of a list are compared with and hang on; only what the kind asks for is read. */
export async function holdingsFor(
  tx: TenantTransaction,
  kind: ImportKind,
): Promise<ImportHoldings> {
  if (kind === 'articles') {
    return {
      ...noHoldings,
      articles: await tx
        .select({ number: articles.number, designation: articles.designation })
        .from(articles)
        .where(isNull(articles.deletedAt)),
    }
  }

  return {
    ...noHoldings,
    customers: await tx
      .select({
        id: customers.id,
        name: customers.name,
        email: customers.email,
        phone: customers.phone,
        street: customers.street,
        houseNumber: customers.houseNumber,
        postalCode: customers.postalCode,
        city: customers.city,
      })
      .from(customers)
      .where(inLists),
    contacts:
      kind !== 'contacts'
        ? []
        : (
            await tx
              .select({
                customerId: contacts.customerId,
                siteId: contacts.siteId,
                givenName: contacts.givenName,
                familyName: contacts.familyName,
              })
              .from(contacts)
              .where(isNull(contacts.deletedAt))
          ).flatMap(({ customerId, siteId, ...each }) => {
            // The people of a supplier are in no list here.
            const parentId = customerId ?? siteId

            return parentId === null ? [] : [{ ...each, parentId }]
          }),
    sites:
      kind === 'customers'
        ? []
        : await tx
            .select({
              id: sites.id,
              customerId: sites.customerId,
              designation: sites.designation,
              ...placeOf(sites),
            })
            .from(sites)
            .where(isNull(sites.deletedAt)),
    installations:
      kind !== 'installations'
        ? []
        : await tx
            .select({
              siteId: installations.siteId,
              kind: installations.kind,
              designation: installations.designation,
              serialNumber: installations.serialNumber,
            })
            .from(installations)
            .where(isNull(installations.deletedAt)),
  }
}

/** One import of a business at a time, so that the second compares with what the first wrote. */
export async function importLock(tx: TenantTransaction, tenantId: TenantId): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`data-import:${tenantId}`}, 0))`,
  )
}

/** Rows per statement: well under the 65,535 parameters PostgreSQL takes in one. */
const perStatement = 500

function inPieces<Row>(rows: readonly Row[]): Row[][] {
  const pieces: Row[][] = []

  for (let at = 0; at < rows.length; at += perStatement) {
    pieces.push(rows.slice(at, at + perStatement))
  }

  return pieces
}

const contactFrom = (values: ImportValues) => ({
  givenName: values['givenName'] as string | null,
  familyName: values['familyName'] as string,
  email: values['contactEmail'] as string | null,
  phone: values['contactPhone'] as string | null,
})

/**
 * Holds the customers and sites the rows hang on until they are written, and
 * with a site the customer it belongs to. One deleted meanwhile takes its
 * people with it and would miss the new ones: they would stay with nobody,
 * and no list would show them.
 */
async function holdParents(
  tx: TenantTransaction,
  rows: readonly PlannedRow[],
  planned: ImportHoldings,
): Promise<void> {
  const wanted = new Set<string>(
    rows.flatMap(({ parentId }) => (parentId === null ? [] : [parentId])),
  )
  const parents = [...wanted].sort()
  // As planned: a site that went to another customer since is not the one the row named.
  const owners = new Map<string, string>(
    planned.sites.filter(({ id }) => wanted.has(id)).map(({ id, customerId }) => [id, customerId]),
  )
  const there = new Set<string>()

  // One order over all of them, so that two that hold several never wait for each other.
  for (const ids of inPieces([...new Set([...parents, ...owners.values()])].sort())) {
    await tx
      .select({ id: customers.id })
      .from(customers)
      .where(inArray(customers.id, ids as CustomerId[]))
      .orderBy(asc(customers.id))
      .for('share')

    // Asked in a statement of its own: the one that waited for somebody who
    // restricted a customer still sees the requests of before.
    const those = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(and(inArray(customers.id, ids as CustomerId[]), inLists))

    those.forEach(({ id }) => there.add(id))
  }

  for (const ids of inPieces(parents)) {
    const those = await tx
      .select({ id: sites.id, customerId: sites.customerId })
      .from(sites)
      .where(and(inArray(sites.id, ids as SiteId[]), isNull(sites.deletedAt)))
      .orderBy(asc(sites.id))
      .for('share')

    those
      .filter(({ id, customerId }) => there.has(customerId) && owners.get(id) === customerId)
      .forEach(({ id }) => there.add(id))
  }

  if (!parents.every((id) => there.has(id))) {
    throw new ConflictException(
      'Einen Kunden oder ein Objekt aus der Liste gibt es inzwischen nicht mehr. Übernommen wurde nichts. Beim nächsten Versuch bleibt die Zeile außen vor.',
    )
  }
}

/** Writes the planned rows, in the transaction of the caller: all of them or none. */
export async function writeRows(
  tx: TenantTransaction,
  tenantId: TenantId,
  kind: ImportKind,
  rows: readonly PlannedRow[],
  planned: ImportHoldings,
  today: IsoDate,
): Promise<void> {
  await holdParents(tx, rows, planned)

  for (const piece of inPieces(rows)) {
    const each = piece.flatMap((row) =>
      row.values === null ? [] : [{ values: row.values, parentId: row.parentId }],
    )

    if (each.length === 0) {
      continue
    }

    switch (kind) {
      case 'customers': {
        const written = await tx
          .insert(customers)
          .values(
            each.map(({ values }) => {
              const {
                givenName: _given,
                familyName: _family,
                contactEmail: _email,
                contactPhone: _phone,
                ...own
              } = values

              return { ...own, tenantId } as unknown as typeof customers.$inferInsert
            }),
          )
          .returning({ id: customers.id })
        // Given back in the order they were handed in.
        const people = each.flatMap(({ values }, at) => {
          const customerId = written[at]?.id

          return values['familyName'] === null || customerId === undefined
            ? []
            : [{ ...contactFrom(values), customerId, tenantId }]
        })

        if (people.length > 0) {
          await tx.insert(contacts).values(people)
        }

        break
      }
      case 'contacts':
        await tx.insert(contacts).values(
          each.map(({ values, parentId }) => ({
            ...contactFrom(values),
            role: values['role'] as string | null,
            mobile: values['contactMobile'] as string | null,
            ...(values['atSite'] === true
              ? { siteId: parentId as never }
              : { customerId: parentId as never }),
            tenantId,
          })),
        )
        break
      case 'sites':
        await tx.insert(sites).values(
          each.map(
            ({ values, parentId }) =>
              ({
                ...values,
                customerId: parentId,
                tenantId,
              }) as unknown as typeof sites.$inferInsert,
          ),
        )
        break
      case 'installations':
        await tx.insert(installations).values(
          each.map(
            ({ values, parentId }) =>
              ({
                ...values,
                siteId: parentId,
                tenantId,
              }) as unknown as typeof installations.$inferInsert,
          ),
        )
        break
      case 'articles': {
        const written = await tx
          .insert(articles)
          .values(
            each.map(({ values }) => {
              const { priceCents: _price, priceBase: _per, ...own } = values

              return { ...own, tenantId } as unknown as typeof articles.$inferInsert
            }),
          )
          .returning({ id: articles.id })
          .catch((error: unknown) => {
            // Somebody entered one of the numbers in the office meanwhile.
            throw isUniqueViolation(error, 'articles_number_once')
              ? new ConflictException(
                  'Eine der Nummern hat inzwischen ein anderer Artikel. Übernommen wurde nichts. Beim nächsten Versuch bleibt die Zeile außen vor.',
                )
              : error
          })
        const prices = each.flatMap(({ values }, at) => {
          const articleId = written[at]?.id
          const unitPriceCents = values['priceCents']

          return typeof unitPriceCents !== 'number' || articleId === undefined
            ? []
            : [
                {
                  tenantId,
                  articleId,
                  validFrom: today,
                  unitPriceCents,
                  priceBase: values['priceBase'] as PriceBase,
                },
              ]
        })

        if (prices.length > 0) {
          await tx.insert(articlePrices).values(prices)
          // Typed by somebody, the price follows no markup, as one entered in the office.
          await tx.insert(articleMarkups).values(
            prices.map(({ articleId }) => ({
              tenantId,
              articleId,
              fixed: true,
              basisPoints: null,
            })),
          )
        }

        break
      }
    }
  }
}

// --- Out again ------------------------------------------------------------------------------

const day = (on: string | null): TableCell => (on === null ? null : { day: on as IsoDate })

/** How many lines go out as separated values: a catalogue of a wholesaler has more than a workbook takes here. */
export const mostLinesOut = 250_000

/**
 * The records of a kind as a table, under the names the import knows its
 * fields by: what went out comes back in without choosing a column. Only the
 * people of suppliers are left out, since suppliers have no list here. Asked
 * for is one line more than may go out, so that a larger catalogue is refused
 * before it is read.
 */
export async function exportOf(
  tx: TenantTransaction,
  kind: ImportKind,
  format: 'csv' | 'xlsx',
  today: IsoDate,
  maySites: boolean,
  most = format === 'csv' ? mostLinesOut : outgoingTableRows,
): Promise<OutgoingTable> {
  const { title, fields } = importKindWords[kind]
  const rows = await cellsOf(tx, kind, most + 1, today, maySites)

  if (rows.length > most) {
    throw new UnprocessableEntityException(
      format === 'csv'
        ? `Das sind mehr als ${most.toLocaleString('de-DE')} Zeilen, so viele passen nicht in eine Datei.`
        : `Das sind mehr als ${most.toLocaleString('de-DE')} Zeilen, so viele passen nicht in eine Excel-Datei. Eine CSV fasst ${mostLinesOut.toLocaleString('de-DE')}.`,
    )
  }

  return {
    name: title,
    columns: fields.map((field) => field.label),
    rows: rows.map((row) => fields.map((field) => row[field.key] ?? null)),
  }
}

type Cells = Readonly<Record<string, TableCell>>

async function cellsOf(
  tx: TenantTransaction,
  kind: ImportKind,
  most: number,
  today: IsoDate,
  maySites: boolean,
): Promise<readonly Cells[]> {
  switch (kind) {
    case 'customers': {
      const rows = await tx
        .select()
        .from(customers)
        .where(inLists)
        .orderBy(asc(customers.name), asc(customers.id))
        .limit(most)
      const words = valueWords['customers']?.['kind'] ?? {}

      // The people go out in a table of their own, since a customer can have several.
      return rows.map((row) => ({
        name: row.name,
        kind: words[row.kind] ?? row.kind,
        email: row.email,
        phone: row.phone,
        street: row.street,
        houseNumber: row.houseNumber,
        postalCode: row.postalCode,
        city: row.city,
        country: row.country,
        vatId: row.vatId,
        notes: row.notes,
      }))
    }
    case 'contacts': {
      const shown = {
        contact: contacts,
        customer: customers.name,
        customerAt: placeOf(customers),
      }
      const ofCustomers = await tx
        .select(shown)
        .from(contacts)
        .innerJoin(customers, eq(customers.id, contacts.customerId))
        .where(and(isNull(contacts.deletedAt), inLists))
        .orderBy(asc(customers.name), asc(contacts.familyName), asc(contacts.id))
        .limit(most)
      // A person of a site goes out with the site, and stays here with it:
      // without its site the row would come back in as one of the customer.
      const ofSites = maySites
        ? await tx
            .select({ ...shown, site: sites.designation, siteAt: placeOf(sites) })
            .from(contacts)
            .innerJoin(sites, eq(sites.id, contacts.siteId))
            .innerJoin(customers, eq(customers.id, sites.customerId))
            .where(and(isNull(contacts.deletedAt), isNull(sites.deletedAt), inLists))
            .orderBy(
              asc(customers.name),
              asc(sites.designation),
              asc(contacts.familyName),
              asc(contacts.id),
            )
            .limit(most)
        : []

      return [...ofCustomers.map((row) => ({ ...row, site: null, siteAt: {} })), ...ofSites].map(
        ({ contact, customer, customerAt, site, siteAt }) => ({
          customer,
          customerAddress: addressInOne(customerAt),
          site,
          siteAddress: addressInOne(siteAt),
          givenName: contact.givenName,
          familyName: contact.familyName,
          role: contact.role,
          contactEmail: contact.email,
          contactPhone: contact.phone,
          contactMobile: contact.mobile,
        }),
      )
    }
    case 'sites':
      return (
        await tx
          .select({ site: sites, customer: customers.name, customerAt: placeOf(customers) })
          .from(sites)
          .innerJoin(customers, eq(customers.id, sites.customerId))
          .where(and(isNull(sites.deletedAt), inLists))
          .orderBy(asc(customers.name), asc(sites.designation), asc(sites.id))
          .limit(most)
      ).map(({ site, customer, customerAt }) => ({
        customer,
        customerAddress: addressInOne(customerAt),
        designation: site.designation,
        street: site.street,
        houseNumber: site.houseNumber,
        postalCode: site.postalCode,
        city: site.city,
        country: site.country,
        notes: site.notes,
      }))
    case 'installations':
      return (
        await tx
          .select({
            installation: installations,
            site: sites.designation,
            siteAt: placeOf(sites),
            customer: customers.name,
            customerAt: placeOf(customers),
          })
          .from(installations)
          .innerJoin(sites, eq(sites.id, installations.siteId))
          .innerJoin(customers, eq(customers.id, sites.customerId))
          .where(and(isNull(installations.deletedAt), isNull(sites.deletedAt), inLists))
          .orderBy(
            asc(customers.name),
            asc(sites.designation),
            asc(installations.designation),
            asc(installations.id),
          )
          .limit(most)
      ).map(({ installation, site, siteAt, customer, customerAt }) => ({
        customer,
        customerAddress: addressInOne(customerAt),
        site,
        siteAddress: addressInOne(siteAt),
        kind: installationKindLabel[installation.kind],
        designation: installation.designation,
        manufacturer: installation.manufacturer,
        model: installation.model,
        serialNumber: installation.serialNumber,
        commissionedOn: day(installation.commissionedOn),
        warrantyEndsOn: day(installation.warrantyEndsOn),
        notes: installation.notes,
      }))
    case 'articles': {
      const rows = await tx
        .select({
          article: articles,
          // The price that applies today, as the list of articles shows it, with the number of units it is for:
          // divided by it, a cable at 4.50 for 100 metres would lose its cents.
          price: sql<{ readonly cents: number; readonly base: number } | null>`(
            select json_build_object('cents', p.unit_price_cents, 'base', p.price_base)
              from article_prices p
             where p.article_id = ${sql.identifier('articles')}.${sql.identifier('id')}
               and p.deleted_at is null
               and p.valid_from <= ${today}
             order by p.valid_from desc limit 1)`,
        })
        .from(articles)
        .where(isNull(articles.deletedAt))
        .orderBy(asc(articles.number))
        .limit(most)

      return rows.map(({ article, price }) => ({
        number: article.number,
        designation: article.designation,
        unit: lineUnitLabel[article.unit],
        price: price === null ? null : price.cents / 100,
        priceBase: price === null ? null : price.base,
        description: article.description,
        ean: article.ean,
        groupOfGoods: article.groupOfGoods,
      }))
    }
  }
}
