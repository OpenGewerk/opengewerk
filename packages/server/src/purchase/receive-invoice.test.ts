import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ChildProcess } from 'node:child_process'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { constants, deflateRawSync, deflateSync } from 'node:zlib'

import {
  decodePDFRawStream,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  type PDFObject,
  PDFRawStream,
  PDFString,
} from '@cantoo/pdf-lib'
import { invoiceFindings, isCreditNote } from '@opengewerk/domain/received-invoice'
import { xmlRegisterInputProvider } from 'libxml2-wasm'
import { describe, expect, it } from 'vitest'

import { atOnce } from '../apart.js'
import { ciiInvoice } from '../documents/cii.js'
import {
  cancellation,
  correction,
  finalInvoice,
  perHundred,
  samples,
} from '../documents/test-samples.js'
import { zugferdPdf } from '../documents/zugferd.js'
import { invoiceTags, largestInvoiceXmlBytes, mostText } from './invoice-xml.js'
import { invoiceInPdf } from './pdf-invoice.js'
import { mostUnpackedBytes, readingBudget, readReceived, readToKeep } from './read-received.js'
import {
  mostInvoiceAttachments,
  readInvoiceAttachments,
  readInvoiceFile,
  readInvoiceXml,
  schemaFindings,
} from './receive-invoice.js'
import { ublCreditNote, ublInvoice } from './test-received.js'

const bytes = (xml: string) => new TextEncoder().encode(xml)
const read = (xml: string) => readInvoiceXml(bytes(xml))
/** The business the files are for. */
const north = 'north'
const readFile = (file: Uint8Array, budget = readingBudget()) => readInvoiceFile(file, budget)
const sum = (cents: readonly (number | null)[]) =>
  cents.reduce<number>((all, each) => all + (each ?? 0), 0)

/** A PDF of one empty page with files attached under their names. */
async function pdfWith(files: Readonly<Record<string, string>>): Promise<Uint8Array> {
  const document = await PDFDocument.create()

  document.addPage()

  for (const [name, content] of Object.entries(files)) {
    await document.attach(bytes(content), name, { mimeType: 'text/xml' })
  }

  return document.save()
}

interface RawPaper {
  /** What the paper is listed under, which need not be the name of its file. */
  readonly key: string
  readonly name: string
  readonly content: Uint8Array
  /** As they lie in the PDF, and what the PDF says of how they are packed. */
  readonly filter?: string | null
}

/** A PDF with its papers listed as other programs list them, in one list or below a branch each. */
async function rawPdf(
  papers: readonly RawPaper[],
  shape: 'names' | 'kids' | 'associated' = 'names',
): Promise<Uint8Array> {
  const document = await PDFDocument.create()

  document.addPage()

  const { context, catalog } = document
  const listed = papers.map(({ key, name, content, filter = null }): [PDFObject, PDFObject] => [
    PDFString.of(key),
    context.register(
      context.obj({
        Type: 'Filespec',
        F: PDFString.of(name),
        UF: PDFHexString.fromText(name),
        EF: {
          F: context.register(
            PDFRawStream.of(
              context.obj({
                Type: 'EmbeddedFile',
                Length: content.byteLength,
                ...(filter === null ? {} : { Filter: filter }),
              }),
              content,
            ),
          ),
        },
      }),
    ),
  ])

  if (shape === 'associated') {
    catalog.set(PDFName.of('AF'), context.obj(listed.map(([, paper]) => paper)))
  } else {
    const tree =
      shape === 'names'
        ? context.obj({ Names: listed.flat() })
        : context.obj({
            Kids: listed.map((each) => context.register(context.obj({ Names: each }))),
          })

    catalog.set(PDFName.of('Names'), context.obj({ EmbeddedFiles: context.register(tree) }))
  }

  return document.save()
}

const packedInvoice = (change: Partial<RawPaper> = {}): RawPaper => ({
  key: 'factur-x.xml',
  name: 'factur-x.xml',
  content: deflateSync(ublInvoice),
  filter: 'FlateDecode',
  ...change,
})

describe('an invoice in CII', () => {
  it('comes back from what OpenGewerk writes itself, every sample to the cent', () => {
    for (const { name, profile, content } of samples) {
      const invoice = read(ciiInvoice(content, profile))
      const sign = isCreditNote(invoice) ? -1 : 1

      expect({
        name,
        syntax: invoice.syntax,
        number: invoice.number,
        issuedOn: invoice.issuedOn,
        currency: invoice.currency,
        net: invoice.totals.netCents,
        tax: invoice.totals.taxCents,
        gross: invoice.totals.grossCents,
        unread: invoice.unread,
      }).toEqual({
        name,
        syntax: 'cii',
        number: content.number,
        issuedOn: content.documentDate,
        currency: 'EUR',
        net: sign * content.billed.netCents || 0,
        tax: sign * content.billed.taxCents || 0,
        gross: sign * content.billed.grossCents || 0,
        unread: [],
      })
      expect(sum(invoice.lines.map((line) => line.netCents))).toBe(invoice.totals.linesCents)
      expect(sum(invoice.taxes.map((tax) => tax.taxableCents))).toBe(invoice.totals.netCents)
      expect(sum(invoice.taxes.map((tax) => tax.taxCents))).toBe(invoice.totals.taxCents)
    }
  })

  // The CI hands the same samples to the validator of the KoSIT, which passes
  // them all: a rule of ours that finds something there is wrong.
  it('breaks no rule in any sample the validator of the KoSIT passes', () => {
    for (const { name, profile, content } of samples) {
      expect({ [name]: invoiceFindings(read(ciiInvoice(content, profile))) }).toEqual({
        [name]: [],
      })
    }
  })

  it('says who wrote it, what was delivered and how to pay', () => {
    const invoice = read(ciiInvoice(finalInvoice, 'xrechnung'))

    expect(invoice).toMatchObject({
      specification: 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
      type: '877',
      buyerReference: '04011000-12345-03',
      periodFrom: '2026-09-01',
      periodUntil: '2026-09-15',
      seller: {
        name: 'Elektro Nord GmbH',
        vatId: 'DE123456789',
        taxNumber: '22/815/08154',
        registration: 'Amtsgericht Hamburg HRB 12345',
        street: 'Hafenstraße 12',
        postalCode: '20457',
        city: 'Hamburg',
        country: 'DE',
        phone: '+49 40 1234567',
        email: 'rechnung@elektro-nord.example',
      },
      buyer: {
        name: 'Hausverwaltung Kramer GmbH',
        vatId: 'DE987654321',
        taxNumber: null,
        email: null,
        electronicAddress: 'buchhaltung@kramer-hv.example',
      },
      payments: [{ means: '58', iban: 'DE02120300000000202051', bic: 'BYLADEM1001' }],
      taxes: [
        { category: 'S', rate: '19', taxableCents: -602_035, taxCents: -114_387 },
        { category: 'S', rate: '7', taxableCents: 3_990, taxCents: 279 },
      ],
    })
    expect(invoice.lines[4]).toMatchObject({
      number: '2.3',
      name: 'Montage "Küche" & Bad <innen>',
      quantity: '2.5',
      unit: 'HUR',
      unitPrice: '68.00',
      netCents: 17_000,
    })
  })

  it('keeps the quantity a price is for, and the code of a correction and a credit note', () => {
    const [line] = read(ciiInvoice(perHundred, 'xrechnung')).lines

    expect(line).toMatchObject({ priceBase: '100' })
    expect(read(ciiInvoice(cancellation, 'xrechnung'))).toMatchObject({
      type: '384',
      precedes: [{ number: 'RE-2026-0003', on: '2026-09-21' }],
    })
    expect(isCreditNote(read(ciiInvoice(cancellation, 'xrechnung')))).toBe(false)
    expect(isCreditNote(read(ciiInvoice(correction, 'xrechnung')))).toBe(true)
  })
})

describe('an invoice in UBL', () => {
  it('reads into the same shape', () => {
    expect(read(ublInvoice)).toEqual({
      syntax: 'ubl',
      specification: 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
      number: 'RG-88123',
      type: '380',
      issuedOn: '2026-12-01',
      dueOn: '2026-12-31',
      deliveredOn: '2026-11-28',
      periodFrom: '2026-11-01',
      periodUntil: '2026-11-30',
      currency: 'EUR',
      buyerReference: 'Auftrag 2026-0042',
      orderReference: 'B-17',
      notes: ['Es gelten unsere Lieferbedingungen.'],
      precedes: [{ number: 'RG-88001', on: '2026-11-02' }],
      seller: {
        name: 'Elektro-Großhandel Müller GmbH & Co. KG',
        tradingName: 'EGH',
        vatId: 'DE123456789',
        taxNumber: '38001/12345',
        registration: 'HRA 700123',
        identifier: 'L-4711',
        street: 'Industriestraße 5',
        addition: 'Tor 2',
        postalCode: '68169',
        city: 'Mannheim',
        country: 'DE',
        contactName: 'Jana Öztürk',
        phone: '0621 1234-0',
        email: 'j.oeztuerk@elektro-grosshandel.example',
        electronicAddress: 'rechnung@elektro-grosshandel.example',
      },
      representativeVatId: null,
      buyer: {
        name: 'Nordwind Elektro',
        tradingName: null,
        vatId: null,
        taxNumber: null,
        registration: null,
        identifier: null,
        street: 'Werkstraße 1',
        addition: null,
        postalCode: '69115',
        city: 'Heidelberg',
        country: 'DE',
        contactName: null,
        phone: null,
        email: null,
        electronicAddress: null,
      },
      lines: [
        {
          number: '1',
          name: 'NYM-J 3x1,5',
          description: 'Mantelleitung, grau',
          sellerArticle: 'K-315',
          standardArticle: '4012345678901',
          note: 'Trommel',
          quantity: '250',
          unit: 'MTR',
          unitPrice: '40.0000',
          priceBase: '100',
          netCents: 10_000,
          category: 'S',
          rate: '19',
        },
        {
          number: '2',
          name: 'Tabellenbuch Elektrotechnik',
          description: null,
          sellerArticle: null,
          standardArticle: null,
          note: null,
          quantity: '1',
          unit: 'H87',
          unitPrice: '25.70',
          priceBase: null,
          netCents: 2_570,
          category: 'S',
          rate: '7.00',
        },
      ],
      allowances: [
        { charge: false, amountCents: 1_000, reason: 'Jahresrabatt', category: 'S', rate: '19' },
        { charge: true, amountCents: 1_500, reason: 'FC', category: 'S', rate: '19' },
      ],
      taxes: [
        { category: 'S', rate: '19', taxableCents: 10_500, taxCents: 1_995, exemption: null },
        { category: 'S', rate: '7.00', taxableCents: 2_570, taxCents: 180, exemption: null },
      ],
      totals: {
        linesCents: 12_570,
        allowancesCents: 1_000,
        chargesCents: 1_500,
        netCents: 13_070,
        taxCents: 2_175,
        grossCents: 15_245,
        prepaidCents: 5_000,
        roundingCents: null,
        payableCents: 10_245,
      },
      payments: [
        {
          means: '58',
          iban: 'DE02120300000000202051',
          accountName: 'Elektro-Großhandel Müller',
          bic: 'BYLADEM1001',
          reference: 'RG-88123',
        },
        {
          means: '58',
          iban: 'DE02500105170137075030',
          accountName: null,
          bic: null,
          reference: null,
        },
      ],
      paymentTerms: '#SKONTO#TAGE=10#PROZENT=2.00#',
      attachments: [{ name: 'lieferschein-5512.pdf', mediaType: 'application/pdf', sizeBytes: 9 }],
      unread: [],
    })
  })

  it('breaks no rule, with a discount, freight and two rates', () => {
    expect(invoiceFindings(read(ublInvoice))).toEqual([])
  })

  it('reads a credit note, whose elements have names of their own', () => {
    const credit = read(ublCreditNote)

    expect(isCreditNote(credit)).toBe(true)
    expect(credit).toMatchObject({
      number: 'GS-210',
      type: '381',
      issuedOn: '2026-12-08',
      dueOn: '2026-12-22',
      precedes: [{ number: 'RG-88123', on: null }],
      lines: [{ quantity: '250', unit: 'MTR', netCents: 10_000 }],
      totals: { payableCents: 11_900 },
    })
  })

  it('names what it cannot read instead of leaving it out', () => {
    const broken = ublInvoice
      .replace('<cbc:DueDate>2026-12-31<', '<cbc:DueDate>2026-12-32<')
      .replace('>102.45</cbc:PayableAmount>', '>102,45</cbc:PayableAmount>')
    const invoice = read(broken)

    expect(invoice.dueOn).toBeNull()
    expect(invoice.totals.payableCents).toBeNull()
    expect(invoice.unread).toEqual([
      { term: 'BT-9', value: '2026-12-32' },
      { term: 'BT-115', value: '102,45' },
    ])
  })
})

/** An e-invoice as a PDF that brings objects of so many megabytes along, a kilobyte each in the file. */
async function packedTo(megabytes: number): Promise<Buffer> {
  const whole = Buffer.from(await rawPdf([packedInvoice()]))
  // The same megabyte of nothing again and again.
  const start = deflateSync(Buffer.alloc(1_000_000, 32), { finishFlush: constants.Z_FULL_FLUSH })
  const again = deflateRawSync(Buffer.alloc(1_000_000, 32), {
    finishFlush: constants.Z_FULL_FLUSH,
  })
  const objects = Buffer.concat([start, ...Array.from({ length: megabytes }, () => again)])
  const first = whole.toString('latin1').search(/\d+ 0 obj/)

  // Put in by hand: the library that writes the file here leaves such a one out.
  return Buffer.concat([
    whole.subarray(0, first),
    Buffer.from(
      `999 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${String(objects.byteLength)} >>\nstream\n`,
    ),
    objects,
    Buffer.from('\nendstream\nendobj\n\n'),
    whole.subarray(first),
  ])
}

/**
 * The largest buffer the PDF library unpacks into until `stop`, seen where its
 * streams grow.
 */
function largestUnpacked(): { bytes: number; stop: () => void } {
  type Growing = { ensureBuffer: (requested: number) => Uint8Array }

  let owner = decodePDFRawStream(PDFContext.create().flateStream('.') as PDFRawStream) as unknown

  while (!Object.hasOwn(owner as object, 'ensureBuffer')) {
    owner = Object.getPrototypeOf(owner)
  }

  const streams = owner as Growing
  const grow = streams.ensureBuffer
  const largest = {
    bytes: 0,
    stop: () => {
      streams.ensureBuffer = grow
    },
  }

  streams.ensureBuffer = function (this: Growing, requested: number) {
    const buffer = grow.call(this, requested)

    largest.bytes = Math.max(largest.bytes, buffer.byteLength)

    return buffer
  }

  return largest
}

describe('what a file writes that is no value', () => {
  it('is named and not taken for a value or for missing', () => {
    const invoice = read(
      ublInvoice
        .replace(/<cbc:Percent>19<\/cbc:Percent>/g, '<cbc:Percent>19,00</cbc:Percent>')
        .replace(/(<cbc:InvoicedQuantity[^>]*>)[^<]*/, '$1viel')
        .replace(/<cbc:IssueDate>[^<]*/, '<cbc:IssueDate>2026-12-01 oder 02.12.'),
    )
    const terms = new Set(invoice.unread.map((each) => each.term))

    expect([...terms]).toEqual(expect.arrayContaining(['BT-2', 'BT-119', 'BT-129', 'BT-152']))
    expect(invoice.issuedOn).toBeNull()
    expect(invoiceFindings(invoice).map((finding) => finding.rule)).toEqual(
      expect.arrayContaining(['BT-119', 'BT-129', 'BT-152']),
    )
  })

  it('is a day with an offset no clock has, or one CII writes in another format', () => {
    const issued = (written: string) =>
      read(ublInvoice.replace(/<cbc:IssueDate>[^<]*/, `<cbc:IssueDate>${written}`))

    for (const day of ['2026-12-01', '2026-12-01Z', '2026-12-01+01:00', '2026-12-01-14:00']) {
      expect(issued(day).issuedOn, day).toBe('2026-12-01')
    }

    for (const none of ['2026-12-01+14:30', '2026-12-01+15:00', '2026-12-01+01:60']) {
      expect(issued(none), none).toMatchObject({
        issuedOn: null,
        unread: [{ term: 'BT-2', value: none }],
      })
    }

    const cii = ciiInvoice(finalInvoice, 'en16931')
    const inFormat = (format: string) =>
      read(
        cii.replace(
          /(<ram:IssueDateTime>\s*<udt:DateTimeString) format="102"/,
          `$1${format === '' ? '' : ` format="${format}"`}`,
        ),
      )

    expect(inFormat('').issuedOn).toBe(read(cii).issuedOn)
    expect(read(cii).issuedOn).not.toBeNull()
    expect(inFormat('203').issuedOn).toBeNull()
    expect(inFormat('203').unread.map((each) => each.term)).toEqual(['BT-2'])
  })

  it('is an element of the same name in another namespace', () => {
    const beside = ublInvoice.replace(
      '<cbc:ID>RG-88123</cbc:ID>',
      '<ID>falsch</ID><x:ID xmlns:x="urn:example:x">falsch</x:ID><cbc:ID>RG-88123</cbc:ID>',
    )

    expect(read(beside).number).toBe('RG-88123')
    expect(read(ublInvoice.replace('<cbc:ID>RG-88123</cbc:ID>', '<ID>falsch</ID>')).number).toBe(
      null,
    )
    // Any prefix does, as long as it stands for the right one.
    expect(read(ublInvoice.replaceAll('cbc:', 'a:').replace('xmlns:cbc', 'xmlns:a')).number).toBe(
      'RG-88123',
    )
  })

  it('is a tax in another currency than the one of the invoice', () => {
    const ubl = ublInvoice.replace('currencyID="EUR">21.75', 'currencyID="USD">21.75')

    expect(read(ublInvoice).totals.taxCents).toBe(2_175)
    expect(read(ubl).totals.taxCents).toBeNull()
    expect(invoiceFindings(read(ubl)).map((finding) => finding.rule)).toContain('BR-CO-18')

    const cii = ciiInvoice(finalInvoice, 'en16931')
    const foreign = cii.replace(/(<ram:TaxTotalAmount currencyID=")EUR/, '$1USD')

    expect(foreign).not.toBe(cii)
    expect(read(cii).totals.taxCents).not.toBeNull()
    expect(read(foreign).totals.taxCents).toBeNull()
    expect(invoiceFindings(read(foreign)).map((finding) => finding.rule)).toContain('BR-CO-14')
    expect(
      read(cii.replace(/<ram:TaxTotalAmount currencyID="EUR"/, '<ram:TaxTotalAmount')).totals
        .taxCents,
    ).toBe(read(cii).totals.taxCents)
  })

  it('is asked for its currency in CII, where there is tax (#1339)', () => {
    const cii = ciiInvoice(finalInvoice, 'en16931')
    const [own = ''] =
      /<ram:TaxTotalAmount currencyID="EUR">.*?<\/ram:TaxTotalAmount>/.exec(cii) ?? []
    const unnamed = own.replace(' currencyID="EUR"', '')
    const foreign = own.replace('EUR', 'USD')
    const findings = (text: string) => invoiceFindings(read(text))
    const asked = (text: string) =>
      findings(text).filter((each) => each.text.includes('currencyID'))

    expect(own).not.toBe('')
    expect(asked(cii)).toEqual([])
    // It adds up all the same, so nothing else is wrong with it.
    expect(findings(cii.replace(own, unnamed))).toEqual([
      ...findings(cii),
      {
        rule: 'BR-CO-15',
        text: 'Bei der Umsatzsteuer der ganzen Rechnung fehlt die Währung. Der Rechnungssteller muss am Betrag currencyID="EUR" angeben.',
      },
    ])
    expect(asked(cii.replace(own, `${unnamed}${foreign}`))).toHaveLength(1)
    expect(asked(cii.replace(own, `${unnamed}${own}`))).toEqual([])
    expect(asked(cii.replace(own, unnamed.replace(/>.*?</, '>0.00<')))).toEqual([])
  })

  it('is counted in CII as the standard does: by its currency, and where it adds something', () => {
    const cii = ciiInvoice(finalInvoice, 'en16931')
    const [own = ''] =
      /<ram:TaxTotalAmount currencyID="EUR">.*?<\/ram:TaxTotalAmount>/.exec(cii) ?? []
    const beside = (more: string) => cii.replace(own, `${more}${own}`)
    const unnamed = beside('<ram:TaxTotalAmount>0.01</ram:TaxTotalAmount>')
    const found = (text: string) =>
      invoiceFindings(read(text)).filter((finding) => finding.text.includes('-mal in der Datei'))

    expect(own).not.toBe('')
    expect(found(beside(own))).toHaveLength(1)
    expect(found(unnamed)).toEqual([])
    expect(read(unnamed).totals.taxCents).toBe(read(cii).totals.taxCents)

    const nothing = own.replace(/>.*?</, '>0.00<')
    const withNothing = (more: string) => found(cii.replace(own, `${nothing}${more}`))

    expect(withNothing(nothing)).toEqual([])
    expect(withNothing(own)).toHaveLength(1)
  })

  it('is not counted twice where the invoice does not say its currency', () => {
    // The sample says its tax in the currency of the accounts as well.
    const silent = ublInvoice.replace(
      /<cbc:DocumentCurrencyCode>.*?<\/cbc:DocumentCurrencyCode>/,
      '',
    )
    const doubled = ublInvoice.replace(
      '</cac:TaxTotal>',
      '</cac:TaxTotal><cac:TaxTotal><cbc:TaxAmount currencyID="EUR">20.00</cbc:TaxAmount></cac:TaxTotal>',
    )
    const named = (text: string) => invoiceFindings(read(text)).map((finding) => finding.text)
    const several = expect.stringContaining('-mal in der Datei')

    expect(read(silent).currency).toBeNull()
    expect(named(ublInvoice)).not.toContainEqual(several)
    expect(named(silent)).not.toContainEqual(several)
    expect(named(doubled)).toContainEqual(several)
  })

  it('is known by its place, so that nothing else of its kind passes for it', () => {
    const line = /<cac:InvoiceLine>[\s\S]*?<\/cac:InvoiceLine>/g
    const [first = '', second = ''] = ublInvoice.match(line) ?? []
    const invoice = read(
      ublInvoice
        .replace(first, first.replace(/(<cbc:InvoicedQuantity[^>]*>)[^<]*/, '$1viel'))
        .replace(
          second,
          second.replace(/<cbc:InvoicedQuantity[\s\S]*?<\/cbc:InvoicedQuantity>/, ''),
        ),
    )

    expect(invoice.unread).toEqual([{ term: 'BT-129', value: 'viel', place: 0 }])
    expect(invoiceFindings(invoice).map((finding) => finding.rule)).toContain('BR-22')
  })

  it('keeps every line of an address', () => {
    const line = '<cac:AddressLine><cbc:Line>Gebäude 23</cbc:Line></cac:AddressLine>'
    const country = '<cac:Country>'

    expect(read(ublInvoice.replace(country, line + country)).seller.addition).toBe(
      'Tor 2, Gebäude 23',
    )
    expect(
      read(
        ublInvoice
          .replace(/<cbc:AdditionalStreetName>[^<]*<\/cbc:AdditionalStreetName>/, '')
          .replace(country, line + country),
      ).seller.addition,
    ).toBe('Gebäude 23')
  })

  it('is kept by whole characters, so that the database takes it', () => {
    const value = `${'9'.repeat(99)}\u{1F600} Euro`
    const [unread] = read(
      ublInvoice.replace(/(<cbc:PayableAmount[^>]*>)[^<]*/, `$1${value}`),
    ).unread

    expect(unread).toEqual({ term: 'BT-115', value: `${'9'.repeat(99)}\u{1F600}` })
  })
})

describe('a file', () => {
  it('gives the XML a ZUGFeRD PDF carries, byte for byte', async () => {
    const xml = ciiInvoice(finalInvoice, 'en16931')
    const file = await readFile(
      await zugferdPdf(await pdfWith({}), xml, new Date('2026-12-19T12:00:00Z')),
    )

    expect(file.container).toBe('pdf')
    expect(new TextDecoder().decode(file.xml)).toBe(xml)
    expect(file.invoice.number).toBe(finalInvoice.number)
  })

  it('takes the invoice and not another paper from a PDF that carries several', async () => {
    const file = await readFile(
      await pdfWith({ 'lieferschein.xml': '<a/>', 'xrechnung.xml': ublInvoice }),
    )

    expect(file.invoice.number).toBe('RG-88123')
  })

  it.each([
    ['listed under a description', [packedInvoice({ key: 'ZUGFeRD invoice' })], 'names'],
    ['in a tree with branches', [packedInvoice()], 'kids'],
    ['only associated with the document', [packedInvoice()], 'associated'],
    ['not packed at all', [packedInvoice({ content: bytes(ublInvoice), filter: null })], 'names'],
    [
      'beside a paper nobody can unpack',
      [packedInvoice({ key: 'a', name: 'bild.bin', content: bytes('kaputt') }), packedInvoice()],
      'names',
    ],
    [
      'beside a paper packed another way',
      [packedInvoice({ key: 'a', name: 'bild.jp2', filter: 'JPXDecode' }), packedInvoice()],
      'kids',
    ],
  ] as const)('finds the invoice in a PDF where it is %s', async (_, papers, shape) => {
    expect((await readFile(await rawPdf(papers, shape))).invoice.number).toBe('RG-88123')
  })

  it('unpacks no more of a PDF than an invoice may weigh', async () => {
    const much = deflateSync(Buffer.alloc(largestInvoiceXmlBytes + 1, 32))

    // Ten kilobytes in the file, and ten megabytes once it is unpacked.
    expect(much.byteLength).toBeLessThan(20_000)
    await expect(readFile(await rawPdf([packedInvoice({ content: much })]))).rejects.toThrow(
      /ausgepackt viel größer/,
    )
  })

  it('stops a PDF whose objects unpack to far more than a file holds', async () => {
    const bomb = await packedTo(1_000)
    const largest = largestUnpacked()

    expect(bomb.byteLength).toBeLessThan(2_000_000)

    try {
      // In this thread, where the streams are counted.
      await expect(invoiceInPdf(bomb, { left: mostUnpackedBytes })).rejects.toThrow(
        /ausgepackt viel größer/,
      )
    } finally {
      largest.stop()
    }

    // Given up early, and not once the gigabyte is there.
    expect(largest.bytes).toBeGreaterThan(1_000_000)
    expect(largest.bytes).toBeLessThanOrEqual(64_000_000)
  })

  it('looks through as many entries of a PDF as any invoice has, branches among them', async () => {
    const reading = async (branches: number) => {
      const document = await PDFDocument.load(await rawPdf([packedInvoice()]))
      const { context } = document
      const names = document.catalog.lookup(PDFName.of('Names'), PDFDict)
      const invoice = names.get(PDFName.of('EmbeddedFiles')) as PDFObject
      // All of them the same empty branch: looked up every time, and nothing in it.
      const empty = context.register(context.obj({}))
      const kids = Array.from({ length: branches }, () => empty)
      const tree = context.obj({ Kids: [...kids, invoice] })

      names.set(PDFName.of('EmbeddedFiles'), context.register(tree))

      return readFile(await document.save())
    }

    expect((await reading(100)).invoice.number).toBe('RG-88123')
    await expect(reading(20_000)).rejects.toThrow(/mehr Dateien auf, als OpenGewerk/)
  })

  it('says that the invoice in a PDF is damaged, and not that there is none', async () => {
    for (const broken of [
      packedInvoice({ content: bytes('kaputt') }),
      packedInvoice({ filter: 'LZWDecode' }),
    ]) {
      await expect(readFile(await rawPdf([broken]))).rejects.toThrow(/ist beschädigt/)
    }
  })

  it('gives the papers inside it out of their Base64, up to as many as anybody scans', () => {
    expect(readInvoiceAttachments(bytes(ublInvoice)).map((each) => Buffer.from(each))).toEqual([
      Buffer.from('%PDF-1.7\n'),
    ])

    const paper =
      /<cac:AdditionalDocumentReference>[\s\S]*?<\/cac:AdditionalDocumentReference>/.exec(
        ublInvoice,
      )?.[0] ?? ''

    expect(paper).not.toBe('')
    expect(() => read(ublInvoice.replace(paper, paper.repeat(mostInvoiceAttachments + 1)))).toThrow(
      /mehr als 50 Anhänge/,
    )
  })

  it('leaves a paper out that is none in Base64, and names it', () => {
    const withContent = (content: string) => bytes(ublInvoice.replace('JVBERi0xLjcK', content))

    for (const broken of ['--__', 'JVBERi0xL', 'JVBE*i0x', '====']) {
      const { attachments, unread } = read(Buffer.from(withContent(broken)).toString('utf8'))

      expect(attachments, broken).toEqual([])
      expect(unread, broken).toEqual([{ term: 'BT-125', value: 'lieferschein-5512.pdf' }])
      expect(readInvoiceAttachments(withContent(broken)), broken).toEqual([])
    }

    // Broken into lines, as many programs write it, and without its padding.
    for (const [content, text, name] of [
      ['JVBE\n   Ri0x\nLjcK', '%PDF-1.7\n', 'lieferschein-5512.pdf'],
      ['YWI=', 'ab', 'lieferschein-5512.pdf.bin'],
      ['YWI', 'ab', 'lieferschein-5512.pdf.bin'],
    ] as const) {
      const [paper] = readInvoiceAttachments(withContent(content))

      expect(Buffer.from(paper ?? []).toString()).toBe(text)
      expect(read(Buffer.from(withContent(content)).toString('utf8')).attachments).toEqual([
        { name, mediaType: 'application/pdf', sizeBytes: text.length },
      ])
    }
  })

  it('cuts what the schema says by whole characters', () => {
    const cii = ciiInvoice(finalInvoice, 'en16931')

    // Once with every half at an even place, and once at an odd one.
    for (const before of ['', 'x']) {
      const [first] = schemaFindings(
        bytes(
          cii.replace(
            /(<ram:GrandTotalAmount[^>]*>)[^<]*/,
            `$1${before}${'\u{1F600}'.repeat(400)}`,
          ),
        ),
        'urn:cen.eu:en16931:2017',
      )

      expect(first?.text).toContain('\u{1F600}')
      // No half of a character is left, which the database would not take.
      expect(first?.text).not.toMatch(/\p{Cs}/u)
    }
  })

  it('holds no file of the profile EXTENDED against a schema it was not written for', () => {
    const extended = ciiInvoice(finalInvoice, 'en16931').replace(
      /(<ram:IncludedSupplyChainTradeLineItem>)/,
      '<ram:ModelID>7</ram:ModelID>$1',
    )

    expect(schemaFindings(bytes(extended), 'urn:cen.eu:en16931:2017')).not.toEqual([])
    expect(
      schemaFindings(
        bytes(extended),
        'urn:cen.eu:en16931:2017#conformant#urn:factur-x.eu:1p0:extended',
      ),
    ).toEqual([])
    // Naming the word is not enough to get out of it.
    expect(schemaFindings(bytes(extended), 'urn:example:extended-test')).not.toEqual([])
  })

  it('is an XML as it is, also behind a byte order mark', async () => {
    const original = bytes(`\uFEFF${ublInvoice.replace('<Invoice ', '<!-- %PDF- -->\n<Invoice ')}`)
    const file = await readFile(original)

    expect(file.container).toBe('xml')
    expect(file.xml).toBe(original)
    expect(file.invoice.number).toBe('RG-88123')
  })

  it('is refused with the reason where it holds no e-invoice', async () => {
    const reasons: readonly (readonly [string, Uint8Array, RegExp])[] = [
      ['a plain PDF', await pdfWith({ 'anlage.xml': ublInvoice }), /steckt keine E-Rechnung/],
      ['a broken PDF', bytes('%PDF-1.7\nkaputt'), /lässt sich nicht öffnen/],
      ['no XML', bytes('Rechnung'), /kein lesbares XML/],
      ['nothing', new Uint8Array(), /kein lesbares XML/],
      ['another XML', bytes('<Bestellung/>'), /keine Rechnung in UBL oder CII/],
      ['UBL without its namespace', bytes('<Invoice/>'), /keine Rechnung in UBL oder CII/],
      [
        'ZUGFeRD 1.0',
        bytes(
          '<rsm:CrossIndustryDocument xmlns:rsm="urn:ferd:CrossIndustryDocument:invoice:1p0"/>',
        ),
        /ZUGFeRD in der Fassung 1\.0/,
      ],
      ['too much', new Uint8Array(largestInvoiceXmlBytes + 1).fill(32), /größer als 10 MB/],
      ['too many elements', bytes(`<a>${'<x/>'.repeat(500_000)}</a>`), /mehr Elemente/],
    ]

    for (const [name, file, reason] of reasons) {
      await expect(readFile(file), name).rejects.toThrow(reason)
    }
  })

  it('shares what may be read among the files that come together', async () => {
    const budget = { ...readingBudget(), tags: 1_000 }

    await readFile(bytes(ublInvoice), budget)

    const each = 1_000 - budget.tags

    expect(each).toBeGreaterThan(50)
    budget.tags = each
    await expect(readFile(bytes(ublInvoice), budget)).resolves.toBeDefined()
    // Another XML that is no invoice has taken its part all the same.
    budget.tags = each + 2
    await expect(readFile(bytes('<Bestellung></Bestellung>'), budget)).rejects.toThrow()
    expect(budget.tags).toBe(each)
    budget.tags -= 1
    await expect(readFile(bytes(ublInvoice), budget)).rejects.toThrow(/mehr Elemente/)
  })

  /** Over a line of digits the library takes four times as long for twice as many. */
  const endless = bytes(`%PDF-1.7\n1 0 obj\n1\nendobj\nx${'1'.repeat(400_000)}`)

  it('gives up a PDF nobody gets through, and holds nobody up meanwhile', async () => {
    let longest = 0
    let last = performance.now()
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last)
      last = performance.now()
    }, 10)
    const budget = readingBudget(1_500)

    await expect(readReceived(endless, north, null, budget)).rejects.toThrow(/dauert zu lange/)
    clearInterval(beat)
    // The beat that would have told is the one that did not come.
    longest = Math.max(longest, performance.now() - last)
    expect(longest).toBeLessThan(700)
    // The time of those that come together is one, too: nothing is left for the next.
    expect(budget.ms).toBeLessThanOrEqual(0)
    await expect(
      readReceived(await rawPdf([packedInvoice()]), north, null, budget),
    ).rejects.toThrow(/dauert zu lange/)
  })

  it('gives up a PDF that fills the memory, and lives on', async () => {
    // Twenty megabytes of names in a dictionary, unpacked within every measure.
    const names = Array.from({ length: 2_200_000 }, (_, at) => `/${at.toString(36)} 1`).join('')
    const packed = deflateSync(`5 0 <<${names}>>`)
    const file = Buffer.concat([
      Buffer.from(
        '%PDF-1.7\n1 0 obj\n<</Type/Catalog>>\nendobj\n2 0 obj\n<</Type/ObjStm/N 1/First 4' +
          `/Filter/FlateDecode/Length ${String(packed.byteLength)}>>\nstream\n`,
      ),
      packed,
      Buffer.from('\nendstream\nendobj\ntrailer\n<</Root 1 0 R>>\n%%EOF\n'),
    ])

    // In a thread of this process, this would have been the end of all of it.
    await expect(readReceived(file, north, null, readingBudget(60_000))).rejects.toThrow(
      /zu viel Speicher|dauert zu lange/,
    )
    await expect(readReceived(await rawPdf([packedInvoice()]), north)).resolves.toBeDefined()
  })

  it('reads a few at once, and lets the others wait for a place', async () => {
    const file = await rawPdf([packedInvoice()])
    const order: string[] = []
    let [alive, most] = [0, 0]
    const started = (message: unknown) => {
      const { process: child } = message as { process: ChildProcess }

      alive += 1
      most = Math.max(most, alive)
      child.once('exit', () => {
        alive -= 1
      })
    }

    subscribe('child_process', started)

    const slow = Array.from({ length: atOnce }, (_, at) =>
      readReceived(endless, `slow ${String(at)}`, null, readingBudget(1_500)).catch(() => {
        order.push('slow')
      }),
    )
    const others = Array.from({ length: 4 }, async () => {
      await readReceived(file, north)
      order.push('read')
    })

    await Promise.all([...slow, ...others])
    unsubscribe('child_process', started)
    expect([alive, most]).toEqual([0, atOnce])
    // None of them before a place was free, and each of them in the end.
    expect(order[0]).toBe('slow')
    expect(order.filter((each) => each === 'read')).toHaveLength(4)
  })

  it('shares what may be unpacked among the PDFs that come together', async () => {
    const file = await packedTo(12)
    const budget = readingBudget(60_000)
    let read = 0

    // One by one each of them may be: together they are no invoices any more.
    await expect(readReceived(file, north)).resolves.toBeDefined()
    await expect(
      (async () => {
        for (; read < 20; read += 1) {
          await readReceived(file, north, null, budget)
        }
      })(),
    ).rejects.toThrow(/ausgepackt viel größer/)
    expect(read).toBeGreaterThan(0)
  })

  it('counts what the invoices themselves unpack to, for all PDFs together', async () => {
    // Eight megabytes in a few kilobytes, and an invoice all the same.
    const large = ublInvoice.replace(/>\s*$/, `>${' '.repeat(8_000_000)}`)
    const file = await rawPdf([packedInvoice({ content: deflateSync(large) })])
    const budget = readingBudget(60_000)
    let read = 0

    expect(file.byteLength).toBeLessThan(100_000)
    await expect(
      (async () => {
        for (; read < 20; read += 1) {
          await readFile(file, budget)
        }
      })(),
    ).rejects.toThrow(/ausgepackt viel größer/)
    expect(read).toBe(7)
  })

  it.each([
    ['packed', {}],
    ['as it is', { content: Buffer.from(ublInvoice), filter: null }],
  ])('counts an invoice that lies there %s', async (_, change) => {
    const file = await rawPdf([packedInvoice(change)])
    const held = { left: mostUnpackedBytes }

    await invoiceInPdf(file, held)

    const taken = mostUnpackedBytes - held.left

    expect(taken).toBeGreaterThanOrEqual(ublInvoice.length)
    await expect(invoiceInPdf(file, { left: taken })).resolves.toBeDefined()
    await expect(invoiceInPdf(file, { left: taken - 1 })).rejects.toThrow(/ausgepackt viel größer/)
  })

  it('reads no more text out of a file than an invoice has, however often one value is asked for', () => {
    const [sample] = samples

    if (sample === undefined) {
      throw new Error('There is no sample to write an invoice from.')
    }

    const paidIn = (ways: number, reference: string) =>
      ciiInvoice(sample.content, sample.profile).replace(
        /<ram:ApplicableHeaderTradeSettlement>/,
        `$&<ram:PaymentReference>${reference}</ram:PaymentReference>` +
          '<ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>58</ram:TypeCode></ram:SpecifiedTradeSettlementPaymentMeans>'.repeat(
            ways,
          ),
      )

    expect(read(paidIn(200, 'RE-4711')).payments.at(0)?.reference).toBe('RE-4711')
    // Three megabytes and a hundred ways to pay: a third of a gigabyte, were each to have its own.
    expect(() => read(paidIn(100, '7'.repeat(3_000_000)))).toThrow(/mehr Text/)
    // What one file used up is there again for the next.
    expect(read(paidIn(1, 'RE-4712')).payments.at(0)?.reference).toBe('RE-4712')
  })

  it('counts what was unpacked of an invoice that is too large as well', async () => {
    const twelve = deflateSync(`${ublInvoice}${' '.repeat(12_000_000)}`)
    const held = { left: mostUnpackedBytes }

    await expect(
      invoiceInPdf(await rawPdf([packedInvoice({ content: twelve })]), held),
    ).rejects.toThrow(/ausgepackt viel größer/)
    expect(mostUnpackedBytes - held.left).toBeGreaterThanOrEqual(largestInvoiceXmlBytes)
  })

  it('goes through a value once, however many entries ask for it', () => {
    const [sample] = samples

    if (sample === undefined) {
      throw new Error('There is no sample to write an invoice from.')
    }

    const begun = performance.now()
    const invoice = read(
      ciiInvoice(sample.content, sample.profile).replace(
        /<ram:ApplicableHeaderTradeSettlement>/,
        `$&<ram:PaymentReference>${'<ram:a/>'.repeat(200_000)}</ram:PaymentReference>` +
          '<ram:SpecifiedTradeSettlementPaymentMeans/>'.repeat(20_000),
      ),
    )

    expect(invoice.payments.length).toBeGreaterThan(20_000)
    // Six seconds, were the empty elements gone through with every payment.
    expect(performance.now() - begun).toBeLessThan(3_000)
  })

  it('reads the XML beside the server as well, with its papers and what is wrong with it', async () => {
    let longest = 0
    let last = performance.now()
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last)
      last = performance.now()
    }, 10)
    // Nearly as many elements as an invoice may have.
    const large = ublInvoice.replace('</Invoice>', `${'<a/>'.repeat(490_000)}</Invoice>`)
    const file = await readToKeep(bytes(large), north)
    const unnumbered = ublInvoice.replace('<cbc:ID>RG-88123</cbc:ID>', '')

    clearInterval(beat)
    longest = Math.max(longest, performance.now() - last)
    expect(longest).toBeLessThan(400)
    expect(file.keep).toMatchObject({ container: 'xml', syntax: 'ubl', number: 'RG-88123' })
    expect(file.papers.map((each) => Buffer.from(each))).toEqual([Buffer.from('%PDF-1.7\n')])
    expect((await readToKeep(bytes(unnumbered), north)).keep.findings).toContainEqual(
      expect.objectContaining({ rule: 'BR-02' }),
    )

    // To look at: the invoice, and the paper at a place or none.
    const looked = await readReceived(bytes(ublInvoice), north, 0)

    expect(looked.invoice.number).toBe('RG-88123')
    expect(Buffer.from(looked.paper ?? [])).toEqual(Buffer.from('%PDF-1.7\n'))
    expect((await readReceived(bytes(ublInvoice), north, 7)).paper).toBeNull()
    expect((await readReceived(bytes(ublInvoice), north)).paper).toBeNull()
  })

  it('hands on no more of an invoice than is kept, however much stands in it', async () => {
    const long = ublInvoice
      .replaceAll('RG-88123', 'R'.repeat(3_000_000))
      .replace(
        /<cbc:DocumentCurrencyCode>[^<]*/,
        `<cbc:DocumentCurrencyCode>${'€'.repeat(100_000)}`,
      )
    const { keep } = await readToKeep(bytes(long), north)

    expect(keep.number).toHaveLength(200)
    expect(JSON.stringify(keep).length).toBeLessThan(20_000)
  })

  it('shares what may be read out of them among the files that come together', async () => {
    const [sample] = samples

    if (sample === undefined) {
      throw new Error('There is no sample to write an invoice from.')
    }

    // One megabyte, asked for by thirty payments: every file for itself is one that may be read.
    const file = bytes(
      ciiInvoice(sample.content, sample.profile).replace(
        /<ram:ApplicableHeaderTradeSettlement>/,
        `$&<ram:PaymentReference>${'€'.repeat(1_000_000)}</ram:PaymentReference>` +
          '<ram:SpecifiedTradeSettlementPaymentMeans/>'.repeat(30),
      ),
    )
    const budget = readingBudget(60_000)

    await expect(readToKeep(file, north, budget)).resolves.toBeDefined()
    await expect(readToKeep(file, north, budget)).rejects.toThrow(/mehr Text/)
    await expect(readToKeep(file, north)).resolves.toBeDefined()
  })

  it('names a paper by what it is, whatever the invoice calls it', () => {
    const named = ublInvoice.replaceAll('lieferschein-5512.pdf', 'lieferschein.exe')
    const program = named.replace(/(<cbc:EmbeddedDocumentBinaryObject[^>]*>)[^<]*/, '$1TVqQAAMA')

    expect(read(named).attachments.map(({ name }) => name)).toEqual(['lieferschein.exe.pdf'])
    expect(read(program).attachments.map(({ name }) => name)).toEqual(['lieferschein.exe.bin'])
  })

  it('counts the papers of an invoice as well', async () => {
    const file = bytes(
      ublInvoice.replace(
        /(<cbc:EmbeddedDocumentBinaryObject[^>]*>)[^<]*/,
        `$1${'A'.repeat(1_000_000)}`,
      ),
    )
    const budget = readingBudget(60_000)

    await readReceived(file, north, null, budget)
    expect(mostText - budget.text).toBeGreaterThan(1_000_000)
  })

  it('is read by nothing of the server but the reader', () => {
    const source = fileURLToPath(new URL('..', import.meta.url))
    const files = readdirSync(source, { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
      .map((path) => ({ name: basename(path), code: readFileSync(join(source, path), 'utf8') }))
    const naming = (what: RegExp) =>
      files
        .filter(({ code }) => what.test(code))
        .map(({ name }) => name)
        .sort()

    expect(naming(/\/(?:receive-invoice|pdf-invoice|read-ubl|read-cii)\.js\b/)).toEqual([
      'read-received-child.ts',
      'receive-invoice.ts',
    ])
    // The way to the elements of a file; a statement of the bank takes it as well, and its balances.
    expect(naming(/\bwithInvoiceXml\b/)).toEqual([
      'invoice-xml.ts',
      'read-balances.ts',
      'read-camt.ts',
      'receive-invoice.ts',
    ])
  })

  it('counts attributes as well, which take their time like elements', () => {
    const many = Array.from({ length: invoiceTags }, (_, n) => `a${String(n)}="" `)
    const file = `<Invoice ${many.join('')}/>`

    expect(file.length).toBeLessThan(largestInvoiceXmlBytes)
    expect(() => read(file)).toThrow(/mehr Elemente/)
  })

  it('is refused with a document type, before anything it names is read', () => {
    const asked: string[] = []

    xmlRegisterInputProvider({
      match: (name) => {
        asked.push(name)

        return false
      },
      open: () => undefined,
      read: () => -1,
      close: () => true,
    })

    for (const type of [
      '<!DOCTYPE Invoice SYSTEM "http://127.0.0.1:9/invoice.dtd">',
      '<!DOCTYPE Invoice [<!ENTITY e SYSTEM "file:///etc/passwd">]>',
      '<!DOCTYPE Invoice [<!ENTITY e "x"><!ENTITY f "&e;&e;&e;&e;&e;&e;&e;&e;">]>',
    ]) {
      expect(() => read(ublInvoice.replace('<Invoice ', `${type}<Invoice `))).toThrow(
        /Dokumenttyp-Definition/,
      )
    }

    expect(asked).toEqual([])
  })
})
