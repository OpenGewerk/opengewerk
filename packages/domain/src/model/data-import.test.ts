import {
  cellText,
  suggestedMapping,
  tableColumns,
  tableHeadKey,
  tableRecords,
} from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import {
  centsOfCell,
  type ImportHoldings,
  type ImportKind,
  importKinds,
  importKindWords,
  likelyAmong,
  likelySameCustomer,
  noHoldings,
  planImport,
} from './data-import.js'
import { lineUnits } from './document-line.js'
import { lineUnitLabel } from './value-words.js'

/** Master data from a table (#349): what a row becomes, what is refused, and what is there already. */

/** A list as somebody keeps it, with the columns found by their names. */
function plan(
  kind: ImportKind,
  rows: readonly (readonly string[])[],
  there: Partial<ImportHoldings> = {},
) {
  const sheet = { name: '', rows }
  const mapping = suggestedMapping(tableColumns(sheet), importKindWords[kind].fields)

  return planImport(kind, tableRecords(sheet, mapping), { ...noHoldings, ...there })
}

const berg = {
  id: 'c-1',
  name: 'Familie Berg',
  email: 'anna@berg.example',
  phone: '040 123 456',
  street: 'Hafenstraße',
  houseNumber: '12',
  postalCode: '20457',
}

describe('a list of customers', () => {
  it('becomes customers, with street and number taken apart and the kind read off the name', () => {
    const rows = plan('customers', [
      ['Kunde', 'Straße', 'PLZ', 'Ort', 'Land', 'Mail', 'Vorname', 'Nachname'],
      [
        'Müller & Söhne GmbH',
        'Am Deich 4a',
        '21129',
        'Hamburg',
        'Deutschland',
        'info@mueller.example',
        'Ute',
        'Müller',
      ],
      ['Greta Öztürk', 'Straße des 17. Juni', '10785', 'Berlin', '', '', '', ''],
    ])

    expect(rows.map((row) => row.state)).toEqual(['new', 'new'])
    expect(rows[0]?.values).toMatchObject({
      name: 'Müller & Söhne GmbH',
      kind: 'business',
      isBusiness: true,
      street: 'Am Deich',
      houseNumber: '4a',
      country: 'DE',
      familyName: 'Müller',
    })
    expect(rows[1]?.values).toMatchObject({
      kind: 'private',
      isBusiness: false,
      street: 'Straße des 17. Juni',
      houseNumber: null,
      familyName: null,
    })
  })

  it('names the line and the reason of a row it cannot take, and takes the others', () => {
    const rows = plan('customers', [
      ['Name', 'E-Mail', 'Art', 'Land'],
      ['', 'ohne@name.example', '', ''],
      ['Anna', 'keine adresse', '', ''],
      ['Bert', '', 'Verein', ''],
      ['Cora', '', '', 'Wunderland'],
      ['Dora', '', 'Hausverwaltung', 'AT'],
    ])

    expect(rows.map((row) => [row.line, row.state])).toEqual([
      [2, 'refused'],
      [3, 'refused'],
      [4, 'refused'],
      [5, 'refused'],
      [6, 'new'],
    ])
    expect(rows.map((row) => row.reason)).toEqual([
      '„Name“ fehlt.',
      '„keine adresse“ ist keine E-Mail-Adresse.',
      expect.stringContaining('Die Art „verein“ gibt es nicht'),
      expect.stringContaining('Das Land steht als Ländercode'),
      null,
    ])
  })

  it('finds one that is there by its address, its number or its name in the same house', () => {
    const rows = plan(
      'customers',
      [
        ['Name', 'E-Mail', 'Telefon', 'Straße', 'PLZ'],
        ['A. Berg', 'Anna@Berg.example', '', '', ''],
        ['Berg', '', '+49 40 123456', '', ''],
        ['Anna Berg', '', '', 'Hafenstr. 12', '20457'],
        ['Anna Berg', '', '', 'Hafenstr. 12', '99999'],
        ['Krause', '', '', 'Hafenstr. 12', '20457'],
        ['Krause', '', '', 'Hafenstraße 12', '20457'],
      ],
      { customers: [berg] },
    )

    expect(rows.map((row) => row.state)).toEqual([
      'double',
      'double',
      'double',
      'new',
      'new',
      'double',
    ])
    expect(rows[0]).toMatchObject({ reason: 'Gibt es wohl schon: Familie Berg.', mayStill: true })
    expect(rows[5]?.reason).toBe('Steht wohl schon in Zeile 6.')
  })

  it.each([
    "pat.o'\u0001connor@example.org",
    'pat\u007f@example.org',
    'pat@ex\u0001ample.org',
    'pat@example.o\u0001rg',
  ])('takes no address for e-mails with a control character: %j', (email) => {
    expect(
      plan('customers', [
        ['Kunde', 'E-Mail'],
        ['Berg', email],
      ])[0]?.reason,
    ).toContain('ein unsichtbares Zeichen')
  })

  it.each([
    ['Hafenstraße 4', 'Hafenstraße', '4'],
    ['Hafenstraße 12 a', 'Hafenstraße', '12 a'],
    ['Hafenstraße 12-14', 'Hafenstraße', '12-14'],
    ['Hafenstraße 12 / 14', 'Hafenstraße', '12 / 14'],
    ['Hafenstraße 12 a - 14 b', 'Hafenstraße', '12 a - 14 b'],
    ['Straße des 17. Juni 135', 'Straße des 17. Juni', '135'],
    ['Platz der 3 Linden 7 / 9', 'Platz der 3 Linden', '7 / 9'],
    ['Hafenstraße', 'Hafenstraße', null],
    ['Am Kai 5 links', 'Am Kai 5 links', null],
  ])('takes the number off the end of the street: %s', (written, street, houseNumber) => {
    expect(
      plan('customers', [
        ['Kunde', 'Straße'],
        ['Berg', written],
      ])[0]?.values,
    ).toMatchObject({ street, houseNumber })
  })

  it('keeps an apostrophe, since the reader took off the one a list went out with', () => {
    expect(
      plan('customers', [
        ['Name', 'Telefon', 'Notizen'],
        ['Berg', "'+49 40 123456", "'=Summe"],
        ['Thal', '040 1', "'s ist kalt"],
      ]).map((row) => [row.values?.['phone'], row.values?.['notes']]),
    ).toEqual([
      ["'+49 40 123456", "'=Summe"],
      ['040 1', "'s ist kalt"],
    ])
  })

  it.each(['+49 (0)40 123456', '0049 40 123456', '+49 40 12 34 56', '040/123456'])(
    'knows %s for the number it is',
    (phone) => {
      expect(
        likelySameCustomer({ name: 'Berg', phone }, { name: 'Thal', phone: '040 123456' }),
      ).toBe(true)
    },
  )

  it('drops no person without a word because the family name is missing', () => {
    const list = (row: string[]) =>
      plan('customers', [
        ['Kunde', 'Vorname', 'Nachname', 'E-Mail Ansprechpartner', 'Telefon Ansprechpartner'],
        row,
      ])[0]

    for (const row of [
      ['Krause KG', 'Uwe', '', '', ''],
      ['Krause KG', '', '', 'uwe@krause.example', ''],
      ['Krause KG', '', '', '', '040 99'],
    ]) {
      expect([row, list(row)?.state, list(row)?.reason]).toEqual([
        row,
        'refused',
        expect.stringContaining('fehlt der Nachname'),
      ])
    }

    expect(list(['Krause KG', '', '', '', ''])?.state).toBe('new')
  })

  it('refuses a note that lost its end when the file was read', () => {
    const note = (text: string) =>
      plan('customers', [
        ['Kunde', 'Notizen'],
        ['Krause KG', cellText(text)],
      ])[0]

    expect(note('x'.repeat(2_000))).toMatchObject({ state: 'new' })

    expect(note('x'.repeat(2_001))).toMatchObject({
      state: 'refused',
      reason: '„Notizen“ hat mehr als 2.000 Zeichen.',
    })
  })

  it('gives a postal code the nought back a spreadsheet took, where the country says so', () => {
    const rows = plan('customers', [
      ['Kunde', 'PLZ', 'Land'],
      ['Dresden', '1067', 'Deutschland'],
      ['Wien', '1010', 'AT'],
      ['Nirgends', '1067', ''],
      ['Hamburg', '20457', ''],
    ])

    expect(rows.map((row) => row.values?.['postalCode'] ?? row.reason)).toEqual([
      '01067',
      '1010',
      expect.stringContaining('nur vier Ziffern'),
      '20457',
    ])
  })

  it('is known by its name alone where there is no address to compare', () => {
    const list = [['Kunde'], ['Krause KG'], ['Berta Berg']]
    const there = { customers: [{ id: 'c-1', name: 'Krause KG' }] }

    expect(plan('customers', list, there).map((row) => row.state)).toEqual(['double', 'new'])
    expect(
      plan(
        'customers',
        [
          ['Kunde', 'Straße', 'PLZ'],
          ['Krause KG', 'Kai 1', '20457'],
        ],
        there,
      )[0]?.state,
    ).toBe('double')
  })

  it('finds the same name among any number at one address', () => {
    const rows = plan('customers', [
      ['Kunde', 'Straße', 'PLZ'],
      ...Array.from({ length: 1_000 }, (_, index) => [`Mieter ${String(index)}`, 'Kai 1', '20457']),
      ['Mieter 999', 'Kai 1', '20457'],
    ])

    expect(rows.filter((row) => row.state === 'new')).toHaveLength(1_000)
    expect(rows.at(-1)?.reason).toBe('Steht wohl schon in Zeile 1001.')
    // Alike and not the same, behind as many others.
    expect(
      plan('customers', [
        ['Kunde', 'Straße', 'PLZ'],
        ...Array.from({ length: 400 }, (_, index) => [`Mieter ${String(index)}`, 'Kai 1', '20457']),
        ['Anna Berg', 'Kai 1', '20457'],
        ['Berg', 'Kai 1', '20457'],
      ]).at(-1)?.reason,
    ).toBe('Steht wohl schon in Zeile 402.')
  })

  it('finds a part of a name behind any number that share its words', () => {
    const house = [
      ...Array.from({ length: 400 }, (_, index) => `Anna A${String(index)}`),
      ...Array.from({ length: 400 }, (_, index) => `Berg B${String(index)}`),
    ]
    const last = (there: string, row: string) =>
      plan('customers', [
        ['Kunde', 'Straße', 'PLZ'],
        ...[...house, there, row].map((name) => [name, 'Kai 1', '20457']),
      ]).at(-1)?.reason

    expect(last('Berg', 'Anna Berg')).toBe('Steht wohl schon in Zeile 802.')
    expect(last('Anna Berg Thal', 'Anna Berg')).toBe('Steht wohl schon in Zeile 802.')
    expect(last('Anna Thal', 'Anna Berg')).toBeNull()
  })

  it('says so where a long name has too many beside it to be compared with', () => {
    const last = (there: readonly string[], row: string) =>
      plan('customers', [
        ['Kunde', 'Straße', 'PLZ'],
        ...[...there, row].map((name) => [name, 'Kai 1', '20457']),
      ]).at(-1)?.reason
    const branches = (count: number) =>
      Array.from({ length: count }, (_, index) => `Berg Filiale${String(index)}`)
    const long = 'Berg Bau Service Nord Süd West Ost'

    expect(last([...branches(299), 'Berg'], long)).toBe('Steht wohl schon in Zeile 301.')
    expect(last(branches(300), long)).toBeNull()
    expect(last([...branches(300), 'Berg'], long)).toContain('Nicht alle ließen sich vergleichen')
    // A short one among them is found by its parts, and is never told that.
    expect(last([...branches(300), long], 'Berg Thal')).toBeNull()
    expect(last([...branches(300), long], 'Berg Bau')).toBe('Steht wohl schon in Zeile 302.')
  })

  // A fraction of a second; by the whole of each text it is more than ten,
  // and the limit leaves room for a machine that is busy with other tests.
  it('looks at no more of a text from elsewhere than the import takes', () => {
    // As long as each other and alike to the last letters: the dearest to tell apart.
    const long = (first: string, index: number) =>
      `${first} ${'abcde'.replace(/./g, (letter) => `${letter.repeat(19_000)}${String(index).padStart(4, '0')} `)}`
    const endless = (index: number) => `${'x'.repeat(17_000)}${String(index).padStart(4, '0')}`
    const numbers = Array.from({ length: 4_000 }, (_, index) => index)
    const customers = [
      { id: 'c-0', name: 'Thal' },
      ...numbers.slice(0, 300).map((index) => ({
        id: `c-${String(index + 1)}`,
        name: long('Berg', index),
        street: 'Kai',
        houseNumber: '1',
        postalCode: '20457',
      })),
    ]
    const sites = [
      { id: 's-0', customerId: 'c-0', designation: 'Haus' },
      ...numbers.map((index) => ({
        id: `s-${String(index + 1)}`,
        customerId: 'c-0',
        designation: endless(index),
      })),
    ]

    expect(
      plan(
        'customers',
        [
          ['Kunde', 'Straße', 'PLZ'],
          ['Berg', 'Kai 1', '20457'],
          ['Jensen', 'Kai 1', '20457'],
        ],
        { customers },
      ).map((row) => row.reason),
    ).toEqual([expect.stringContaining('Gibt es wohl schon: Berg aaa'), null])
    expect(
      plan(
        'installations',
        [
          ['Kunde', 'Objekt', 'Art', 'Bezeichnung'],
          ['Thal', 'Haus', 'Wallbox', 'Box'],
        ],
        {
          customers,
          sites,
          installations: numbers.map((index) => ({
            siteId: 's-0',
            kind: 'wallbox',
            designation: endless(index),
            serialNumber: null,
          })),
        },
      ),
    ).toMatchObject([{ state: 'new', parentId: 's-0' }])
  }, 10_000)

  // About a second at most, for as many rows as a file may have.
  it('remembers the parts of ten thousand names in time', () => {
    const rows = plan('customers', [
      ['Kunde', 'Straße', 'PLZ'],
      ...Array.from({ length: 10_000 }, (_, index) => [
        Array.from({ length: 6 }, (_each, at) => `${'abcdef'.charAt(at)}${String(index)}`).join(
          ' ',
        ),
        'Kai 1',
        '20457',
      ]),
    ])

    expect(rows.filter((row) => row.state === 'new')).toHaveLength(10_000)
  }, 10_000)

  // A fraction of a second; compared word by word it was more than twenty.
  it('compares a row with so many neighbours, whatever number of words their names share', () => {
    const shared = Array.from({ length: 60 }, (_, index) =>
      index.toString(36).padStart(2, 'x'),
    ).join(' ')
    const rows = plan('customers', [
      ['Kunde', 'Straße', 'PLZ'],
      ...Array.from({ length: 5_000 }, (_, index) => [
        `Mieter${String(index)} ${shared}`,
        'Kai 1',
        '20457',
      ]),
      [`Mieter4999 ${shared} Neu`, 'Kai 1', '20457'],
    ])

    // Those it could not compare with all say so, and none is called new.
    expect(rows.filter((row) => row.state === 'new')).toHaveLength(301)
    expect(rows[400]).toMatchObject({
      state: 'double',
      mayStill: true,
      reason: expect.stringContaining('Nicht alle ließen sich vergleichen'),
    })
    // By the rarest of its words, so that the one it is like is among them.
    expect(rows.at(-1)?.reason).toBe('Steht wohl schon in Zeile 5001.')
  }, 10_000)

  it('finds the same form of address at the same place, as the form for a customer does', () => {
    const at = (houseNumber: string) => ({
      name: 'Familie',
      street: 'Kai',
      houseNumber,
      postalCode: '20457',
    })

    expect(likelySameCustomer(at('1'), at('1'))).toBe(true)
    // In any order, as every name.
    expect(
      plan('customers', [
        ['Kunde', 'Straße', 'PLZ'],
        ['Familie GmbH', 'Kai 1', '20457'],
        ['GmbH Familie', 'Kai 1', '20457'],
      ]).map((row) => row.state),
    ).toEqual(['new', 'double'])
    expect(
      plan('customers', [
        ['Kunde', 'Straße', 'PLZ'],
        ['Familie', 'Kai 1', '20457'],
        ['Familie', 'Kai 1', '20457'],
        ['Familie', 'Kai 2', '20457'],
        ['Familie', '', ''],
        ['GmbH', '', ''],
        ['Familie', 'Kai 3', '20457'],
        ['Familie Berg', 'Kai 1', '20457'],
      ]).map((row) => row.state),
    ).toEqual(['new', 'double', 'new', 'double', 'new', 'double', 'new'])
  })

  it('names what is there by the start of an endless text, in every row anew', () => {
    const endless = 'Berg '.repeat(20_000)

    expect(
      plan(
        'customers',
        [
          ['Kunde', 'Telefon'],
          ['Thal', '040 123456'],
        ],
        {
          customers: [{ id: 'c-1', name: endless, phone: '040 123456' }],
        },
      )[0]?.reason,
    ).toMatch(/^Gibt es wohl schon: Berg .{190,220}$/)
    expect(
      plan(
        'articles',
        [
          ['Nummer', 'Bezeichnung', 'Einheit'],
          ['A-1', 'Dose', 'Stück'],
        ],
        {
          articles: [{ number: 'A-1', designation: endless }],
        },
      )[0]?.reason,
    ).toMatch(/^Die Nummer gibt es schon: Berg .{190,220}$/)
  })

  it.each<[string, string]>([
    ["o'connor@berg.example", 'new'],
    ["anna@o'berg.example", 'refused'],
    ['anna@berg.example, bernd@berg.example', 'refused'],
  ])('reads %s as an address of a customer and of a person: %s', (email, state) => {
    const customers = [{ id: 'c-1', name: 'Berg' }]

    expect(
      plan('customers', [
        ['Kunde', 'E-Mail'],
        ['Thal', email],
      ])[0]?.state,
    ).toBe(state)
    expect(
      plan(
        'contacts',
        [
          ['Kunde', 'Nachname', 'E-Mail'],
          ['Berg', 'Thal', email],
        ],
        { customers },
      )[0]?.state,
    ).toBe(state)
  })

  it('finds the same among many as one by one', () => {
    const many = [
      { name: 'Berg', phone: '040 123456' },
      { name: 'Anna Thal', street: 'Kai', houseNumber: '1', postalCode: '20457' },
      { name: 'Thal', street: 'Kai', houseNumber: '2', postalCode: '20457' },
      { name: 'Jensen', email: 'post@berg.example' },
    ]
    const among = likelyAmong(many)

    for (const one of [
      { name: 'Thal', street: 'Kai', houseNumber: '1', postalCode: '20457' },
      { name: 'Uhl', phone: '+49 40 123456', email: 'POST@berg.example' },
      { name: 'Berg' },
      { name: 'Uhl' },
    ]) {
      expect(among(one)).toEqual(many.filter((each) => likelySameCustomer(one, each)))
    }

    expect(among({ name: 'Uhl', phone: '+49 40 123456', email: 'POST@berg.example' })).toEqual([
      many[0],
      many[3],
    ])
  })

  it('keeps two numbers of an address apart', () => {
    const at = (street: string, houseNumber: string) => ({
      name: 'Berg',
      street,
      houseNumber,
      postalCode: '68159',
    })

    expect(likelySameCustomer(at('Straße 1', '23'), at('Straße 12', '3'))).toBe(false)
    expect(likelySameCustomer(at('Hafenstraße', '12 a'), at('Hafenstr.', '12a'))).toBe(true)
  })

  it('does not take two for one because both say nothing', () => {
    expect(
      likelySameCustomer(
        { name: 'Berg', street: 'Kai', houseNumber: '1', postalCode: '20457' },
        { name: 'Berg', street: 'Deich', houseNumber: '2', postalCode: '20457' },
      ),
    ).toBe(false)
    expect(likelySameCustomer({ name: 'Berg', phone: '12' }, { name: 'Thal', phone: '12' })).toBe(
      false,
    )
  })
})

describe('a list of what hangs on a customer', () => {
  const site = { id: 's-1', customerId: 'c-1', designation: 'Hafenstraße 12' }

  it('finds the customer and the site by their names, and refuses a name that fits none or two', () => {
    const there = {
      customers: [berg, { id: 'c-2', name: 'Doppelt' }, { id: 'c-3', name: 'doppelt' }],
      sites: [site],
    }

    expect(
      plan(
        'sites',
        [
          ['Kunde', 'Bezeichnung'],
          ['FAMILIE BERG', 'Garage'],
          ['Niemand', 'x'],
          ['Doppelt', 'x'],
        ],
        there,
      ),
    ).toMatchObject([
      { state: 'new', parentId: 'c-1' },
      { state: 'refused', reason: expect.stringContaining('gibt es nicht') },
      { state: 'refused', reason: expect.stringContaining('mehrere Kunden') },
    ])
    expect(
      plan(
        'installations',
        [
          ['Kunde', 'Objekt', 'Art', 'Bezeichnung', 'Seriennummer', 'Inbetriebnahme'],
          ['Familie Berg', 'Hafenstraße 12', 'pv-anlage', 'Dach Süd', 'SN-1', '2.10.2024'],
          ['Familie Berg', 'Hafenstraße 12', 'Wallbox', 'Garage', 'SN 1', ''],
          ['Familie Berg', 'Garten', 'Wallbox', 'Garage', '', ''],
          ['Familie Berg', 'Hafenstraße 12', 'Ufo', 'Garage', '', ''],
          ['Familie Berg', 'Hafenstraße 12', 'Wallbox', 'Garage', '', '31.02.2024'],
        ],
        there,
      ),
    ).toMatchObject([
      {
        state: 'new',
        parentId: 's-1',
        values: { kind: 'pv_system', commissionedOn: '2024-10-02' },
      },
      { state: 'double', reason: 'Steht schon in Zeile 2.' },
      { state: 'refused', reason: expect.stringContaining('Das Objekt „Garten“') },
      { state: 'refused', reason: expect.stringContaining('Die Art „Ufo“') },
      { state: 'refused', reason: expect.stringContaining('kein Tag') },
    ])
  })

  it('knows an installation again whose serial number was entered since, or is not in the list', () => {
    const states = (serial: string | null, rows: readonly string[]) =>
      plan(
        'installations',
        [
          ['Kunde', 'Objekt', 'Art', 'Bezeichnung', 'Seriennummer'],
          ...rows.map((each) => ['Berg', 'Haus', 'Wallbox', 'Box', each]),
        ],
        {
          customers: [{ id: 'c-1', name: 'Berg' }],
          sites: [{ id: 's-1', customerId: 'c-1', designation: 'Haus' }],
          installations: [
            { siteId: 's-1', kind: 'wallbox', designation: 'Box', serialNumber: serial },
          ],
        },
      ).map((row) => row.state)

    expect(states('SN-1', [''])).toEqual(['double'])
    expect(states(null, ['SN-1'])).toEqual(['double'])
    expect(states('SN-1', ['sn 1', 'SN-2', 'SN-3', 'SN-2'])).toEqual([
      'double',
      'new',
      'new',
      'double',
    ])
  })

  it('tells two of one name apart by the address beside it, and hangs nothing on the wrong one', () => {
    const at = (id: string, street: string, houseNumber: string | null) => ({
      id,
      street,
      houseNumber,
      postalCode: '20457',
      city: 'Hamburg',
    })
    const there = {
      customers: [
        { ...at('c-1', 'Hafenstraße', '12'), name: 'Anna Berg' },
        { ...at('c-2', 'Am Deich', null), name: 'Anna Berg' },
      ],
      sites: [
        { ...at('s-1', 'Kai', '1'), customerId: 'c-2', designation: 'Haus' },
        { ...at('s-2', 'Kai', '2'), customerId: 'c-2', designation: 'Haus' },
      ],
    }

    expect(
      plan(
        'installations',
        [
          [
            'Kunde',
            'Anschrift des Kunden',
            'Objekt',
            'Anschrift des Objekts',
            'Art',
            'Bezeichnung',
          ],
          [
            'Anna Berg',
            'Am Deich, 20457 Hamburg',
            'Haus',
            'Kai 2, 20457 Hamburg',
            'Wallbox',
            'Box',
          ],
          ['Anna Berg', 'Am Deich, 20457 Hamburg', 'Haus', '', 'Wallbox', 'Box'],
          ['Anna Berg', '', 'Haus', '', 'Wallbox', 'Box'],
        ],
        there,
      ),
    ).toMatchObject([
      { state: 'new', parentId: 's-2' },
      { state: 'refused', reason: expect.stringContaining('mehrere Objekte') },
      { state: 'refused', reason: expect.stringContaining('mehrere Kunden') },
    ])
    expect(
      plan(
        'sites',
        [
          ['Kunde', 'Anschrift des Kunden', 'Bezeichnung'],
          ['Anna Berg', 'Hafenstr. 12, 20457 Hamburg', 'Garage'],
          ['Anna Berg', 'Kai 9, 20457 Hamburg', 'Garage'],
        ],
        { customers: there.customers },
      ),
    ).toMatchObject([
      { state: 'new', parentId: 'c-1' },
      { state: 'refused', reason: expect.stringContaining('nicht mit der Anschrift') },
    ])
    // The only one of the name, and not the one that is meant.
    expect(
      plan(
        'sites',
        [
          ['Kunde', 'Anschrift des Kunden', 'Bezeichnung'],
          ['Anna Berg', 'Kai 9, 20457 Hamburg', 'Garage'],
        ],
        { customers: there.customers.slice(0, 1) },
      ),
    ).toMatchObject([{ state: 'refused' }])
  })

  it('keeps two numbers of an address apart, however they are written', () => {
    const at = (street: string, houseNumber: string, postalCode: string) => ({
      customers: [{ id: 'c-1', name: 'Berg', street, houseNumber, postalCode, city: 'Hamburg' }],
    })
    const state = (address: string, there: ReturnType<typeof at>) =>
      plan(
        'sites',
        [
          ['Kunde', 'Anschrift des Kunden', 'Bezeichnung'],
          ['Berg', address, 'Haus'],
        ],
        there,
      )[0]?.state

    expect(state('Weg 11, 2345 Hamburg', at('Weg', '1', '12345'))).toBe('refused')
    expect(state('Weg 1, 12345 Hamburg', at('Weg', '1', '12345'))).toBe('new')
    expect(state('HAFENSTRASSE 12 20457 HAMBURG', at('Hafenstraße', '12', '20457'))).toBe('new')
    expect(state('Hafenstr.12,20457 Hamburg', at('Hafenstraße', '12', '20457'))).toBe('new')
  })

  // A fraction of a second; with each compared to each it was more than ten.
  it('finds the one of a name among thousands of it', () => {
    const flats = Array.from({ length: 3_000 }, (_, index) => ({
      id: `s-${String(index)}`,
      customerId: 'c-1',
      designation: 'Wohnung',
      street: 'Kai',
      houseNumber: String(index),
      postalCode: '20457',
      city: 'Hamburg',
    }))
    const rows = plan(
      'installations',
      [
        ['Kunde', 'Objekt', 'Anschrift des Objekts', 'Art', 'Bezeichnung'],
        ...Array.from({ length: 9_000 }, (_, index) => [
          'Hausverwaltung Kai',
          'Wohnung',
          `Kai ${String(index % 3_000)}, 20457 Hamburg`,
          'Wallbox',
          `Box ${String(index)}`,
        ]),
      ],
      { customers: [{ id: 'c-1', name: 'Hausverwaltung Kai' }], sites: flats },
    )

    expect(rows.filter((row) => row.state === 'new')).toHaveLength(9_000)
    expect(rows.map((row) => row.parentId)).toEqual(
      rows.map((_, index) => `s-${String(index % 3_000)}`),
    )
  }, 10_000)

  it('hangs a person on the site the row names, and on the customer without one', () => {
    const there = {
      customers: [berg],
      sites: [site],
      contacts: [{ parentId: 's-1', givenName: 'Uwe', familyName: 'Thal' }],
    }

    expect(
      plan(
        'contacts',
        [
          ['Kunde', 'Objekt', 'Vorname', 'Nachname', 'Funktion', 'Telefon', 'Mobil'],
          ['Familie Berg', 'Hafenstraße 12', 'Ole', 'Jensen', 'Hausmeister', '040 1', '0170 2'],
          ['Familie Berg', 'hafenstraße 12', 'Uwe', 'Thal', '', '', ''],
          ['Familie Berg', '', 'Uwe', 'Thal', '', '', ''],
          ['Familie Berg', 'Garten', 'Uwe', 'Thal', '', '', ''],
        ],
        there,
      ),
    ).toMatchObject([
      {
        state: 'new',
        parentId: 's-1',
        values: {
          atSite: true,
          role: 'Hausmeister',
          contactPhone: '040 1',
          contactMobile: '0170 2',
        },
      },
      { state: 'double', parentId: 's-1' },
      { state: 'new', parentId: 'c-1', values: { atSite: false } },
      { state: 'refused', reason: expect.stringContaining('Das Objekt „Garten“') },
    ])
  })

  it('knows a site and a person that are there already', () => {
    const there = {
      customers: [berg],
      sites: [site],
      contacts: [{ parentId: 'c-1', givenName: 'Anna', familyName: 'Berg' }],
    }

    expect(
      plan(
        'sites',
        [
          ['Kunde', 'Bezeichnung'],
          ['Familie Berg', 'Hafenstraße 12'],
        ],
        there,
      ),
    ).toMatchObject([{ state: 'double', mayStill: true }])
    expect(
      plan(
        'contacts',
        [
          ['Kunde', 'Vorname', 'Nachname'],
          ['Familie Berg', 'anna', 'berg'],
          ['Familie Berg', 'Uwe', 'Berg'],
        ],
        there,
      ),
    ).toMatchObject([
      { state: 'double', name: 'anna berg' },
      { state: 'new', name: 'Uwe Berg' },
    ])
  })
})

describe('a list of articles', () => {
  it('reads units and prices as lists write them, and gives a number once', () => {
    const rows = plan(
      'articles',
      [
        ['Artikelnummer', 'Bezeichnung', 'ME', 'VK'],
        ['A-1', 'NYM-J 3x1,5', 'm', '1.234,50 €'],
        ['A-1', 'Noch einmal', 'Stk.', ''],
        ['A-2', 'Schon da', 'Stück', '1'],
        ['A-3', 'Ohne Einheit', 'Fass', ''],
        ['A-4', 'Ohne Preis', 'psch.', 'auf Anfrage'],
      ],
      { articles: [{ number: 'A-2', designation: 'Dose' }] },
    )

    expect(rows).toMatchObject([
      { state: 'new', values: { unit: 'metre', priceCents: 123_450, priceBase: 1 } },
      { state: 'double', reason: 'Steht schon in Zeile 2.', mayStill: false },
      { state: 'double', reason: 'Die Nummer gibt es schon: Dose.', mayStill: false },
      { state: 'refused', reason: expect.stringContaining('Die Einheit „Fass“') },
      { state: 'refused', reason: '„auf Anfrage“ ist kein Preis.' },
    ])
  })

  it('knows a number in capitals for the one it is, and gives a lump sum no unit of price', () => {
    const rows = plan(
      'articles',
      [
        ['Nummer', 'Bezeichnung', 'Einheit', 'Preis', 'PE'],
        ['AB-1', 'Kabel', 'm', '', ''],
        ['x-2', 'Kabel', 'm', '1.250', ''],
        ['x-3', 'Anfahrt', 'Pauschale', '50', '100'],
      ],
      { articles: [{ number: 'ab-1', designation: 'Dose' }] },
    )

    expect(rows.map((row) => [row.state, row.reason])).toEqual([
      ['double', 'Die Nummer gibt es schon: Dose.'],
      ['refused', expect.stringContaining('nicht eindeutig')],
      ['refused', expect.stringContaining('Pauschale')],
    ])
  })

  it('knows every unit by the word the office reads', () => {
    expect(
      plan('articles', [
        ['Nummer', 'Bezeichnung', 'Einheit'],
        ...lineUnits.map((unit) => [unit, 'x', lineUnitLabel[unit]]),
      ]).map((row) => row.values?.['unit']),
    ).toEqual([...lineUnits])
  })

  it('refuses a price nothing here may cost, in its row', () => {
    expect(
      plan('articles', [
        ['Nummer', 'Bezeichnung', 'Einheit', 'Preis'],
        ['A-1', 'Dose', 'Stück', '999.999,99'],
        ['A-2', 'Halle', 'Stück', '1.000.000,00'],
        ['A-3', 'Halle', 'Stück', '9'.repeat(199)],
      ]),
    ).toMatchObject([
      { state: 'new', values: { priceCents: 99_999_999 } },
      { state: 'refused', reason: expect.stringContaining('ist zu hoch') },
      { state: 'refused', reason: expect.stringContaining('ist zu hoch') },
    ])
  })

  it('takes a price for a hundred metres for what it is', () => {
    const planned = plan('articles', [
      ['Nummer', 'Bezeichnung', 'Einheit', 'Preis', 'PE'],
      ['A-1', 'Kabel', 'm', '4,50', '100'],
      ['A-2', 'Kabel', 'm', '4,50', '50'],
    ])

    expect(planned).toMatchObject([
      { state: 'new', values: { priceCents: 450, priceBase: 100 } },
      {
        state: 'refused',
        reason: '„50“ ist keine Preiseinheit. Ein Preis gilt je 1, 10, 100 oder 1000.',
      },
    ])
  })

  it('reads a price one way or not at all', () => {
    expect(['12,5', '12.50', '1.234.567', '1.234,5', '0', '12 EUR'].map(centsOfCell)).toEqual([
      1_250, 1_250, 123_456_700, 123_450, 0, 1_200,
    ])
    // A thousand with its point, or a price with three places: nobody knows.
    expect(['1.250', '0.125', '1,234.50', '12,345', '-3', '', '1.23.4'].map(centsOfCell)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ])
  })
})

describe('the fields of a list', () => {
  it('have one key each, and no column name that fits two of them', () => {
    for (const kind of importKinds) {
      const { fields } = importKindWords[kind]
      const names = fields.flatMap((field) => [
        ...new Set([field.label, ...(field.names ?? [])].map((name) => tableHeadKey(name))),
      ])

      expect([kind, new Set(fields.map((field) => field.key)).size]).toEqual([kind, fields.length])
      expect([kind, names.filter((name, at) => names.indexOf(name) !== at)]).toEqual([kind, []])
    }
  })
})
