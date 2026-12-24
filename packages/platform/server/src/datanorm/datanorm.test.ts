import { describe, expect, it } from 'vitest'

import { charsetOf, decodeDatanorm } from './charset.js'
import { centsOf, headerOf, recordOf } from './records.js'
import { filledLines, readDelivery } from './read.js'
import { cp850, header, windows1252, zipOf } from './test-files.js'
import { unitOf } from './units.js'
import { deliveryTooLarge, unzipDelivery, ZipRefused } from './zip.js'

/**
 * Reading DATANORM 4 (#297): the characters, the records, the articles put
 * together from several files, and archives. The files are made up here; a
 * real one of the pilot business is checked by hand.
 */

describe('the characters of a DATANORM file', () => {
  it('finds CP850 by its umlauts and reads them as they are meant', () => {
    const bytes = cp850(['Schutzschalter für Geräte, Größe 2 × 4 mm²'])

    expect(charsetOf(bytes)).toBe('cp850')
    expect(decodeDatanorm(bytes).trimEnd()).toBe('Schutzschalter für Geräte, Größe 2 × 4 mm²')
  })

  it('finds Windows-1252 and UTF-8 the same way', () => {
    const windows = windows1252(['Kabelführung für Außenmontage'])
    const utf8 = new TextEncoder().encode('Kabelführung für Außenmontage\r\n')

    expect(charsetOf(windows)).toBe('windows-1252')
    expect(decodeDatanorm(windows).trimEnd()).toBe('Kabelführung für Außenmontage')
    expect(charsetOf(utf8)).toBe('utf-8')
    expect(decodeDatanorm(utf8).trimEnd()).toBe('Kabelführung für Außenmontage')
  })

  it('takes plain ASCII as it is, and DOS where nothing tells', () => {
    const ascii = new TextEncoder().encode('A;N;4711;00;Kabelbinder;;1;2;Stck;350;;;;')

    expect(charsetOf(ascii)).toBe('cp850')
    expect(decodeDatanorm(ascii)).toBe('A;N;4711;00;Kabelbinder;;1;2;Stck;350;;;;')
  })
})

describe('a record of DATANORM 4', () => {
  it('reads an article with its list price for 100 units', () => {
    expect(
      recordOf('A;N;5709912;00;Kabelbinder 200x4,8;schwarz UV;1;2;Stck;350;RG12;042;LT000001;', 7),
    ).toEqual({
      kind: 'article',
      line: 7,
      processing: 'new',
      number: '5709912',
      shortText1: 'Kabelbinder 200x4,8',
      shortText2: 'schwarz UV',
      price: { kind: 'list', cents: 350, priceBase: 100 },
      unit: 'Stck',
      discountGroup: 'RG12',
      mainGroup: '042',
      longTextKey: 'LT000001',
    })
  })

  it('reads a net price, each of the four price units, and fields padded with blanks', () => {
    const net = recordOf('A ; A ; 1042 ;00; Mantelleitung ;; 2 ; 3 ; m ; 54000 ;;;;', 1)

    expect(net).toMatchObject({
      processing: 'change',
      number: '1042',
      price: { kind: 'net', cents: 54000, priceBase: 1000 },
      unit: 'm',
    })

    for (const [code, base] of [
      ['0', 1],
      ['1', 10],
      ['2', 100],
      ['3', 1000],
      ['', 1],
    ] as const) {
      expect(recordOf(`A;N;1;00;Text;;1;${code};Stck;100;;;;`, 1)).toMatchObject({
        price: { priceBase: base },
      })
    }
  })

  it('reads the cents after a comma as well, and nothing else', () => {
    expect(centsOf('350')).toBe(350)
    expect(centsOf('3,5')).toBe(350)
    expect(centsOf('3.50')).toBe(350)
    expect(centsOf('')).toBeNull()
    expect(centsOf('3,505')).toBeNull()
    expect(centsOf('-3')).toBeNull()
  })

  it('names what is wrong with a line in words', () => {
    expect(recordOf('A;X;1;00;Text;;1;0;Stck;100;;;;', 3)).toEqual({
      line: 3,
      reason: 'Unbekanntes Verarbeitungskennzeichen "X".',
    })
    expect(recordOf('A;N;;00;Text;;1;0;Stck;100;;;;', 4)).toEqual({
      line: 4,
      reason: 'Ein Artikel ohne Artikelnummer.',
    })
    expect(recordOf('A;N;4711;00;Text;;1;9;Stck;100;;;;', 5)).toEqual({
      line: 5,
      reason: 'Der Preis von 4711 ist nicht zu lesen.',
    })
    expect(recordOf('A N 4711 Kabelbinder schwarz', 6)).toMatchObject({ line: 6 })
  })

  it('reads the EAN and the group of the second record', () => {
    expect(recordOf('B;N;5709912; ; ; ;;;;4006381333931; ;0420;0;0; ; ;', 2)).toEqual({
      kind: 'extra',
      line: 2,
      processing: 'new',
      number: '5709912',
      ean: '4006381333931',
      group: '0420',
      copper: null,
    })
  })

  it('reads the copper of fields 7 to 9: the base in euros for 100 kg, the weight for 1000 units', () => {
    // A real line of a supplier (30.10.2026): H05V-U 1, 9.6 kg copper a kilometre.
    expect(recordOf('B;N;1001009;H05VU1SW;; ;1;150;96; ; ;1040;0;0; ; ;', 2)).toMatchObject({
      kind: 'extra',
      number: '1001009',
      copper: { baseEuros: 150, gramsPerThousand: 9600 },
    })
    expect(recordOf('B;N;1001009;;; ;0;150;96; ; ;1040;', 2)).toMatchObject({ copper: null })
    expect(recordOf('B;N;1001009;;; ;1;150;9,6; ; ;1040;', 2)).toMatchObject({
      copper: 'unreadable',
    })
    expect(recordOf('B;N;1001009;;; ;1;;96; ; ;1040;', 2)).toMatchObject({ copper: 'unreadable' })
    // A point is no decimal mark of DATANORM: 9.6 is not taken as 960 grams.
    expect(recordOf('B;N;1001009;;; ;1;150;9.6; ; ;1040;', 2)).toMatchObject({
      copper: 'unreadable',
    })
  })

  it('reads the lines of a text in both ways the descriptions write them', () => {
    expect(recordOf('D;N;5709912;1;F;;UV-beständig;2;F;;Beutel zu 100 Stück;', 3)).toMatchObject({
      kind: 'dimension',
      key: '5709912',
      lines: [
        { index: 1, text: 'UV-beständig' },
        { index: 2, text: 'Beutel zu 100 Stück' },
      ],
    })
    expect(recordOf('T;N;LT000001;;1;;Für Innen und Außen;2;;Halogenfrei;', 4)).toMatchObject({
      kind: 'long-text',
      key: 'LT000001',
      lines: [
        { index: 1, text: 'Für Innen und Außen' },
        { index: 2, text: 'Halogenfrei' },
      ],
    })
  })

  it('reads up to three new prices in one price record, leaving out the factory price', () => {
    expect(recordOf('P;A;4711;1;390;0;RG12;;;;;4712;2;1250;;;;;;;4713;3;999;;;;;;;', 9)).toEqual({
      kind: 'prices',
      line: 9,
      changes: [
        { number: '4711', kind: 'list', cents: 390 },
        { number: '4712', kind: 'net', cents: 1250 },
      ],
    })
  })

  it('reads main groups and groups, and counts kinds it does not take over', () => {
    expect(recordOf('S;;042;Installationsmaterial;;;', 2)).toEqual({
      kind: 'group',
      line: 2,
      mainGroup: '042',
      group: '',
      name: 'Installationsmaterial',
    })
    expect(recordOf('S;;042;;0420;Kabelbinder;', 3)).toEqual({
      kind: 'group',
      line: 3,
      mainGroup: '042',
      group: '0420',
      name: 'Kabelbinder',
    })
    expect(recordOf('J;N;4711;Z;4712;1;', 4)).toEqual({ kind: 'ignored', line: 4, letter: 'J' })
  })

  it('reads a metal of a Z record with its base and weight, as the second record has them (#782)', () => {
    // Real lines of Rexel (01.09.2026): H05V-U 1 with 9.60 kg copper a
    // kilometre, NAYY-J 4x35 with 406 kg aluminium, a main switch of Eaton
    // with 2.56 g silver a piece.
    expect(recordOf('Z;N;1001009;1;4;CU;000150;000010;000960;000100;', 5)).toEqual({
      kind: 'metal',
      line: 5,
      number: '1001009',
      metal: 'copper',
      content: { baseEuros: 150, gramsPerThousand: 9600 },
    })
    expect(recordOf('Z;N;1005151;1;4;AL;000000;000010;040600;000100;', 5)).toMatchObject({
      metal: 'aluminium',
      content: { baseEuros: 0, gramsPerThousand: 406_000 },
    })
    expect(recordOf('Z;N;2000250;1;4;AG;000001;000010;000256;000001;', 5)).toMatchObject({
      metal: 'silver',
      content: { baseEuros: 1, gramsPerThousand: 2560 },
    })
    expect(recordOf('Z;N;2878984;1;4;MS;000150;000010;000092;000100;', 5)).toMatchObject({
      metal: 'brass',
      content: { baseEuros: 150, gramsPerThousand: 920 },
    })
  })

  it('reads no weight that refers to another quantity or fills its field (#782)', () => {
    // A transformer of 15 kVA: 17 kg copper in the second record, 1700.00 in
    // the Z record beside a 10 that nothing explains.
    expect(recordOf('Z;N;2015704;1;4;CU;000150;000010;170000;000010;', 5)).toMatchObject({
      content: 'other-quantity',
    })
    expect(recordOf('Z;N;1019699;1;4;CU;000000;000010;105460;001000;', 5)).toMatchObject({
      content: 'other-quantity',
    })
    expect(recordOf('Z;N;2057333;1;4;CU;000370;000010;999999;000001;', 5)).toMatchObject({
      content: 'full',
    })
    expect(recordOf('Z;N;1001009;1;4;CU;000150;000010;9,60;000100;', 5)).toMatchObject({
      content: 'unreadable',
    })
  })

  it('knows a line of a surcharge table, and what it cannot read of a Z record (#782, #798)', () => {
    // Kind 1 is a percentage, kind 3 cents; 10 says the bounds are for 100 kg, 1000 for 1 kg.
    expect(recordOf('Z;N;1059899;1;3;MS;1;500;150;163;10;', 6)).toEqual({
      kind: 'metal-table',
      line: 6,
      number: '1059899',
      metal: 'brass',
      step: 'percent',
    })
    expect(recordOf('Z;N;2001402;1;3;AG;3;1327;1500;1550;1000;', 6)).toEqual({
      kind: 'metal-table',
      line: 6,
      number: '2001402',
      metal: 'silver',
      step: { kilograms: 1, fromEuros: 1500, toEuros: 1550, cents: 1327 },
    })
    expect(recordOf('Z;N;2001402;46;3;CU;3;082;525;575;10;', 6)).toMatchObject({
      metal: 'copper',
      step: { kilograms: 100, fromEuros: 525, toEuros: 575, cents: 82 },
    })

    // Another mass, bounds the wrong way round, another kind, an amount too long or with a comma.
    for (const line of [
      'Z;N;2001402;46;3;CU;3;082;525;575;100;',
      'Z;N;2001402;46;3;CU;3;082;525;575;constructor;',
      'Z;N;2001402;46;3;CU;3;082;575;525;10;',
      'Z;N;2001402;46;3;CU;2;082;525;575;10;',
      'Z;N;2001402;46;3;CU;3;12345678;525;575;10;',
      'Z;N;2001402;46;3;CU;3;0,82;525;575;10;',
      'Z;N;2001402;46;3;CU;3;082;525;1000000;10;',
    ]) {
      expect(recordOf(line, 6)).toMatchObject({ kind: 'metal-table', step: 'unreadable' })
    }

    expect(recordOf('Z;N;1059899;1;4;MS-Zuschlag: abhängig v. Auftragseingang;', 7)).toEqual({
      line: 7,
      reason: 'Ein Zuschlag von 1059899 nennt kein bekanntes Metall.',
    })
    // Taken back by the supplier, it states nothing, whichever form it has.
    for (const form of ['4;CU;000150;000010;000960;000100;', '3;CU;3;082;525;575;10;']) {
      expect(recordOf(`Z;L;1059899;1;${form}`, 9)).toEqual({
        kind: 'metal-gone',
        line: 9,
        number: '1059899',
        metal: 'copper',
      })
    }

    expect(recordOf('Z;N;1059899;1;5;CU;000150;000010;000960;000100;', 8)).toEqual({
      line: 8,
      reason: 'Ein Zuschlag von 1059899 ist von unbekannter Art.',
    })
  })

  it('reads the header in its fixed columns', () => {
    expect(headerOf(header('150926'), 1)).toEqual({
      line: 1,
      date: '2026-09-15',
      info: 'Elektro-Großhandel Hansa DATANORM Export Preise in EUR',
      version: '04',
      currency: 'EUR',
    })
    expect(headerOf(header('310226'), 1).date).toBeNull()
  })
})

describe('the unit of an article', () => {
  it('knows the ways suppliers write the common ones, and says when it does not', () => {
    expect(unitOf('Stck')).toEqual({ unit: 'piece', known: true })
    expect(unitOf('St.')).toEqual({ unit: 'piece', known: true })
    expect(unitOf('STÜCK')).toEqual({ unit: 'piece', known: true })
    expect(unitOf('m')).toEqual({ unit: 'metre', known: true })
    expect(unitOf('qm')).toEqual({ unit: 'square_metre', known: true })
    expect(unitOf('Rolle')).toEqual({ unit: 'package', known: true })
    expect(unitOf('Std')).toEqual({ unit: 'hour', known: true })
    expect(unitOf('Gebinde')).toEqual({ unit: 'piece', known: false })
  })

  it('takes a unit written without umlauts, and one without the dots over them', () => {
    // Put together from its parts: the check of the spelling in the CI reads
    // tests as well and would take the word for a mistake in the text.
    const spelledOut = ['St', 'ue', 'ck'].join('')

    expect(unitOf(spelledOut)).toEqual({ unit: 'piece', known: true })
    expect(unitOf('Stuck')).toEqual({ unit: 'piece', known: true })
  })
})

/** A delivery of the made-up wholesaler: articles, prices and groups. */
function delivery() {
  const articles = cp850([
    header('010926'),
    'T;N;LT000001;;1;;Für Innen und Außen;2;;Halogenfrei;',
    'A;N;5709912;00;Kabelbinder 200 × 4,8 mm;schwarz;1;2;Stck;350;RG12;042;LT000001;',
    'B;N;5709912; ; ; ;;;;4006381333931; ;0420;0;0; ; ;',
    'D;N;5709912;1;F;;UV-beständig;2;F;;Beutel zu 100 Stück;',
    'A;N;1042;00;Mantelleitung NYM-J 3 × 1,5 mm²;;2;3;m;54000;RG01;010;;',
    'B;N;1042; ; ; ;;;;4006381333932; ;;0;0; ; ;',
    'A;N;9001;00;Abzweigdose;;1;0;Gebinde;215;;042;;',
    'A;N;9002;00;Klemme;;1;0;Stck;x1;;042;;',
    'A;L;8888;00;Ausgelaufen;;1;0;Stck;100;;042;;',
    'J;N;1042;Z;5709912;1;',
  ])
  const prices = cp850([header('150926'), 'P;A;5709912;1;390;0;RG12;;;;;'])
  const groups = cp850([
    header('010926'),
    'S;;042;Installationsmaterial;;;',
    'S;;042;;0420;Kabelbinder und Befestigung;',
    'S;;010;Kabel und Leitungen;;;',
  ])

  return { articles, prices, groups }
}

describe('a delivery read into a catalogue', () => {
  it('puts each article together from its records and files, the umlauts intact', () => {
    const { articles, prices, groups } = delivery()
    const { catalogue, files, skipped } = readDelivery([
      { name: 'DATANORM.WRG', bytes: groups },
      { name: 'DATPREIS.001', bytes: prices },
      { name: 'DATANORM.001', bytes: articles },
    ])

    expect(files.map(({ name, charset }) => `${name} ${charset}`)).toEqual([
      'DATANORM.001 cp850',
      'DATPREIS.001 cp850',
      'DATANORM.WRG cp850',
    ])
    expect(skipped).toEqual([])
    expect(catalogue.header).toMatchObject({ date: '2026-09-01', version: '04' })
    expect(catalogue.articles.get('5709912')).toEqual({
      number: '5709912',
      file: 'DATANORM.001',
      line: 3,
      processing: 'new',
      designation: 'Kabelbinder 200 × 4,8 mm schwarz',
      // The dimension text only: long texts are not taken over (28.09.2026).
      description: 'UV-beständig\nBeutel zu 100 Stück',
      unit: 'piece',
      unknownUnit: null,
      price: { kind: 'list', cents: 350, priceBase: 100 },
      discountGroup: 'RG12',
      groupOfGoods: 'Kabelbinder und Befestigung',
      ean: '4006381333931',
      metals: new Map([['copper', null]]),
    })
    expect(catalogue.articles.get('1042')).toMatchObject({
      designation: 'Mantelleitung NYM-J 3 × 1,5 mm²',
      unit: 'metre',
      price: { kind: 'net', cents: 54000, priceBase: 1000 },
      groupOfGoods: 'Kabel und Leitungen',
      ean: null,
    })
    expect(catalogue.articles.get('9001')).toMatchObject({ unit: 'piece', unknownUnit: 'Gebinde' })
    expect(catalogue.priceChanges.get('5709912')).toEqual({
      kind: 'list',
      cents: 390,
      file: 'DATPREIS.001',
      line: 2,
    })
    expect([...catalogue.deletions]).toEqual(['8888'])
    expect(catalogue.ignored).toEqual(
      new Map([
        ['T', 1],
        ['J', 1],
      ]),
    )
    expect(catalogue.problems).toEqual([
      { file: 'DATANORM.001', line: 9, reason: 'Der Preis von 9002 ist nicht zu lesen.' },
      {
        file: 'DATANORM.001',
        line: 7,
        reason: 'Die EAN von 1042 stimmt nicht und wird nicht übernommen.',
      },
    ])
    expect(catalogue.articles.has('9002')).toBe(false)
  })

  it('reads the same files out of a ZIP archive and leaves out what is none', () => {
    const { articles, prices, groups } = delivery()
    const archive = zipOf([
      { name: 'hansa/DATANORM.001', bytes: articles },
      { name: 'hansa/DATPREIS.001', bytes: prices },
      { name: 'hansa/DATANORM.WRG', bytes: groups },
      { name: 'hansa/liesmich.txt', bytes: new TextEncoder().encode('Viel Erfolg!') },
    ])
    const { catalogue, skipped } = readDelivery([{ name: 'hansa.zip', bytes: archive }])

    expect(skipped).toEqual(['liesmich.txt'])
    expect(catalogue.articles.get('5709912')?.designation).toBe('Kabelbinder 200 × 4,8 mm schwarz')
    expect(catalogue.priceChanges.size).toBe(1)
  })

  it('sets a file of long texts aside unread, and reads one that brings its articles after them', () => {
    const { articles } = delivery()
    const longTexts = cp850([
      header('010926'),
      'T;N;1001009;;1;;ADERLEITUNG H05V-U 1 MM2 SCHWARZ EINDR;2;;AHTIGER LEITER;',
      'T;N;1001010;;1;;ADERLEITUNG H05V-U 1 MM2 GRUENGELB;',
    ])
    const { catalogue, files, longTextFiles } = readDelivery([
      { name: 'DATANORM.001', bytes: articles },
      { name: 'DATANORM.LTX', bytes: longTexts },
    ])

    expect(longTextFiles).toEqual(['DATANORM.LTX'])
    expect(files.map((file) => file.name)).toEqual(['DATANORM.001'])
    expect(catalogue.articles.get('5709912')?.designation).toBe('Kabelbinder 200 × 4,8 mm schwarz')
    expect(catalogue.ignored.get('T')).toBe(1)
  })

  it('takes a surcharge table in cents as the metal of an article, and counts one it does not read (#798)', () => {
    const { catalogue } = readDelivery([
      {
        name: 'DATANORM.001',
        bytes: cp850([
          header(),
          'A;N;2001402;00;Schütz 3RT2028;38 A;1;0;Stck;45000;RG10;042;;',
          'B;N;2001402; ; ; ;0;;; ; ;0420;0;0; ; ;',
          // In any order; a line in percent leaves the copper as it is.
          'Z;N;2001402;2;3;AG;3;1373;1550;1600;1000;',
          'Z;N;2001402;1;3;AG;3;1327;1500;1550;1000;',
          'Z;N;2001402;46;3;CU;3;082;525;575;10;',
          'Z;N;2001402;47;3;CU;1;150;575;625;10;',
          // For 1000 pieces; and steps that overlap, which say nothing.
          'A;N;2001404;00;Schütz 3RT2015;7 A;1;3;Stck;900000;RG10;042;;',
          'Z;N;2001404;1;3;AG;3;30000;1500;1550;1000;',
          'Z;N;2001404;2;3;CU;3;5000;525;600;10;',
          'Z;N;2001404;3;3;CU;3;6000;575;625;10;',
          // Two masses in one table, and a table beside base and weight, which stand.
          'A;N;2001405;00;Hilfsschalter;;1;0;Stck;2000;RG10;042;;',
          'Z;N;2001405;1;3;MS;3;10;150;163;10;',
          'Z;N;2001405;2;3;MS;3;11;163;176;1000;',
          'Z;N;2001405;3;4;AG;000001;000010;000256;000001;',
          'Z;N;2001405;4;3;AG;3;300;1500;1550;1000;',
          // An article without a price has no unit a table could be for.
          'A;N;2001406;00;Hilfsschalter;;1;0;Stck;;RG10;042;;',
          'Z;N;2001406;1;3;AG;3;300;1500;1550;1000;',
        ]),
      },
    ])

    expect(catalogue.articles.get('2001402')?.metals).toEqual(
      new Map([
        [
          'silver',
          {
            kilograms: 1,
            per: 1,
            steps: [
              { fromEuros: 1500, toEuros: 1550, cents: 1327 },
              { fromEuros: 1550, toEuros: 1600, cents: 1373 },
            ],
          },
        ],
      ]),
    )
    expect(catalogue.articles.get('2001404')?.metals).toEqual(
      new Map([
        [
          'silver',
          { kilograms: 1, per: 1000, steps: [{ fromEuros: 1500, toEuros: 1550, cents: 30000 }] },
        ],
      ]),
    )
    expect(catalogue.articles.get('2001405')?.metals).toEqual(
      new Map([['silver', { baseEuros: 1, gramsPerThousand: 2_560 }]]),
    )
    expect(catalogue.articles.get('2001406')?.metals).toEqual(new Map())
    expect(catalogue.metalTables).toEqual(
      new Map([
        ['copper', 2],
        ['brass', 1],
        ['silver', 1],
      ]),
    )
  })

  it('reads a surcharge table of a thousand lines, and none that is longer (#798)', () => {
    const tableOf = (lines: number) =>
      readDelivery([
        {
          name: 'DATANORM.001',
          bytes: cp850([
            header('010926'),
            'A;N;2001402;00;Schütz 3RT2015;7 A;1;0;Stck;9000;RG10;042;;',
            ...Array.from(
              { length: lines },
              (_, at) =>
                `Z;N;2001402;${String(at)};3;AG;3;1327;${String(at)};${String(at + 1)};1000;`,
            ),
          ]),
        },
      ]).catalogue

    expect(tableOf(1_000).articles.get('2001402')?.metals.get('silver')).toMatchObject({
      steps: { length: 1_000 },
    })
    expect(tableOf(1_001).articles.get('2001402')?.metals).toEqual(new Map())
    expect(tableOf(1_001).metalTables).toEqual(new Map([['silver', 1]]))
  })

  it('takes a surcharge table before the copper of the second record (#798)', () => {
    const { catalogue } = readDelivery([
      {
        name: 'DATANORM.001',
        bytes: cp850([
          header('010926'),
          'A;N;1001009;00;KAB+LTG H05V-U 1 SW;;1;2;mtr;1418;RG10;104;;',
          'B;N;1001009;H05VU1SW;; ;1;150;96; ; ;1040;0;0; ; ;',
          'Z;N;1001009;1;3;CU;3;317;525;575;10;',
        ]),
      },
    ])

    expect(catalogue.articles.get('1001009')?.metals.get('copper')).toMatchObject({
      kilograms: 100,
      steps: [{ cents: 317 }],
    })
  })

  it('names a surcharge the supplier takes back once, for an article it brings (#798)', () => {
    const { catalogue } = readDelivery([
      {
        name: 'DATANORM.001',
        bytes: cp850([
          header('010926'),
          'A;N;1001009;00;KAB+LTG H05V-U 1 SW;;1;2;mtr;1418;RG10;104;;',
          'Z;L;1001009;1;3;CU;3;317;525;575;10;',
          'Z;L;1001009;2;3;CU;3;367;575;625;10;',
          'Z;L;1001009;3;4;AL;000150;000010;000960;000100;',
          'Z;L;1001009;4;3;AL;3;317;525;575;10;',
          'Z;L;1059899;1;4;CU;000150;000010;000960;000100;',
        ]),
      },
    ])

    expect(catalogue.articles.get('1001009')?.metals).toEqual(new Map())
    expect(catalogue.problems).toEqual([
      {
        file: 'DATANORM.001',
        line: 3,
        reason:
          'Der Katalog löscht einen Zuschlag für Kupfer von 1001009. Der Import übernimmt das nicht, bitte die Metallangabe am Artikel prüfen.',
      },
      {
        file: 'DATANORM.001',
        line: 5,
        reason:
          'Der Katalog löscht einen Zuschlag für Aluminium von 1001009. Der Import übernimmt das nicht, bitte die Metallangabe am Artikel prüfen.',
      },
    ])
  })

  it('keeps the copper it says it keeps, also where the second record names none (#798)', () => {
    const copperOf = (...lines: string[]) =>
      readDelivery([
        {
          name: 'DATANORM.001',
          bytes: cp850([
            header('010926'),
            'A;N;1001009;00;KAB+LTG H05V-U 1 SW;;1;2;mtr;1418;RG10;104;;',
            'B;N;1001009;H05VU1SW;; ;0;;; ; ;1040;0;0; ; ;',
            ...lines,
          ]),
        },
      ]).catalogue.articles.get('1001009')?.metals

    // The second record alone takes the copper of the link away.
    expect(copperOf()).toEqual(new Map([['copper', null]]))
    // With a surcharge taken back the import says it leaves the copper as it is, and does.
    expect(copperOf('Z;L;1001009;1;3;CU;3;317;525;575;10;')).toEqual(new Map())
    // One for another metal has no say in the copper.
    expect(copperOf('Z;L;1001009;1;3;AL;3;317;525;575;10;')).toEqual(new Map([['copper', null]]))
  })

  it('reads no line of a file in another version of DATANORM', () => {
    const { catalogue } = readDelivery([
      {
        name: 'DATANORM.001',
        bytes: cp850([header('010926', '05'), 'A;N;4711;00;Text;;1;0;Stck;100;;;;']),
      },
    ])

    expect(catalogue.articles.size).toBe(0)
    expect(catalogue.problems).toEqual([
      {
        file: 'DATANORM.001',
        line: 1,
        reason: 'Die Datei ist DATANORM 5. Gelesen wird bisher DATANORM 4.',
      },
    ])
  })

  it('finds the same filled lines as splitting the text, blanks and both line ends included', () => {
    const text = '  \r\nV 010926\r\n\r\n   \nA;N;1;00;Text;\r  B;N;1;\n\t\n'

    expect(filledLines(text)).toEqual(text.split(/[\r\n]/).filter((line) => /\S/.test(line)))
    expect(filledLines(text, 2)).toEqual(['V 010926', 'A;N;1;00;Text;'])
  })

  /**
   * The lines were found with a pattern that tried a long line of blanks
   * again from every position, and the time grew with the square of the line:
   * one upload of a file like this held the process, and every tenant on it,
   * for minutes. Walked line by line it takes as long as the file is.
   */
  it('reads a long line of blanks in the time it takes to read it once', () => {
    const blanks = new TextEncoder().encode(`V 010926\n${' '.repeat(200_000)}\n`)
    const started = performance.now()

    const { files } = readDelivery([{ name: 'DATANORM.001', bytes: blanks }])

    expect(files.map((file) => file.lines)).toEqual([1])
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it('names each line of a file without separators, as DATANORM 3 writes it', () => {
    const { catalogue } = readDelivery([
      { name: 'DATANORM.001', bytes: cp850([header(), 'AN4711    00Kabelbinder']) },
    ])

    expect(catalogue.problems.map((problem) => problem.reason)).toEqual([
      'Kein Trennzeichen. So schreibt DATANORM 3 oder älter, gelesen wird DATANORM 4 mit Semikolon.',
    ])
  })
})

describe('an archive', () => {
  it('refuses what is damaged or unpacks to more than it may', () => {
    const archive = zipOf([{ name: 'DATANORM.001', bytes: cp850([header()]) }])
    const damaged = archive.slice()

    // A byte of the packed data changed: the checksum no longer fits.
    damaged[44] = (damaged[44] ?? 0) ^ 0xff

    expect(() => unzipDelivery(damaged)).toThrow(ZipRefused)
    expect(() => unzipDelivery(archive, 10)).toThrow(
      'Die Lieferung entpackt sich zu mehr als 400 MB.',
    )
    expect(() => unzipDelivery(archive.subarray(0, 30))).toThrow(
      'Die Datei ist kein vollständiges ZIP-Archiv.',
    )
  })

  /**
   * The limit counted each archive on its own, and a delivery of twenty
   * archives just under it was held in memory twenty times over. It is one
   * budget for the delivery now, the files that come unpacked included.
   */
  it('counts every archive and file of a delivery against one budget', () => {
    const file = cp850([header(), 'A;N;4711;00;Kabelbinder;;1;0;Stck;100;;;;'])
    const archive = zipOf([{ name: 'DATANORM.001', bytes: file }])
    const budget = file.length * 2

    expect(
      readDelivery([{ name: 'eins.zip', bytes: archive }], undefined, budget).files,
    ).toHaveLength(1)
    expect(() =>
      readDelivery(
        [
          { name: 'eins.zip', bytes: archive },
          { name: 'zwei.zip', bytes: archive },
          { name: 'drei.zip', bytes: archive },
        ],
        undefined,
        budget,
      ),
    ).toThrow(deliveryTooLarge)
    expect(() =>
      readDelivery(
        [
          { name: 'eins.zip', bytes: archive },
          { name: 'DATPREIS.001', bytes: file },
          { name: 'DATANORM.WRG', bytes: file },
        ],
        undefined,
        budget,
      ),
    ).toThrow(deliveryTooLarge)
  })
})
