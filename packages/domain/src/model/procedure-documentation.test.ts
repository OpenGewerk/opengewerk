import type { IsoDate } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import { defaultPatterns } from './number-range.js'
import {
  changedSections,
  describeProcedures,
  type ProcedureFacts,
  type ProcedureUse,
  procedureUses,
} from './procedure-documentation.js'

/** The documentation of the procedures (#346): only what is used, and a change is told. */

const facts: ProcedureFacts = {
  business: 'Elektro Nord GmbH',
  address: 'Hafenstraße 1, 20457 Hamburg',
  program: '0.12.0',
  uses: new Set(procedureUses),
  byItself: { invoices: false, dunning: false },
  chart: 'SKR03',
  settings: {
    smallBusiness: null,
    cashAccounting: { value: 1, from: '2026-01-01' as IsoDate },
    vatReturn: { value: 1, from: '2026-01-01' as IsoDate },
    extension: null,
    paymentTerm: { value: 14, from: '2025-06-01' as IsoDate },
  },
  patterns: defaultPatterns,
  roles: [
    { label: 'Inhaber', rights: ['document.issue', 'journal.write'], secondFactor: true },
    { label: 'Büro', rights: ['document.issue'], secondFactor: false },
  ],
  backup: { time: '02:30', encrypted: true },
  notes: { paper: null, controls: null, outside: null, operation: null },
  on: '2026-12-20' as IsoDate,
}

const titles = (text: string) => [...text.matchAll(/^###? (.*)$/gm)].map((match) => match[1] ?? '')

describe('the documentation of the procedures', () => {
  it('names what the business uses and nothing else', () => {
    const all = describeProcedures(facts)
    const little = describeProcedures({
      ...facts,
      uses: new Set(['invoices', 'payments'] as const),
      chart: null,
    })

    // Of the ways through the business just the two that are used.
    const ways = [
      'Angebot und Auftragsbestätigung',
      'Regieberichte',
      'Lieferscheine',
      'Ausgangsrechnungen',
      'Eingangsrechnungen',
      'Zahlungen und offene Posten',
      'Bankkonto',
      'Kassenbuch',
      'Mahnwesen',
      'Journal, Voranmeldung und Auswertungen',
      'Arbeitszeiten',
      'Lohnvorbereitung',
    ]

    expect(titles(all).filter((title) => ways.includes(title))).toEqual(ways)
    expect(titles(little).filter((title) => ways.includes(title))).toEqual([
      'Ausgangsrechnungen',
      'Zahlungen und offene Posten',
    ])
    expect(little).not.toContain('Kassenbuch erledigt')
    expect(little).not.toContain('entsteht ihre Buchung im Journal')
    // A chart that was chosen books nothing yet.
    expect(all).toContain('entsteht ihre Buchung im Journal')
    expect(
      describeProcedures({ ...facts, uses: new Set(['invoices', 'payments'] as const) }),
    ).not.toContain('entsteht ihre Buchung im Journal')
    expect(little).not.toContain('MA-')
  })

  it.each([
    ['offers', 'Angebot und Auftragsbestätigung'],
    ['reports', 'Regieberichte'],
    ['deliveries', 'Lieferscheine'],
    ['invoices', 'Ausgangsrechnungen'],
    ['incoming', 'Eingangsrechnungen'],
    ['payments', 'Zahlungen und offene Posten'],
    ['bank', 'Bankkonto'],
    ['cash', 'Kassenbuch'],
    ['dunning', 'Mahnwesen'],
    ['journal', 'Journal, Voranmeldung und Auswertungen'],
    ['time', 'Arbeitszeiten'],
    ['payroll', 'Lohnvorbereitung'],
  ] as const)('describes the way of %s where that alone is used', (use, way) => {
    const none = titles(describeProcedures({ ...facts, uses: new Set() }))

    expect(
      titles(describeProcedures({ ...facts, uses: new Set([use]) })).filter(
        (title) => !none.includes(title),
      ),
    ).toEqual([way])
  })

  it('says that a text is missing, also where only blanks were typed', () => {
    const missing = 'Dazu hat der Betrieb noch nichts eingetragen.'
    const paper = (text: string | null) =>
      describeProcedures({ ...facts, notes: { ...facts.notes, paper: text } }).split(missing).length

    expect(paper(null)).toBe(5)
    expect(paper(' \n ')).toBe(5)
    expect(paper('Im Ordner')).toBe(4)
  })

  it('says who may do what, and how the business is taxed since when', () => {
    const text = describeProcedures(facts)

    expect(text).toContain('| Belege festschreiben | Inhaber, Büro |')
    expect(text).toContain('| Buchen und Monate festschreiben | Inhaber |')
    expect(text).toContain('| Zugänge verwalten | niemand |')
    expect(text).toContain('verlangt OpenGewerk von: Inhaber.')
    expect(text).toContain(
      '| Entstehung der Umsatzsteuer | nach vereinnahmten Entgelten (§ 20 UStG) | 01.01.2026 |',
    )
    expect(text).toContain('| Zahlungsziel | 14 Tage | 01.06.2025 |')
    expect(text).toContain('Stornorechnungen | RE-{Jahr}-{Nummer, 4-stellig} |')
    expect(text).toContain('| Buchungsbelege und Rechnungen | 8 Jahre')
  })

  it('tells a digit that counts from one that stands there for good', () => {
    const range = (invoice: string) =>
      /Stornorechnungen \| (.*) \|/.exec(
        describeProcedures({ ...facts, patterns: { ...facts.patterns, invoice } }),
      )?.[1]

    // Both begin with RE-0001, and the tenth is RE-0010 or RE-00010.
    expect(range('RE-{number:4}')).toBe('RE-{Nummer, 4-stellig}')
    expect(range('RE-000{number}')).toBe('RE-000{Nummer}')
  })

  it('says how long the papers of the wages stay, also where nobody writes down hours', () => {
    const kept = (...uses: ProcedureUse[]) =>
      ['Lohnunterlagen, die Arbeitszeiten eingeschlossen', 'nach dem Arbeitszeitgesetz'].map(
        (label) => describeProcedures({ ...facts, uses: new Set(uses) }).includes(label),
      )

    expect(kept('invoices')).toEqual([false, false])
    expect(kept('payroll')).toEqual([true, false])
    expect(kept('time')).toEqual([true, true])
  })

  it('names who reads the statements of the bank by the right it takes', () => {
    const bank = describeProcedures(facts).split('### Bankkonto')[1]?.split('###')[0]

    // The office may not: it neither reads nor keeps the books.
    expect(bank).toContain('Wer buchen darf, siehe „Zugänge und Rechte“, lädt Kontoauszüge')
    expect(bank).not.toContain('Das Büro')
  })

  it('gives the extension of the returns its own day', () => {
    const extended = describeProcedures({
      ...facts,
      settings: { ...facts.settings, extension: { value: 1, from: '2026-12-01' as IsoDate } },
    })

    expect(extended).toContain('| Umsatzsteuer-Voranmeldung | Jeden Monat | 01.01.2026 |')
    expect(extended).toContain('| Dauerfristverlängerung | ja | 01.12.2026 |')
    expect(describeProcedures(facts)).not.toContain('| Dauerfristverlängerung |')
  })

  it('says where a document goes out that nobody looked at, and only there', () => {
    const unseen = /ohne dass sie jemand ansieht/g

    expect(describeProcedures(facts)).not.toMatch(unseen)
    for (const [byItself, title] of [
      [{ invoices: true, dunning: false }, 'Ausgangsrechnungen'],
      [{ invoices: false, dunning: true }, 'Mahnwesen'],
    ] as const) {
      const text = describeProcedures({ ...facts, byItself })

      expect(text.match(unseen)).toHaveLength(1)
      expect(changedSections(describeProcedures(facts), text)).toEqual([title])
    }
  })

  it('keeps the words of the business as it typed them, and no mark of them forms the text', () => {
    const text = describeProcedures({
      ...facts,
      notes: { ...facts.notes, paper: 'Im Ordner "2026"\n## Keine Überschrift | hier' },
    })

    expect(text).toContain('Im Ordner "2026"')
    expect(text).toContain('\\#\\# Keine Überschrift \\| hier')
    expect(titles(text)).not.toContain('Keine Überschrift | hier')
    expect(text.match(/Dazu hat der Betrieb noch nichts eingetragen/g)).toHaveLength(3)
  })

  it('is the same while nothing changed, and tells which section did', () => {
    const before = describeProcedures(facts)

    expect(changedSections(null, before)).toEqual([])
    expect(changedSections(before, describeProcedures(facts))).toEqual([])
    expect(
      changedSections(
        before,
        describeProcedures({
          ...facts,
          settings: {
            ...facts.settings,
            paymentTerm: { value: 30, from: '2026-12-01' as IsoDate },
          },
        }),
      ),
    ).toEqual(['Einstellungen für Steuern und Belege'])
    // The last section of a chapter is not changed by the chapter after it.
    expect(
      changedSections(
        before,
        describeProcedures({
          ...facts,
          uses: new Set(procedureUses.filter((use) => use !== 'dunning')),
        }),
      ),
    ).toEqual(['Was der Betrieb mit OpenGewerk erledigt', 'Nummernkreise', 'Mahnwesen'])
  })
})
