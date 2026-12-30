import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import {
  auditCsv,
  auditIndex,
  auditTable,
  auditTableKeys,
  auditTables,
  taxAuditProblem,
} from './tax-audit.js'

/** The files an auditor is handed (#345), and the days an audit may have. */

const today = '2026-12-20' as IsoDate

describe('a table as a file', () => {
  const payments = auditTable('payments')

  it('writes amounts with a comma, days as they are written here, and texts in quotes', () => {
    if (payments === undefined) {
      throw new Error('There is no table of the payments')
    }

    const [, ...rows] = auditCsv(payments, [
      {
        id: 'p-1',
        receivedOn: '2026-11-03',
        customer: 'c-1',
        customerName: 'Familie "Berg"; Süd\nHinterhaus',
        amount: 119_005,
        account: 'Bank',
        reversedOn: null,
      },
      {
        id: 'p-2',
        receivedOn: '2026-11-04',
        customer: 'c-1',
        customerName: 'Berg',
        amount: -7,
        account: 'Kasse',
        reversedOn: '2026-11-05',
      },
    ]).split('\r\n')

    expect(rows).toEqual([
      '"p-1";03.11.2026;"c-1";"Familie ""Berg""; Süd Hinterhaus";1190,05;"Bank";',
      '"p-2";04.11.2026;"c-1";"Berg";-0,07;"Kasse";05.11.2026',
      '',
    ])
  })
})

describe('a text a table program would run', () => {
  it('stays a text in the file, and an amount stays an amount', () => {
    const payments = auditTable('payments')

    if (payments === undefined) {
      throw new Error('There is no table of the payments')
    }

    for (const [name, written] of [
      ['=1+1', "'=1+1"],
      ['+49 GmbH', "'+49 GmbH"],
      ['-Nord-', "'-Nord-"],
      ['@Süd', "'@Süd"],
      ['\n=1+1', "' =1+1"],
      ['Nord-Süd', 'Nord-Süd'],
    ]) {
      expect(auditCsv(payments, [{ customerName: name ?? '', amount: -7 }]).split('\r\n')[1]).toBe(
        `;;;"${written ?? ''}";-0,07;;`,
      )
    }
  })
})

describe('the description of the files', () => {
  const index = auditIndex({
    business: 'Elektro & Söhne <GmbH>',
    place: 'Edingen',
    period: { from: '2025-01-01' as IsoDate, until: '2025-12-31' as IsoDate },
    madeOn: today,
  })

  it('has no control character, which would keep it from being read', () => {
    const named = auditIndex({
      business: 'Elektro\u000b Nord\nGmbH',
      place: 'Edingen\u0000',
      period: { from: '2025-01-01' as IsoDate, until: '2025-12-31' as IsoDate },
      madeOn: today,
    })

    expect(named).toContain('<Name>Elektro  Nord GmbH</Name>')
    expect(named).toContain('<Location>Edingen </Location>')
  })

  it('names every table once, with its days and what its columns are', () => {
    expect([...index.matchAll(/<URL>([^<]*)<\/URL>/g)].map((match) => match[1])).toEqual(
      auditTableKeys.map((key) => `${key}.csv`),
    )
    expect(index.match(/<From>01\.01\.2025<\/From><To>31\.12\.2025<\/To>/g)).toHaveLength(
      auditTables.length,
    )

    for (const table of auditTables) {
      const told = index.slice(index.indexOf(`<URL>${table.key}.csv</URL>`)).split('</Table>')[0]
      const kinds = [
        ...(told ?? '').matchAll(/<Variable(PrimaryKey|Column)><Name>([^<]*)<\/Name>/g),
      ].map((match) => [match[2], match[1]])
      const expected = table.columns.map(({ key, label }) => [
        label,
        table.primaryKey.includes(key) ? 'PrimaryKey' : 'Column',
      ])

      expect([table.key, kinds]).toEqual([table.key, expected])
    }

    expect(index).toContain(
      '<VariableColumn><Name>Betrag</Name><Numeric><Accuracy>2</Accuracy></Numeric></VariableColumn>',
    )
    expect(index).toContain('<Name>Elektro &amp; Söhne &lt;GmbH&gt;</Name>')
  })

  it('refers only to tables and columns there are', () => {
    const names = [...index.matchAll(/<\/URL>\s*<Name>([^<]*)<\/Name>/g)].map((match) => match[1])

    expect(names).toHaveLength(auditTables.length)

    for (const table of auditTables) {
      // By the names that stand in the description, not by the keys of the code.
      const told = index.slice(index.indexOf(`<URL>${table.key}.csv</URL>`)).split('</Table>')[0]
      const references = [
        ...(told ?? '').matchAll(
          /<ForeignKey><Name>([^<]*)<\/Name>\s*<References>([^<]*)<\/References><\/ForeignKey>/g,
        ),
      ].map((match) => [match[1], match[2], names.includes(match[2])])

      expect([table.key, references]).toEqual([
        table.key,
        table.references.map(({ column, table: to }) => [
          table.columns.find((each) => each.key === column)?.label,
          auditTable(to)?.title,
          true,
        ]),
      ])
      const keys = table.columns.map((column) => column.key)

      expect(new Set(keys).size).toBe(keys.length)
      expect(table.primaryKey.filter((key) => !keys.includes(key))).toEqual([])

      for (const { column, table: to } of table.references) {
        // A reference names the one column the other table is known by.
        expect([table.key, keys.includes(column), auditTable(to)?.primaryKey.length]).toEqual([
          table.key,
          true,
          1,
        ])
      }
    }
  })
})

describe('the days of an audit', () => {
  it('have an order, and an access that is not over yet', () => {
    const days = { from: '2025-01-01', until: '2025-12-31', openUntil: today }

    expect(taxAuditProblem(days, today)).toBeNull()
    expect(taxAuditProblem({ ...days, until: '2024-12-31' }, today)).toContain('vor seinem Anfang')
    expect(taxAuditProblem({ ...days, from: '2025-02-30' }, today)).toContain('ersten')
    expect(taxAuditProblem({ ...days, from: '0000-01-01' }, today)).toContain('ersten')
    expect(taxAuditProblem({ ...days, until: '2025-02-28' }, today)).toBeNull()
    expect(taxAuditProblem({ ...days, until: '2025-02-30' }, today)).toContain('ersten')
    expect(taxAuditProblem({ ...days, openUntil: '2027-02-28' }, today)).toBeNull()
    expect(taxAuditProblem({ ...days, openUntil: '2027-02-30' }, today)).toContain('Zugang')
    expect(taxAuditProblem({ ...days, openUntil: '2026-12-19' }, today)).toContain('schon vorbei')
    expect(taxAuditProblem({ ...days, openUntil: '' }, today)).toContain('Zugang')
  })
})
