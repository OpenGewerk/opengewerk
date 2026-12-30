import { describe, expect, it } from 'vitest'

import { zipBytes } from '../privacy/zip.js'
import { readStatements, UnreadableStatement } from './read-camt.js'
import { type CamtEntry, camtStatement } from './test-camt.js'

/** The statements of a bank (#333), in both versions the German banks write. */

const iban = 'DE02120300000000202051'
const bytes = (text: string) => new TextEncoder().encode(text)
const read = (entries: readonly CamtEntry[], change = {}) =>
  readStatements(bytes(camtStatement(iban, entries, change)))[0]?.transactions ?? []
const came: CamtEntry = {
  on: '2026-11-20',
  cents: 119_000,
  name: 'Thomas Berg & Söhne',
  iban: 'DE89370400440532013000',
  purpose: 'Rechnung RE-2026-0042 vom 03.11.2026, vielen Dank für die schnelle Arbeit',
}

describe('a statement', () => {
  it.each([2, 8] as const)('is read in version %i, as CAMT.053 and as CAMT.052', (version) => {
    for (const report of [false, true]) {
      expect(
        readStatements(
          bytes(
            camtStatement(iban, [came, { on: '2026-11-21', cents: -890 }], {
              version,
              report,
              madeAt: '2026-11-22T06:00:00+01:00',
            }),
          ),
        ),
      ).toEqual([
        {
          iban,
          bank: 'Volksbank Musterstadt',
          madeOn: '2026-11-22',
          transactions: [
            {
              bookedOn: '2026-11-20',
              valueOn: '2026-11-20',
              amountCents: 119_000,
              partnerName: 'Thomas Berg & Söhne',
              partnerIban: 'DE89370400440532013000',
              // The lines of the bank are put together with a space, wherever they broke.
              purpose: (came.purpose?.match(/.{1,35}/gsu) ?? []).join(' ').replace(/ +/g, ' '),
              whole: null,
              reference: null,
              occurrence: 1,
              entry: null,
              statement: 1,
            },
            {
              bookedOn: '2026-11-21',
              valueOn: '2026-11-21',
              amountCents: -890,
              partnerName: null,
              partnerIban: null,
              // Nothing said about it but by the bank itself.
              purpose: 'Buchung der Bank',
              whole: null,
              reference: null,
              occurrence: 1,
              entry: null,
              statement: 1,
            },
          ],
        },
      ])
    }
  })

  it('names who is on the other side also where money came back, whatever roles the bank keeps', () => {
    const other = { name: 'Thomas Berg', iban: 'DE89370400440532013000' }

    for (const version of [2, 8] as const) {
      // A transfer nobody could be found for, and a debit the bank took back.
      for (const cents of [11_900, -11_900]) {
        for (const returnedTo of [undefined, iban]) {
          expect(
            read(
              [
                {
                  on: '2026-11-20',
                  cents,
                  ...other,
                  ...(returnedTo !== undefined && { returnedTo }),
                },
              ],
              { version },
            ),
          ).toMatchObject([
            { amountCents: cents, partnerName: other.name, partnerIban: other.iban },
          ])
        }
      }
    }
  })

  it.each([
    ['<Dt>2026-11-20</Dt>', '2026-11-20'],
    ['<Dt>2026-11-20+01:00</Dt>', '2026-11-20'],
    ['<DtTm>2026-11-20T10:00:00</DtTm>', '2026-11-20'],
    ['<DtTm>2026-11-20T23:30:00.000+01:00</DtTm>', '2026-11-20'],
    // Half past midnight here.
    ['<DtTm>2026-11-20T23:30:00Z</DtTm>', '2026-11-21'],
    // The end of a day, however it is written.
    ['<DtTm>2026-12-31T24:00:00</DtTm>', '2026-12-31'],
    ['<DtTm>2026-12-31T24:00:00+01:00</DtTm>', '2026-12-31'],
    ['<DtTm>2027-01-01T00:00:00+01:00</DtTm>', '2027-01-01'],
    ['<Dt>2026-11-20x</Dt>', null],
    ['<Dt>2026-11-31</Dt>', null],
    ['<Dt>2026-11-20T10:00:00</Dt>', null],
    ['<DtTm>2026-11-20</DtTm>', null],
    ['<DtTm>2026-11-20Tmorgens</DtTm>', null],
    ['<DtTm>2026-11-20T25:00:00</DtTm>', null],
    // No place is further from Greenwich than 14 hours.
    ['<Dt>2026-11-20+14:00</Dt>', '2026-11-20'],
    ['<DtTm>2026-11-20T10:00:00+14:00</DtTm>', '2026-11-19'],
    ['<Dt>2026-11-20+14:01</Dt>', null],
    ['<DtTm>2026-11-20T10:00:00-15:00</DtTm>', null],
    ['<Dt>2026-11-20+01:60</Dt>', null],
  ])('is booked on the day %s names', (written, day) => {
    const file = camtStatement(iban, [came]).replace(
      '<BookgDt><Dt>2026-11-20</Dt></BookgDt>',
      `<BookgDt>${written}</BookgDt>`,
    )
    const days = () =>
      readStatements(bytes(file))[0]?.transactions.map((each) => each.bookedOn as string)

    if (day === null) {
      expect(days).toThrow(/ohne lesbaren Betrag oder Tag/)
    } else {
      expect(days()).toEqual([day])
    }
  })

  it('says the numbers a payer gave in fields of their own, each once', () => {
    const invoice = (number: string) => `<RfrdDocInf><Nb>${number}</Nb></RfrdDocInf>`
    const reference = (number: string) => `<CdtrRefInf><Ref>${number}</Ref></CdtrRefInf>`
    const said = (strd: string, purpose = '<Ustrd>Danke</Ustrd>') =>
      readStatements(
        bytes(
          camtStatement(iban, [{ ...came, purpose: 'Danke' }]).replace(
            '<Ustrd>Danke</Ustrd>',
            `${purpose}<Strd>${strd}</Strd>`,
          ),
        ),
      )[0]?.transactions[0]?.purpose

    expect(said(invoice('RE-2026-0042') + invoice('RE-2026-0043'))).toBe(
      'Danke RE-2026-0042 RE-2026-0043',
    )
    expect(said(invoice('RE-2026-0042') + reference('RF18539007547034'), '')).toBe(
      'RE-2026-0042 RF18539007547034',
    )
    expect(said(invoice('RE-2026-0042') + reference('RE-2026-0042'))).toBe('Danke RE-2026-0042')
  })

  it('goes by the sign where the bank names both, and the other side has another account', () => {
    const both = camtStatement(iban, [came]).replace(
      '<RltdPties>',
      '<RltdPties><Cdtr><Pty><Nm>Elektro Nord GmbH</Nm></Pty></Cdtr>',
    )

    expect(readStatements(bytes(both))[0]?.transactions).toMatchObject([
      { partnerName: came.name, partnerIban: came.iban },
    ])
  })

  it('keeps the name beside the account of the statement where nobody else is named', () => {
    const cash = { on: '2026-11-20', cents: 50_000, name: 'Thomas Berg', iban }

    // Cash paid in, say: the bank names nobody but the one who brought it.
    expect(read([cash])).toMatchObject([{ partnerName: 'Thomas Berg', partnerIban: iban }])
    // The account of the statement on both sides.
    expect(read([{ ...cash, returnedTo: iban }])).toMatchObject([
      { partnerName: 'Elektro Nord GmbH', partnerIban: iban },
    ])
  })

  it('has the number of the bank for each, and counts those alike within itself alone', () => {
    const fee = { on: '2026-11-20', cents: -890 }

    expect(
      read([{ ...fee, reference: '2026112000017' }, { ...fee, reference: 'NONREF' }, fee]).map(
        (each) => [each.reference, each.occurrence],
      ),
    ).toEqual([
      ['2026112000017', 1],
      [null, 1],
      [null, 2],
    ])
    // Nothing at the details is no number: the one of the entry holds then.
    expect(
      read([{ ...fee, reference: 'BANK-17', ownReference: 'NONREF' }]).map(
        (each) => each.reference,
      ),
    ).toEqual(['BANK-17'])
    expect(
      read(['0000000000', '---', 'B-0'].map((reference) => ({ ...fee, reference }))).map(
        (each) => each.reference,
      ),
    ).toEqual([null, null, 'B-0'])
  })

  it('counts the parts of a batch that have only its number, whoever paid them', () => {
    const parts = ['Berg', 'Lang'].map((name) => ({ cents: 10_000, name, purpose: `RE-${name}` }))

    expect(
      read([{ on: '2026-11-20', cents: 20_000, reference: 'BATCH-1', parts }]).map((each) => [
        each.partnerName,
        each.reference,
        each.occurrence,
      ]),
    ).toEqual([
      ['Berg', 'BATCH-1', 1],
      ['Lang', 'BATCH-1', 2],
    ])
  })

  it('counts anew in each statement, so that the same one in two is the same', async () => {
    const day = (name: string) => ({
      name,
      bytes: () => Promise.resolve(bytes(camtStatement(iban, [came]))),
    })
    const both = readStatements(await zipBytes([day('a.xml'), day('b.xml')], { time: 0, date: 33 }))

    expect(both[0]?.transactions.map((each) => each.occurrence)).toEqual([1, 1])
  })

  it('is from the day the bank made it, of several the last, and of none where one does not say', async () => {
    const file = (madeAt?: string, statementMadeAt?: string) =>
      bytes(camtStatement(iban, [came], { madeAt, statementMadeAt }))
    const madeOn = (each: Uint8Array) => readStatements(each)[0]?.madeOn
    const zip = (...files: Uint8Array[]) =>
      zipBytes(
        files.map((each, index) => ({
          name: `${String(index)}.xml`,
          bytes: () => Promise.resolve(each),
        })),
        { time: 0, date: 33 },
      )

    expect(madeOn(file('2027-01-02T06:15:00'))).toBe('2027-01-02')
    // The statement knows it better than the message around it, and in Germany.
    expect(madeOn(file('2027-01-02T06:15:00', '2026-12-31T23:30:00Z'))).toBe('2027-01-01')
    expect(madeOn(file())).toBeNull()
    expect(madeOn(file('gestern'))).toBeNull()
    // Its own is unreadable, which the day of the message does not make up for.
    expect(madeOn(file('2027-01-02T06:15:00', 'gestern'))).toBeNull()
    // In Germany already in the year 10000, which is no day to count from.
    expect(madeOn(file('9999-12-31T23:59:59Z'))).toBeNull()
    expect(
      madeOn(
        await zip(
          file('2026-12-01T06:00:00'),
          file('2027-01-02T06:00:00'),
          file('2026-12-02T06:00:00'),
        ),
      ),
    ).toBe('2027-01-02')
    expect(
      madeOn(await zip(file('2026-12-01T06:00:00'), file(), file('2026-12-02T06:00:00'))),
    ).toBeNull()
  })

  it('counts two that differ in the day of their value alone as two', () => {
    const card = { on: '2026-12-12', cents: -5_000, name: 'Baumarkt', purpose: 'Karte' }

    expect(
      read([card, { ...card, valueOn: '2026-12-14' }]).map((each) => [
        each.valueOn,
        each.occurrence,
      ]),
    ).toEqual([
      ['2026-12-12', 1],
      ['2026-12-14', 2],
    ])
  })

  it('is read in one go with thousands of payers in one entry, each in details of its own', () => {
    const parts = Array.from({ length: 8_000 }, (_, index) => ({
      cents: 100,
      name: 'Zahler',
      purpose: `RE-${String(index)}`,
    }))
    const text = camtStatement(iban, [{ on: '2026-11-20', cents: 800_000, parts }]).replaceAll(
      '</TxDtls><TxDtls>',
      '</TxDtls></NtryDtls><NtryDtls><TxDtls>',
    )

    // Looked through once for each of them, this would take half a minute.
    expect(readStatements(bytes(text))[0]?.transactions).toHaveLength(8_000)
  })

  it('knows what is a part of the same entry, whether it is told as one or in parts', () => {
    const batch = { on: '2026-11-20', cents: 30_000, reference: 'S-1' }
    const parts = [
      { cents: 10_000, name: 'Berg' },
      { cents: 20_000, name: 'Lang' },
    ]
    const entries = (each: readonly CamtEntry[]) => read(each).map((row) => row.entry)
    const [whole] = entries([batch])

    expect(whole).toContain('S-1')
    expect(entries([{ ...batch, parts }])).toEqual([whole, whole])
    // Its details may have a number of their own later on, and it stays the same.
    expect(entries([{ ...batch, ownReference: 'E-7' }])).toEqual([whole])
    // Twice in one statement are two, and so is another amount, day or number.
    expect(entries([batch, batch])[1]).not.toBe(whole)
    expect(entries([{ ...batch, cents: 30_001 }])).not.toEqual([whole])
    expect(entries([{ ...batch, on: '2026-11-21' }])).not.toEqual([whole])
    expect(entries([{ ...batch, reference: 'S-2' }])).not.toEqual([whole])
    // Without a number of the bank nothing tells one entry from another.
    expect(entries([{ ...batch, reference: 'NONREF' }])).toEqual([null])
  })

  it('tells two apart that differ only behind what is kept of a long purpose', () => {
    const long = 'Rechnung RE-2026-0042 und weitere, '.repeat(40)
    const told = (entries: readonly CamtEntry[]) =>
      read(entries).map((each) => [each.occurrence, [...each.purpose].length, each.whole !== null])
    const entry = { on: '2026-11-20', cents: 119_000 }
    // Parts that do not add up: one transaction with what all of them say.
    const batch = (last: string) => ({
      ...entry,
      parts: [
        { cents: 100, purpose: long },
        { cents: 200, purpose: last },
      ],
    })

    for (const [one, other] of [
      [
        { ...entry, purpose: `${long}A` },
        { ...entry, purpose: `${long}B` },
      ],
      [batch('A'), batch('B')],
      // Also where one of the parts alone is longer than what is kept.
      [batch(`${long}A`), batch(`${long}B`)],
    ] as const) {
      expect(told([one, other])).toEqual([
        [1, 1_000, true],
        [1, 1_000, true],
      ])
      // The very same twice in one statement are still two of the same.
      expect(told([one, one])).toEqual([
        [1, 1_000, true],
        [2, 1_000, true],
      ])
    }

    // With the spaces where the bank breaks it, just as long as what is kept: nothing is missing.
    expect(told([{ ...entry, purpose: 'A'.repeat(973) }])).toEqual([[1, 1_000, false]])
  })

  // Spaces go with the reading of the text, digits only with what is made of it.
  it.each([
    ['before it', `${' '.repeat(3_000_000)}2027-01-02T06:15:00`],
    ['in its seconds', `2027-01-02T06:15:00.${'1'.repeat(3_000_000)}`],
  ])(
    'goes through a long day of the message once, and not for each of its statements: %s',
    (_, madeAt) => {
      const text = camtStatement(iban, [came], { madeAt: '2027-01-02T06:15:00' })
      const each = /<Stmt>.*<\/Stmt>/su.exec(text)?.[0] ?? ''
      const long = text.replace('2027-01-02T06:15:00', madeAt).replace(each, each.repeat(8_000))
      const [found] = readStatements(bytes(long))

      expect(each).not.toBe('')
      expect(found?.madeOn).toBe('2027-01-02')
      expect(found?.transactions).toHaveLength(8_000)
    },
    5_000,
  )

  it('goes through a long text of the bank once, and not for each payer of the entry', () => {
    const parts = Array.from({ length: 400 }, () => ({ cents: 100 }))
    const text = camtStatement(iban, [{ on: '2026-11-20', cents: 40_000, parts }]).replace(
      'Buchung der Bank',
      'Lohn und Gehalt '.repeat(150_000),
    )
    const found = readStatements(bytes(text))[0]?.transactions ?? []

    // Cut for each of them, this would take half a minute.
    expect(found).toHaveLength(400)
    expect(found[399]?.purpose).toHaveLength(1_000)
  }, 5_000)

  it('has the parts of a batch that makes nothing together, and nothing else of no amount', () => {
    const batch = (...cents: readonly number[]): CamtEntry => ({
      on: '2026-11-20',
      cents: 0,
      purpose: 'Sammler',
      parts: cents.map((each) => ({ cents: each, purpose: `Teil ${String(each)}` })),
    })

    expect(read([batch(11_900, -11_900)]).map((each) => [each.amountCents, each.purpose])).toEqual([
      [11_900, 'Teil 11900'],
      [-11_900, 'Teil -11900'],
    ])
    expect(read([batch(), batch(11_900, -10_000), batch(100, 0, -100)])).toEqual([])
  })

  it('has no more than 50,000, counted over all of its entries and files', async () => {
    const batch = (count: number): CamtEntry => ({
      on: '2026-11-20',
      cents: count,
      parts: Array.from({ length: count }, () => ({ cents: 1 })),
    })
    const file = (...counts: readonly number[]) => bytes(camtStatement(iban, counts.map(batch)))
    const packed = await zipBytes(
      [30_000, 20_001].map((count) => ({
        name: `${String(count)}.xml`,
        bytes: () => Promise.resolve(file(count)),
      })),
      { time: 0, date: 33 },
    )

    expect(readStatements(file(30_000, 20_000))[0]?.transactions).toHaveLength(50_000)

    for (const many of [file(50_001), file(30_000, 20_001), packed]) {
      expect(() => readStatements(many)).toThrow(/mehr als 50\.000 Umsätze/)
    }
  })

  it('leaves out what is only announced', () => {
    expect(
      read([{ ...came, cents: 700, status: 'PDNG' }, came]).map((each) => each.amountCents),
    ).toEqual([came.cents])
  })

  it.each([2, 8] as const)('takes a batch apart where its parts add up (%i)', (version) => {
    const parts = [
      { cents: 10_000, name: 'Familie Berg', purpose: 'RE-1001' },
      { cents: 20_000, name: 'Familie Lang', purpose: 'RE-1002' },
    ]

    expect(
      read([{ on: '2026-11-20', cents: 30_000, parts }], { version }).map((each) => [
        each.amountCents,
        each.partnerName,
        each.purpose,
      ]),
    ).toEqual([
      [10_000, 'Familie Berg', 'RE-1001'],
      [20_000, 'Familie Lang', 'RE-1002'],
    ])
    // One the parts of which are not all of it stays the one amount the account moved, and
    // belongs to none of those who paid.
    expect(read([{ on: '2026-11-20', cents: 29_850, parts }], { version })).toMatchObject([
      {
        amountCents: 29_850,
        partnerName: null,
        partnerIban: null,
        purpose: 'Sammelbuchung: RE-1001; RE-1002',
      },
    ])
    // Numbers that add up are not all of it where one of them is of another currency.
    expect(
      read(
        [
          {
            on: '2026-11-20',
            cents: 30_000,
            parts: parts.map((each, index) => (index === 0 ? { ...each, currency: 'USD' } : each)),
          },
        ],
        { version },
      ).map((each) => [each.amountCents, each.partnerName]),
    ).toEqual([[30_000, null]])
    // Where the parts say nothing, what stands at the entry is all there is.
    const silent = parts.map(({ cents, name }) => ({ cents, name }))

    expect(read([{ on: '2026-11-20', cents: 29_850, parts: silent }], { version })).toMatchObject([
      { purpose: 'Sammelbuchung: Buchung der Bank' },
    ])
  })

  it('comes as a ZIP with one file a day, put together by account', async () => {
    const other = 'DE89370400440532013000'
    const packed = (name: string, text: string) => ({
      name,
      bytes: () => Promise.resolve(bytes(text)),
    })
    const archive = await zipBytes(
      [
        packed('2026-11-19.xml', camtStatement(iban, [{ ...came, on: '2026-11-19' }])),
        packed('2026-11-20.xml', camtStatement(iban, [came])),
        packed('zweites.xml', camtStatement(other, [came])),
        packed('liesmich.txt', 'Kein Auszug'),
      ],
      { time: 0, date: 33 },
    )

    const found = readStatements(archive)

    expect(found.map((each) => [each.iban, each.transactions.length])).toEqual([
      [iban, 2],
      [other, 1],
    ])
    expect(found[0]?.transactions.map((each) => each.statement)).toEqual([1, 2])
  })

  it('may have as many parts as one file has, all of its files together', async () => {
    const filled = `${camtStatement(iban, [came])}<!--${'<'.repeat(1_300_000)}-->`
    const archive = (count: number) =>
      zipBytes(
        Array.from({ length: count }, (_, index) => ({
          name: `${String(index)}.xml`,
          bytes: () => Promise.resolve(bytes(filled)),
        })),
        { time: 0, date: 33 },
      )
    const [one, two] = [await archive(1), await archive(2)]

    expect(readStatements(one)[0]?.transactions).toHaveLength(1)
    expect(() => readStatements(two)).toThrow(/zu groß/)
  })
})

describe('a file that is none', () => {
  it.each([
    ['text', 'Datum;Betrag\r\n20.11.2026;1190,00'],
    ['another XML', '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"/>'],
    ['no statement inside', '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"/>'],
    // A statement in every other way, so that nothing else refuses it.
    [
      'a document type',
      camtStatement(iban, [came]).replace(
        '?>',
        '?><!DOCTYPE Document [<!ENTITY x SYSTEM "file:///etc/passwd">]>',
      ),
    ],
  ])('is refused with what to look for: %s', (_, text) => {
    expect(() => readStatements(bytes(text))).toThrow(UnreadableStatement)
    expect(() => readStatements(bytes(text))).toThrow(/CAMT/)
  })

  it.each([
    // Filled up behind the statement, so that nothing but its size refuses it.
    ['heavier than what is read', ' '.repeat(10_000_001)],
    ['of more parts than are read', `<!--${'<'.repeat(2_500_001)}-->`],
  ])('is refused for its size, with what to do about it: %s', (_, filled) => {
    expect(() => readStatements(bytes(camtStatement(iban, [came]) + filled))).toThrow(
      /zu groß.*kürzeren Zeitraum/,
    )
  })

  it('is one in another currency, with a wrong IBAN, or an amount nobody can read', () => {
    expect(() => read([{ ...came, currency: 'USD' }])).toThrow(/in Euro/)
    expect(() => readStatements(bytes(camtStatement('DE02120300000000202052', [came])))).toThrow(
      /IBAN/,
    )
    expect(() =>
      readStatements(bytes(camtStatement(iban, [came]).replace('>1190.00<', '>1.190,00<'))),
    ).toThrow(/ohne lesbaren Betrag/)
    // With a sign of its own beside its side, it would come in as what went out.
    expect(() =>
      readStatements(bytes(camtStatement(iban, [came]).replace('>1190.00<', '>-1190.00<'))),
    ).toThrow(/ohne lesbaren Betrag/)
  })
})
