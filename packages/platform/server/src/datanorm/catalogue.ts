import {
  eanProblem,
  type DatanormUnit,
  type Metal,
  type MetalContent,
  type MetalScale,
  metalNames,
  type PriceBase,
} from '@opengewerk/platform-domain'

import {
  type ArticleRecord,
  type Header,
  headerOf,
  type LineProblem,
  type PriceKind,
  recordOf,
  type TableLine,
} from './records.js'
import { unitOf } from './units.js'

/**
 * What the files of one supplier say (#297), read and put together, before a
 * single row is written: the articles with their texts, prices and groups,
 * the price changes of a price file, the articles to delete, and every line
 * that could not be read. A delivery is often several files, the articles in
 * DATANORM.001, the prices in DATPREIS.001, the groups in DATANORM.WRG and
 * the discounts in DATANORM.RAB, and they are read in that order.
 */

export interface CatalogueArticle {
  /** The supplier's number, which the next file finds the article by. */
  readonly number: string
  /** The line of the file, for the preview. */
  readonly file: string
  readonly line: number
  readonly processing: 'new' | 'change'
  /** Both short text lines, the second usually the type. */
  readonly designation: string
  /** Dimension text and long text, a line each. */
  readonly description: string | null
  readonly unit: DatanormUnit
  /** As the file writes it, when it was not recognised. */
  readonly unknownUnit: string | null
  readonly price: {
    readonly kind: PriceKind
    readonly cents: number
    readonly priceBase: PriceBase
  } | null
  readonly discountGroup: string | null
  /** The group of goods by name, where the file names it, else by its code. */
  readonly groupOfGoods: string | null
  readonly ean: string | null
  /**
   * The metals the delivery states for the article, null for one it says the
   * article has none of; a metal it says nothing about is missing, and the
   * link keeps what it has (#782). The second record states copper, a Z
   * record with base and weight states its metal and goes before it. A
   * surcharge table in cents states its metal as well (#798), before the
   * second record and after a Z record with base and weight. A table in
   * percent, one that cannot be read, or a Z record that is not read, states
   * nothing that is read, and an article with one for a metal keeps that metal
   * as it is: the second records of the Z variant of Rexel name no copper at
   * all, and a weight from another delivery or from the office's hand is not
   * taken away.
   */
  readonly metals: ReadonlyMap<Metal, MetalContent | null>
}

export interface CatalogueFile {
  readonly name: string
  readonly text: string
}

export interface Catalogue {
  readonly header: Header | null
  readonly articles: ReadonlyMap<string, CatalogueArticle>
  /** New prices from a price file, by the supplier's number. */
  readonly priceChanges: ReadonlyMap<
    string,
    {
      readonly kind: PriceKind
      readonly cents: number
      readonly file: string
      readonly line: number
    }
  >
  /** The numbers the supplier no longer sells. */
  readonly deletions: ReadonlySet<string>
  readonly problems: readonly (LineProblem & { readonly file: string })[]
  /** Kinds of record not taken over, by letter, and how many lines. */
  readonly ignored: ReadonlyMap<string, number>
  /** How many articles of the delivery bring a surcharge table that is not taken over, per metal (#782, #798). */
  readonly metalTables: ReadonlyMap<Metal, number>
  /** How many lines each file had, the header included. */
  readonly lines: number
}

interface Pending {
  article: ArticleRecord & { readonly file: string }
  ean: string | null
  /** The line of the second record, which the EAN came in. */
  eanLine: number
  group: string
  metals: Map<Metal, MetalContent | null>
  /** The metals a Z record gave, which the second record does not change. */
  fromZ: Set<Metal>
  /** The lines of a surcharge table by metal, null for one that is not read. */
  tables: Map<Metal, TableLine[] | null>
  /** The metals of a Z record that is not read. */
  unread: Set<Metal>
  /** The metals the supplier takes a surcharge back of, each told once. */
  gone: Set<Metal>
  dimension: { index: number; text: string }[]
}

/**
 * The most lines of a table that are read. A supplier writes about fifty; one
 * without an end would hold up every import that comes after it.
 */
const mostTableLines = 1_000

/**
 * The surcharge table of the lines of an article and a metal, from the
 * lowest bound on, or null where they do not make one: of two masses, with
 * steps that overlap, or for an article without a price unit.
 */
function scaleOf(lines: readonly TableLine[], per: PriceBase | null): MetalScale | null {
  const [first] = lines

  if (first === undefined || per === null) {
    return null
  }

  const steps = lines
    .map(({ fromEuros, toEuros, cents }) => ({ fromEuros, toEuros, cents }))
    .toSorted((left, right) => left.fromEuros - right.fromEuros)
  const apart = steps.every(
    (step, at) => at === 0 || (steps[at - 1]?.toEuros ?? 0) <= step.fromEuros,
  )

  return apart && lines.every((line) => line.kilograms === first.kilograms)
    ? { kilograms: first.kilograms, per, steps }
    : null
}

/** The lines of a text, whatever ends them, without the end-of-file byte of DOS. */
function linesOf(text: string): string[] {
  let end = text.length

  while (end > 0 && text.charCodeAt(end - 1) === endOfFile) {
    end -= 1
  }

  return text.slice(0, end).split(/\r\n|\n|\r/)
}

/** SUB, which DOS wrote at the end of a text file. */
const endOfFile = 0x1a

/** Reads the files of one delivery into one catalogue. */
export function readCatalogue(files: readonly CatalogueFile[]): Catalogue {
  let header: Header | null = null
  const pending = new Map<string, Pending>()
  const groupNames = new Map<string, string>()
  const priceChanges = new Map<
    string,
    { kind: PriceKind; cents: number; file: string; line: number }
  >()
  const deletions = new Set<string>()
  const problems: (LineProblem & { file: string })[] = []
  const ignored = new Map<string, number>()
  let lines = 0

  for (const file of files) {
    const all = linesOf(file.text)

    for (const [index, text] of all.entries()) {
      const line = index + 1

      lines += text === '' ? 0 : 1

      if (text.startsWith('V')) {
        const found = headerOf(text, line)

        if (found.version !== '04') {
          problems.push({
            file: file.name,
            line,
            reason:
              found.version === '05'
                ? 'Die Datei ist DATANORM 5. Gelesen wird bisher DATANORM 4.'
                : `Die Datei nennt die Fassung "${found.version}". Gelesen wird DATANORM 4.`,
          })

          // A file of another version is not read at all: its fields sit
          // elsewhere, and reading it anyway would fill articles with rubbish.
          break
        }

        header ??= found
        continue
      }

      const record = recordOf(text, line)

      if (record === null) {
        continue
      }

      if (!('kind' in record)) {
        problems.push({ ...record, file: file.name })
        continue
      }

      switch (record.kind) {
        case 'article':
          if (record.processing === 'delete') {
            deletions.add(record.number)
            pending.delete(record.number)
          } else {
            pending.set(record.number, {
              article: { ...record, file: file.name },
              ean: null,
              eanLine: record.line,
              group: '',
              metals: new Map(),
              fromZ: new Set(),
              tables: new Map(),
              unread: new Set(),
              gone: new Set(),
              dimension: [],
            })
          }

          break

        case 'extra': {
          // The second record of an article follows its first one; one for an
          // article this delivery does not bring changes nothing here.
          const entry = pending.get(record.number)

          if (entry) {
            entry.ean = record.ean === '' ? null : record.ean
            entry.eanLine = record.line
            entry.group = record.group

            if (record.copper === 'unreadable') {
              problems.push({
                file: file.name,
                line: record.line,
                reason: `Die Kupferangaben von ${record.number} sind nicht zu lesen und werden nicht übernommen.`,
              })
            } else if (!entry.fromZ.has('copper')) {
              entry.metals.set('copper', record.copper)
            }
          }

          break
        }

        case 'metal': {
          // A Z record follows the records of its article, as the second one does.
          const entry = pending.get(record.number)

          if (!entry) {
            break
          }

          if (typeof record.content === 'string') {
            const name = metalNames[record.metal]

            entry.unread.add(record.metal)
            problems.push({
              file: file.name,
              line: record.line,
              reason:
                record.content === 'other-quantity'
                  ? `Die Angaben zu ${name} von ${record.number} beziehen sich auf eine andere Menge und werden nicht übernommen.`
                  : record.content === 'full'
                    ? `Das Gewicht an ${name} von ${record.number} füllt das Feld und wird nicht übernommen.`
                    : `Die Angaben zu ${name} von ${record.number} sind nicht zu lesen und werden nicht übernommen.`,
            })
          } else {
            entry.metals.set(record.metal, record.content)
            entry.fromZ.add(record.metal)
          }

          break
        }

        case 'metal-table': {
          const entry = pending.get(record.number)
          const lines = entry?.tables.get(record.metal)

          if (!entry || lines === null) {
            break
          }

          if (typeof record.step === 'string' || lines?.length === mostTableLines) {
            entry.tables.set(record.metal, null)
          } else if (lines === undefined) {
            entry.tables.set(record.metal, [record.step])
          } else {
            lines.push(record.step)
          }

          break
        }

        case 'metal-gone': {
          // Nothing describes whether another record stands for it from now on,
          // so nothing is taken away, and the business is told, once for a table
          // of many lines.
          const entry = pending.get(record.number)

          if (entry && !entry.gone.has(record.metal)) {
            entry.gone.add(record.metal)
            problems.push({
              file: file.name,
              line: record.line,
              reason: `Der Katalog löscht einen Zuschlag für ${metalNames[record.metal]} von ${record.number}. Der Import übernimmt das nicht, bitte die Metallangabe am Artikel prüfen.`,
            })
          }

          break
        }

        case 'dimension': {
          const entry = pending.get(record.key)

          if (entry) {
            entry.dimension.push(...record.lines)
          }

          break
        }

        case 'long-text':
          // Long texts are not taken over (decided on 28.09.2026): a supplier
          // that sends them writes them without umlauts, cut mid-word after 40
          // characters. Counted with the records not read.
          ignored.set('T', (ignored.get('T') ?? 0) + 1)
          break

        case 'prices':
          for (const change of record.changes) {
            priceChanges.set(change.number, {
              kind: change.kind,
              cents: change.cents,
              file: file.name,
              line,
            })
          }

          break

        case 'group':
          groupNames.set(
            record.group === '' ? record.mainGroup : `${record.mainGroup}:${record.group}`,
            record.name,
          )
          break

        case 'discount':
          // The names of the discount groups; their rates come with
          // purchasing and costing in Phase 4 (decided on 27.09.2026).
          break

        case 'ignored':
          ignored.set(record.letter, (ignored.get(record.letter) ?? 0) + 1)
          break
      }
    }
  }

  const articles = new Map<string, CatalogueArticle>()
  const metalTables = new Map<Metal, number>()

  for (const [number, entry] of pending) {
    const { article, ean, eanLine, group, metals, fromZ, tables, unread, gone, dimension } = entry

    const notRead = new Set([...unread, ...gone])

    // A table in cents states the metal, unless a Z record with base and
    // weight did; a table that is not read counts for the preview.
    for (const [metal, lines] of tables) {
      if (fromZ.has(metal)) {
        continue
      }

      const scale = lines === null ? null : scaleOf(lines, article.price?.priceBase ?? null)

      if (scale === null) {
        metalTables.set(metal, (metalTables.get(metal) ?? 0) + 1)
        notRead.add(metal)
      } else {
        metals.set(metal, scale)
      }
    }

    // A table not read, an unread Z record or one that takes a surcharge back
    // names the metal; the second record's "none" does not take away what the
    // link holds for it.
    for (const metal of notRead) {
      if (!fromZ.has(metal) && metals.get(metal) === null) {
        metals.delete(metal)
      }
    }

    const { unit, known } = unitOf(article.unit)
    const text = [...dimension]
      .sort((left, right) => left.index - right.index)
      .map((entry) => entry.text)
      .filter((entry) => entry !== '')
    const validEan = ean !== null && eanProblem(ean) === null ? ean : null

    if (ean !== null && validEan === null) {
      problems.push({
        file: article.file,
        line: eanLine,
        reason: `Die EAN von ${number} stimmt nicht und wird nicht übernommen.`,
      })
    }

    // A group by its name where the group file has one, the group of the
    // second record before the main group of the first.
    const groupKey = group !== '' ? `${article.mainGroup}:${group}` : article.mainGroup
    const groupOfGoods =
      groupNames.get(groupKey) ??
      (group !== '' ? groupNames.get(article.mainGroup) : undefined) ??
      (group !== '' ? group : article.mainGroup !== '' ? article.mainGroup : null)

    articles.set(number, {
      number,
      file: article.file,
      line: article.line,
      processing: article.processing === 'change' ? 'change' : 'new',
      designation: [article.shortText1, article.shortText2].filter((part) => part !== '').join(' '),
      description: text.length > 0 ? text.join('\n') : null,
      unit,
      unknownUnit: known ? null : article.unit,
      price: article.price,
      discountGroup: article.discountGroup === '' ? null : article.discountGroup,
      groupOfGoods,
      ean: validEan,
      metals,
    })
  }

  return { header, articles, priceChanges, deletions, problems, ignored, metalTables, lines }
}
