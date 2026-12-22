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
            camtStatement(iban, [came, { on: '2026-11-21', cents: -890 }], { version, report }),
          ),
        ),
      ).toEqual([
        {
          iban,
          bank: 'Volksbank Musterstadt',
          transactions: [
            {
              bookedOn: '2026-11-20',
              valueOn: '2026-11-20',
              amountCents: 119_000,
              partnerName: 'Thomas Berg & Söhne',
              partnerIban: 'DE89370400440532013000',
              // The lines of the bank are put together with a space, wherever they broke.
              purpose: (came.purpose?.match(/.{1,35}/gsu) ?? []).join(' ').replace(/ +/g, ' '),
              reference: null,
              occurrence: 1,
            },
            {
              bookedOn: '2026-11-21',
              valueOn: '2026-11-21',
              amountCents: -890,
              partnerName: null,
              partnerIban: null,
              // Nothing said about it but by the bank itself.
              purpose: 'Buchung der Bank',
              reference: null,
              occurrence: 1,
            },
          ],
        },
      ])
    }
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

    expect(readStatements(archive).map((each) => [each.iban, each.transactions.length])).toEqual([
      [iban, 2],
      [other, 1],
    ])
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

  it('is one in another currency, with a wrong IBAN, or an amount nobody can read', () => {
    expect(() => read([{ ...came, currency: 'USD' }])).toThrow(/in Euro/)
    expect(() => readStatements(bytes(camtStatement('DE02120300000000202052', [came])))).toThrow(
      /IBAN/,
    )
    expect(() =>
      readStatements(bytes(camtStatement(iban, [came]).replace('>1190.00<', '>1.190,00<'))),
    ).toThrow(/ohne lesbaren Betrag/)
  })
})
