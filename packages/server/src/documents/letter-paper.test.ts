import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'

import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
} from '@cantoo/pdf-lib'
import {
  defaultLetterPaperLayout,
  type DocumentContent,
  type FileId,
  type InstructionContent,
  type IssuerContent,
  type LetterPaperLayout,
  type LineContent,
} from '@opengewerk/domain'
import { type PrintJob, readRendererConfiguration, rendererFor } from '@opengewerk/platform-server'
import { describe, expect, it } from 'vitest'

import { durabilityLabelSvg } from './durability-label.js'
import { legalPage } from './legal-graphics.js'
import { checkLetterPaper, finishedPrint, withLetterPaper } from './letter-paper.js'
import { readLetterPaper } from './letter-paper-image.js'
import { callInstructionsJob, instructionSheet, printJob } from './template.js'
import { jpegPicture, pngChunk, pngPicture } from './test-pictures.js'
import { callInstructions, content, item } from './test-samples.js'

/**
 * The letter paper (#1411): which pictures are taken, that a picture comes
 * out as it went in, and how it lies under the pages of a print. The last
 * part runs against the real renderer, where one is set up, as in the CI job
 * "E-Rechnung gegen KoSIT und Mustang".
 */

const refusal = async (picture: Uint8Array): Promise<string> =>
  checkLetterPaper(picture).then(
    () => 'angenommen',
    (error: unknown) => (error as Error).message,
  )

/** The colours of a picture, three bytes a pixel, whatever form it is embedded in. */
async function colours(picture: Uint8Array): Promise<Uint8Array> {
  const read = await readLetterPaper(picture)
  const rows = inflateSync(read.data)
  const rowBytes = Math.ceil((read.width * read.components * read.bitsPerComponent) / 8)
  const step = Math.max(1, (read.components * read.bitsPerComponent) >> 3)
  const out = new Uint8Array(read.width * read.height * 3)
  let before = new Uint8Array(rowBytes)

  for (let y = 0; y < read.height; y += 1) {
    const at = y * (rowBytes + 1)
    const filter = rows[at]
    const row = Uint8Array.from(rows.subarray(at + 1, at + 1 + rowBytes))

    for (let index = 0; index < rowBytes; index += 1) {
      const left = index >= step ? (row[index - step] ?? 0) : 0
      const up = before[index] ?? 0
      const corner = index >= step ? (before[index - step] ?? 0) : 0
      const base = left + up - corner
      const [a, b, c] = [Math.abs(base - left), Math.abs(base - up), Math.abs(base - corner)]
      const guess = [0, left, up, (left + up) >> 1, a <= b && a <= c ? left : b <= c ? up : corner]

      row[index] = (row[index] ?? 0) + (guess[filter ?? 0] ?? 0)
    }

    for (let x = 0; x < read.width; x += 1) {
      const sample = (part: number) => {
        const bit = (x * read.components + part) * read.bitsPerComponent

        return read.bitsPerComponent >= 8
          ? (row[bit >> 3] ?? 0)
          : ((row[bit >> 3] ?? 0) >> (8 - read.bitsPerComponent - (bit & 7))) &
              (2 ** read.bitsPerComponent - 1)
      }

      for (let part = 0; part < 3; part += 1) {
        const value = sample(read.components === 3 ? part : 0)

        out[(y * read.width + x) * 3 + part] = read.palette
          ? (read.palette[value * 3 + part] ?? 0)
          : read.bitsPerComponent < 8
            ? Math.round((value * 255) / (2 ** read.bitsPerComponent - 1))
            : value
      }
    }

    before = row
  }

  return out
}

/** The same colours as the PDF library reads them, laid on white. */
async function expected(picture: Uint8Array): Promise<Uint8Array> {
  const document = await PDFDocument.create()
  const embedded = await document.embedPng(picture)
  await embedded.embed()
  const image = document.context.lookup(embedded.ref) as PDFRawStream
  const rgb = Uint8Array.from(decodePDFRawStream(image).decode())
  const mask = image.dict.lookup(PDFName.of('SMask'))

  if (!(mask instanceof PDFRawStream)) {
    return rgb
  }

  const alpha = decodePDFRawStream(mask).decode()

  return rgb.map((value, index) => {
    const share = alpha[Math.floor(index / 3)] ?? 255

    return Math.round((value * share + 255 * (255 - share)) / 255)
  })
}

const small = { width: 1240, height: 1754 }

describe('a picture for a letter paper', () => {
  it.each([
    ['in colour', {}],
    ['in grey', { colour: 0 }],
    ['in grey of one bit', { colour: 0, depth: 1 }],
    ['with a palette', { colour: 3 }],
    ['with a palette of two bits', { colour: 3, depth: 2 }],
    ['with a palette partly transparent', { colour: 3, transparency: Buffer.from([0, 128]) }],
    ['of sixteen bits', { colour: 2, depth: 16 }],
    ['of grey in sixteen bits', { colour: 0, depth: 16 }],
    ['partly transparent', { colour: 6 }],
    ['partly transparent in sixteen bits', { colour: 6, depth: 16 }],
    ['of grey, partly transparent', { colour: 4 }],
    ['interlaced', { interlaced: true }],
    ['interlaced, with a palette of four bits', { colour: 3, depth: 4, interlaced: true }],
    ['interlaced, in grey of two bits', { colour: 0, depth: 2, interlaced: true }],
    ['interlaced, partly transparent', { colour: 6, interlaced: true }],
  ] as const)('is taken as a PNG %s, and looks the same in the PDF', async (_, kind) => {
    const picture = pngPicture({ ...small, ...kind })

    await checkLetterPaper(picture)

    const [ours, theirs] = [await colours(picture), await expected(picture)]
    let furthest = 0

    for (let at = 0; at < theirs.length; at += 1) {
      furthest = Math.max(furthest, Math.abs((ours[at] ?? 0) - (theirs[at] ?? 0)))
    }

    expect(ours.length).toBe(theirs.length)
    // One step of 255 apart at most, where the two round a share differently.
    expect(furthest).toBeLessThanOrEqual(1)
  })

  it('makes one colour transparent where a PNG says so', async () => {
    const key = Buffer.alloc(6)

    // The colour of the first pixel: 0, 60 and 120 of 255.
    key.writeUInt16BE(0, 0)
    key.writeUInt16BE(60, 2)
    key.writeUInt16BE(120, 4)

    const plain = await colours(pngPicture(small))
    const keyed = await colours(pngPicture({ ...small, transparency: key }))

    expect([...plain.subarray(0, 3)]).toEqual([0, 60, 120])
    expect([...keyed.subarray(0, 3)]).toEqual([255, 255, 255])
    expect([...keyed.subarray(96, 99)]).toEqual([...plain.subarray(96, 99)])
  })

  it.each([
    ['baseline', {}],
    ['progressive', { frame: 0xc2 }],
    ['in grey', { components: 1 }],
  ] as const)('is taken as a JPEG %s, byte for byte', async (_, kind) => {
    const picture = jpegPicture(kind)

    await checkLetterPaper(picture)

    // What follows the end of the picture stays out of the PDF.
    const { data } = await readLetterPaper(Buffer.concat([picture, Buffer.from('Anhang')]))

    expect(Buffer.compare(data, picture)).toBe(0)
  })

  it('is taken as a JPEG with fill bytes before a restart in its data, and before its end', async () => {
    const picture = jpegPicture()
    const [before, after] = [picture.subarray(0, -20), picture.subarray(-20)]

    for (const marker of [[0xd0], [0xff, 0xd3], [0xff, 0xff, 0xd7]]) {
      const filled = Buffer.concat([before, Buffer.from([0xff, ...marker]), after])

      expect(await refusal(filled)).toBe('angenommen')
      expect(Buffer.compare((await readLetterPaper(filled)).data, filled)).toBe(0)
    }

    const late = Buffer.concat([picture.subarray(0, -2), Buffer.from([0xff, 0xff, 0xff, 0xd9])])

    expect(await refusal(late)).toBe('angenommen')
  })

  it('leaves out of a JPEG what says where, when and with what it was made', async () => {
    const plain = jpegPicture()
    const section = (marker: number, text: string) =>
      Buffer.concat([Buffer.from([0xff, marker, 0, text.length + 2]), Buffer.from(text)])
    const frame = plain.indexOf(Buffer.from([0xff, 0xc0]))
    const said = Buffer.concat([
      plain.subarray(0, 2),
      section(0xe1, 'http://ns.adobe.com/xap/1.0/ Standort'),
      plain.subarray(2, frame),
      ...Array.from({ length: 12 }, (_, index) => section(0xe2 + index, 'von Max Muster')),
      section(0xef, 'von Max Muster'),
      // Says how the colours are to be read, and stays.
      section(0xee, 'Adobe12345'),
      section(0xfe, 'Bemerkung'),
      plain.subarray(frame),
    ])

    for (const [picture, expected] of [
      [jpegPicture({ orientation: 1 }), plain],
      [
        said,
        Buffer.concat([
          plain.subarray(0, frame),
          section(0xee, 'Adobe12345'),
          plain.subarray(frame),
        ]),
      ],
    ] as const) {
      await checkLetterPaper(picture)
      expect(Buffer.compare((await readLetterPaper(picture)).data, expected)).toBe(0)
    }
  })

  it('may not grow over two megabytes in the PDF, however small its file is', async () => {
    // One row of noise again and again: packed it is small. With the filter
    // that adds the row above, every row that comes out is another one.
    const rowBytes = small.width * 4
    const noise = Buffer.concat(
      Array.from({ length: Math.ceil(rowBytes / 32) }, (_, index) =>
        createHash('sha256').update(String(index)).digest(),
      ),
    ).subarray(0, rowBytes)
    const repeated = (filter: number) =>
      pngPicture({
        ...small,
        colour: 6,
        rows: () =>
          Buffer.concat(
            Array.from({ length: small.height }, () =>
              Buffer.concat([Buffer.from([filter]), noise]),
            ),
          ),
      })

    expect(repeated(3).byteLength).toBeLessThan(200_000)
    expect(await refusal(repeated(3))).toContain('im PDF größer als 2 MB')
    expect(await refusal(repeated(0))).toBe('angenommen')
  })

  it('has the size of A4 upright, between 150 and 300 dots per inch', async () => {
    for (const fits of [small, { width: 2481, height: 3508 }, { width: 2550, height: 3600 }]) {
      expect(await refusal(jpegPicture(fits))).toBe('angenommen')
      expect(await refusal(pngPicture({ ...fits, colour: 0, depth: 1 }))).toBe('angenommen')
    }

    const cases = [
      [{ width: 1239, height: 1754 }, '1239 × 1754 Pixel'],
      [{ width: 1240, height: 1753 }, '1240 × 1753 Pixel'],
      [{ width: 2551, height: 3608 }, '2551 × 3608 Pixel'],
      [{ width: 3508, height: 2480 }, 'liegt quer'],
      [{ width: 2480, height: 3200 }, 'Seitenverhältnis'],
      [{ width: 2000, height: 2860 }, 'Seitenverhältnis'],
    ] as const

    for (const [size, sentence] of cases) {
      expect(await refusal(jpegPicture(size))).toContain(sentence)
      expect(await refusal(pngPicture({ ...size, colour: 0, depth: 1 }))).toContain(sentence)
    }

    expect(await refusal(jpegPicture({ width: 1239 }))).toContain(
      'mindestens 1240 × 1754 und höchstens 2550 × 3600 Pixel',
    )
  })

  it('is refused with a sentence of its own for what it is', async () => {
    const cases: [Uint8Array, string][] = [
      [Buffer.from('%PDF-1.7'), 'PNG- oder JPEG-Bild'],
      [Buffer.from('<svg/>'), 'PNG- oder JPEG-Bild'],
      [Buffer.alloc(0), 'PNG- oder JPEG-Bild'],
      [jpegPicture({ components: 4 }), 'in RGB exportieren'],
      [jpegPicture({ orientation: 6 }), 'Drehvermerk'],
      [jpegPicture({ orientation: 3 }), 'Drehvermerk'],
      // Extended, lossless and arithmetic coding, and twelve bits.
      [jpegPicture({ frame: 0xc1 }), 'seltene Art'],
      [jpegPicture({ frame: 0xc3 }), 'seltene Art'],
      [jpegPicture({ frame: 0xc9 }), 'seltene Art'],
      [jpegPicture({ precision: 12 }), 'seltene Art'],
      [pngPicture({ ...small, extra: [pngChunk('acTL', Buffer.alloc(8))] }), 'animiert'],
    ]

    for (const [picture, sentence] of cases) {
      expect(await refusal(picture)).toContain(sentence)
    }
  })

  it('is refused when it ends too early, wherever that is', async () => {
    for (const whole of [
      pngPicture({ ...small, colour: 6 }),
      jpegPicture(small),
      jpegPicture({ ...small, frame: 0xc2 }),
    ]) {
      for (const share of [0.0005, 0.01, 0.5, 0.99]) {
        expect(await refusal(whole.subarray(0, Math.floor(whole.byteLength * share)))).toContain(
          'beschädigt oder unvollständig',
        )
      }

      expect(await refusal(whole.subarray(0, whole.byteLength - 1))).toContain('beschädigt')
    }
  })

  it('is refused as a JPEG that names a table it does not have', async () => {
    const [baseline, progressive] = [jpegPicture(small), jpegPicture({ ...small, frame: 0xc2 })]
    /** Changes the bytes behind the head of a section, whose marker stands in it only once. */
    const changed = (picture: Buffer, marker: number, at: number, value: number) => {
      const copy = Buffer.from(picture)

      copy[copy.indexOf(Buffer.from([0xff, marker])) + 4 + at] = value

      return copy
    }

    for (const broken of [
      // The frame: the quantisation table of the first component, and of the last.
      changed(baseline, 0xc0, 8, 3),
      changed(progressive, 0xc2, 14, 1),
      // The scan: the Huffman table of the means, and the one of the rest.
      changed(baseline, 0xda, 2, 0x10),
      changed(baseline, 0xda, 6, 0x01),
      changed(progressive, 0xda, 2, 0x10),
      // A component that is not in the frame.
      changed(baseline, 0xda, 1, 9),
    ]) {
      expect(await refusal(broken)).toContain('beschädigt')
    }

    // The means alone need no table for the rest, whatever the scan says.
    expect(await refusal(changed(progressive, 0xda, 2, 0x03))).toBe('angenommen')
  })

  it('is taken as a JPEG whose tables come between its scans', async () => {
    const section = (marker: number, body: readonly number[]) =>
      Buffer.from([0xff, marker, 0, body.length + 2, ...body])
    const quantisation = (table: number) => section(0xdb, [table, ...Array<number>(64).fill(4)])
    const huffman = (table: number) => section(0xc4, [table, 1, ...Array<number>(15).fill(0), 0])
    const frame = (marker: number) =>
      section(marker, [
        ...[8, small.height >> 8, small.height & 255, small.width >> 8, small.width & 255, 3],
        ...[1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1],
      ])
    const scan = (body: readonly number[]) =>
      Buffer.concat([section(0xda, body), Buffer.from([0x55, 0x55])])
    const jpeg = (...parts: readonly Buffer[]) =>
      Buffer.concat([Buffer.from([0xff, 0xd8]), ...parts, Buffer.from([0xff, 0xd9])])

    // One scan for each component, each with its own tables right before it.
    const baseline = [
      frame(0xc0),
      ...[quantisation(0), huffman(0x00), huffman(0x10), scan([1, 1, 0x00, 0, 63, 0])],
      ...[quantisation(1), huffman(0x01), huffman(0x11), scan([1, 2, 0x11, 0, 63, 0])],
      scan([1, 3, 0x11, 0, 63, 0]),
    ]
    // The means, the rest of one component, and one bit more of both. What
    // corrects the means reads plain bits, so its table is not there.
    const progressive = [
      ...[quantisation(0), quantisation(1), frame(0xc2)],
      ...[huffman(0x00), scan([3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 0, 0x01])],
      ...[huffman(0x12), scan([1, 1, 0x02, 1, 63, 0x01])],
      ...[scan([3, 1, 0x30, 2, 0x30, 3, 0x30, 0, 0, 0x10]), scan([1, 1, 0x32, 1, 63, 0x10])],
    ]

    expect(await refusal(jpeg(...baseline))).toBe('angenommen')
    expect(await refusal(jpeg(...progressive))).toBe('angenommen')
    // A table that comes only after the scan that needs it is too late.
    expect(
      await refusal(jpeg(...baseline.slice(0, 5), ...baseline.slice(6), quantisation(1))),
    ).toContain('beschädigt')
    expect(
      await refusal(
        jpeg(...progressive.filter((part) => !part.equals(huffman(0x12))), huffman(0x12)),
      ),
    ).toContain('beschädigt')
  })

  it('is refused when its data is not what its head says', async () => {
    const png = pngPicture(small)
    const flipped = Buffer.from(png)

    // One bit in the middle of the data.
    flipped[Math.floor(png.byteLength / 2)] = (flipped[Math.floor(png.byteLength / 2)] ?? 0) ^ 1

    // One bit in the checksum of the data, which stands before the last chunk
    // of twelve bytes: nothing else is wrong, so only the checksum tells.
    const unsummed = Buffer.from(png)

    unsummed[png.byteLength - 13] = (unsummed[png.byteLength - 13] ?? 0) ^ 1

    for (const broken of [
      flipped,
      unsummed,
      // Sound chunks around data that ends early, is too short or too long.
      pngPicture({ ...small, data: (data) => data.subarray(0, data.byteLength / 2) }),
      pngPicture({ ...small, rows: (rows) => rows.subarray(0, -1) }),
      pngPicture({ ...small, rows: (rows) => Buffer.concat([rows, Buffer.alloc(1)]) }),
      // Bytes behind the end of the data, which every PDF would carry along.
      pngPicture({ ...small, data: (data) => Buffer.concat([data, Buffer.from('Rest')]) }),
      // Unpacked it would be two hundred times what the head says.
      pngPicture({ ...small, colour: 0, depth: 1, rows: () => Buffer.alloc(60_000_000) }),
      // A filter there is not.
      pngPicture({ ...small, rows: (rows) => Buffer.concat([Buffer.from([7]), rows.subarray(1)]) }),
      pngPicture({ ...small, extra: [pngChunk('ABCD', Buffer.alloc(1))] }),
    ]) {
      expect(await refusal(broken)).toContain('beschädigt')
    }
  })
})

/** A print of so many pages, each with something on it. */
async function printed(pages: number): Promise<Uint8Array> {
  const document = await PDFDocument.create()

  for (let page = 0; page < pages; page += 1) {
    document.addPage([595.92, 841.92]).drawRectangle({ x: 50, y: 50 + page, width: 9, height: 9 })
  }

  return document.save({ useObjectStreams: false })
}

/** The streams of each page, as they are stored. */
function streamsOf(document: PDFDocument): Uint8Array[][] {
  return document.getPages().map((page) => {
    const contents = page.node.get(PDFName.of('Contents'))
    const looked = contents instanceof PDFRef ? document.context.lookup(contents) : contents
    const streams = looked instanceof PDFArray ? looked.asArray() : [contents]

    return streams.map((entry) => (document.context.lookup(entry) as PDFRawStream).getContents())
  })
}

/** The picture under each page, or null for a page without. */
function picturesOf(document: PDFDocument): (PDFRawStream | null)[] {
  return document.getPages().map((page) => {
    const picture = page.node
      .Resources()
      ?.lookupMaybe(PDFName.of('XObject'), PDFDict)
      ?.lookup(PDFName.of('OpenGewerkPaper'))

    return picture instanceof PDFRawStream ? picture : null
  })
}

/** Every picture there is in a file, used or not. */
function pictureCount(document: PDFDocument): number {
  return document.context
    .enumerateIndirectObjects()
    .filter(
      ([, object]) =>
        object instanceof PDFRawStream &&
        object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'),
    ).length
}

describe('a letter paper under a print', () => {
  it('is drawn first, to the edges, on every page, and is in the file once', async () => {
    const original = await printed(3)
    const picture = jpegPicture()
    const before = streamsOf(await PDFDocument.load(original))
    const document = await PDFDocument.load(await withLetterPaper(original, picture))
    const after = streamsOf(document)

    expect(after.map((streams) => streams.slice(1))).toEqual(before)

    for (const [first] of after) {
      expect(Buffer.from(first ?? []).toString('latin1')).toBe(
        '/Artifact BMC\nq\n595.92 0 0 841.92 0 0 cm\n/OpenGewerkPaper Do\nQ\nEMC\n',
      )
    }

    const pictures = picturesOf(document)

    expect(new Set(pictures).size).toBe(1)
    expect(Buffer.compare(pictures[0]?.getContents() ?? Buffer.alloc(0), picture)).toBe(0)
    expect(pictureCount(document)).toBe(1)
  })

  it('needs neither interpolation nor transparency, which PDF/A holds against a file', async () => {
    for (const picture of [jpegPicture(), pngPicture({ ...small, colour: 6 })]) {
      const document = await PDFDocument.load(await withLetterPaper(await printed(1), picture))
      const [under] = picturesOf(document)

      expect(under?.dict.has(PDFName.of('Interpolate'))).toBe(false)
      expect(under?.dict.has(PDFName.of('SMask'))).toBe(false)
      expect(under?.dict.lookup(PDFName.of('BitsPerComponent'), PDFNumber).asNumber()).toBe(8)
    }
  })

  it('stops short of the pages at the end and of those behind a mark', async () => {
    const source = await PDFDocument.load(await printed(5))
    const marked = source.getPage(2)

    source.catalog.set(
      PDFName.of('Dests'),
      source.context.obj({ stelle: [marked.ref, 'XYZ', 0, 0, 0] }),
    )

    const pdf = await source.save()
    const papered = async (without: Parameters<typeof withLetterPaper>[2]) =>
      picturesOf(await PDFDocument.load(await withLetterPaper(pdf, jpegPicture(), without))).map(
        (picture) => picture !== null,
      )

    const all = { following: false, fromMark: null, last: 0 }

    expect(await papered({ ...all, last: 1 })).toEqual([true, true, true, true, false])
    expect(await papered({ ...all, fromMark: 'stelle', last: 1 })).toEqual([
      true,
      true,
      false,
      false,
      false,
    ])
    await expect(papered({ ...all, fromMark: 'anderswo' })).rejects.toThrow('fehlt die Stelle')

    // On the first page alone, whatever else is spared.
    for (const without of [{}, { last: 1 }, { fromMark: 'stelle' }]) {
      expect(await papered({ ...all, ...without, following: true })).toEqual([
        true,
        false,
        false,
        false,
        false,
      ])
    }
  })

  it('goes by the layout, also for a sheet without a record of its own', async () => {
    const under = async (pages: LetterPaperLayout['pages'], count: number) =>
      picturesOf(
        await PDFDocument.load(
          await finishedPrint(
            await printed(count),
            { picture: jpegPicture(), layout: { ...defaultLetterPaperLayout, pages } },
            null,
          ),
        ),
      ).map((picture) => picture !== null)

    expect(await under('all', 3)).toEqual([true, true, true])
    expect(await under('first', 3)).toEqual([true, false, false])
    expect(await under('first', 1)).toEqual([true])
  })

  it('looks for a label of a guarantee only where the template prints one', async () => {
    const paper = { picture: jpegPicture(), layout: defaultLetterPaperLayout }
    const durability = { halfYears: 7, producer: 'Muster Geräte', model: 'MG 1' }
    const quoteWith = (over: Partial<LineContent>) =>
      content(
        { kind: 'quote', number: 'AN-2026-0003' },
        { lines: [item('Wärmepumpentrockner', 1000, 89_000, { durability, ...over })] },
      )
    // A title that was a position once keeps the article, and its guarantee.
    const title = quoteWith({ kind: 'title' })
    const pdf = await PDFDocument.load(await finishedPrint(await printed(2), paper, title))

    expect(picturesOf(pdf)).not.toContain(null)
    // For a position there is one, and a print without it does not go out.
    await expect(
      finishedPrint(await printed(2), paper, quoteWith({ kind: 'item' })),
    ).rejects.toThrow('fehlt die Stelle')
  })

  it('leaves a print without one untouched', async () => {
    const original = await printed(2)

    expect(await finishedPrint(original, null, null)).toBe(original)
  })
})

type Matrix = readonly [number, number, number, number, number, number]

/** One transformation after another, as a PDF puts them together. */
function after(first: Matrix, then: Matrix): Matrix {
  const [a, b, c, d, e, f] = first
  const [A, B, C, D, E, F] = then

  return [
    a * A + b * C,
    a * B + b * D,
    c * A + d * C,
    c * B + d * D,
    e * A + f * C + E,
    e * B + f * D + F,
  ]
}

/** What each glyph of a font stands for, out of its ToUnicode table. */
function lettersOf(font: PDFDict): ReadonlyMap<string, string> {
  const table = font.lookup(PDFName.of('ToUnicode')) as PDFRawStream
  const text = Buffer.from(decodePDFRawStream(table).decode()).toString('latin1')
  const letters = new Map<string, string>()
  const hex = (value: number) => value.toString(16).toUpperCase().padStart(4, '0')
  const unicode = (code: string) =>
    String.fromCharCode(...(code.match(/.{4}/g) ?? []).map((unit) => Number.parseInt(unit, 16)))

  for (const [, body] of text.matchAll(/beginbfchar(.*?)endbfchar/gs)) {
    for (const [, glyph, code] of (body ?? '').matchAll(/<(\w+)> <(\w+)>/g)) {
      letters.set(glyph ?? '', unicode(code ?? ''))
    }
  }

  for (const [, body] of text.matchAll(/beginbfrange(.*?)endbfrange/gs)) {
    for (const [, from, to, code] of (body ?? '').matchAll(/<(\w+)> <(\w+)> <(\w+)>/g)) {
      const first = Number.parseInt(from ?? '', 16)

      for (let glyph = first; glyph <= Number.parseInt(to ?? '', 16); glyph += 1) {
        letters.set(hex(glyph), unicode(hex(Number.parseInt(code ?? '', 16) + glyph - first)))
      }
    }
  }

  return letters
}

/**
 * A piece of text on a page: how many millimetres its base line begins under
 * the top edge of the sheet and from its left one.
 */
interface Piece {
  text: string
  readonly under: number
  readonly across: number
}

/**
 * The pieces of text on a page, from its top down. Reads the few operators
 * Chromium writes text with, and nothing else of a PDF.
 */
function textOf(document: PDFDocument, index: number): Piece[] {
  const page = document.getPage(index)
  const fonts = page.node.Resources()?.lookup(PDFName.of('Font'), PDFDict)
  const letters = new Map(
    (fonts?.keys() ?? []).map((name) => [
      name.asString(),
      lettersOf(fonts?.lookup(name, PDFDict) as PDFDict),
    ]),
  )
  const contents = page.node.Contents()
  const streams = (contents instanceof PDFArray ? contents.asArray() : [contents])
    .map((entry) => document.context.lookup(entry) as PDFRawStream)
    .map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1'))
  const pieces: Piece[] = []
  const kept: Matrix[] = []
  let current: Matrix = [1, 0, 0, 1, 0, 0]
  let font = ''

  for (const line of streams.join('\n').split('\n')) {
    const words = line.trim().split(' ')
    const six = () => words.slice(0, 6).map(Number) as unknown as Matrix

    if (line === 'q') {
      kept.push(current)
    } else if (line === 'Q') {
      current = kept.pop() ?? current
    } else if (line.endsWith(' cm')) {
      current = after(six(), current)
    } else if (line.endsWith(' Tf')) {
      font = words[0] ?? ''
    } else if (line.endsWith(' Tm')) {
      const [, , , , right, up] = after(six(), current)

      pieces.push({
        text: '',
        under: ((page.getHeight() - up) / 72) * 25.4,
        across: (right / 72) * 25.4,
      })
    }

    for (const [, glyphs] of line.matchAll(/<(\w+)> Tj/g)) {
      const piece = pieces.at(-1)

      for (const glyph of glyphs?.match(/.{4}/g) ?? []) {
        if (piece) {
          piece.text += letters.get(font)?.get(glyph) ?? '?'
        }
      }
    }
  }

  return pieces
    .filter((piece) => piece.text.trim() !== '')
    .sort((one, other) => one.under - other.under)
}

describe.runIf(process.env['RENDERER_URL'])('a letter paper under what Chromium prints', () => {
  const picture = jpegPicture()
  const render = rendererFor(readRendererConfiguration())
  const guarantee = { halfYears: 7, producer: 'Muster Geräte', model: 'MG 1' }
  const instruction = (title: string, graphic: string | null): InstructionContent => ({
    title,
    text: 'Sie haben das Recht, diesen Vertrag zu widerrufen.',
    withDocument: true,
    model: null,
    variant: 'service',
    graphic,
  })

  /** Laid out on the picture, with what a test does not say as it starts out. */
  function onPaper<Content extends { readonly issuer: IssuerContent }>(
    printed: Content,
    layout: Partial<LetterPaperLayout> = {},
  ): Content {
    const paper = {
      fileId: 'papier' as FileId,
      sha256: createHash('sha256').update(picture).digest('hex'),
      mediaType: 'image/jpeg',
      layout: { ...defaultLetterPaperLayout, ...layout },
    }

    return { ...printed, issuer: { ...printed.issuer, paper } }
  }

  /** A job printed and laid on the letter paper its issuer names, as the application does it. */
  async function finish(
    job: PrintJob,
    { paper }: IssuerContent,
    record: DocumentContent | null,
  ): Promise<PDFDocument> {
    return PDFDocument.load(
      await finishedPrint(
        await render(job),
        paper === null ? null : { picture, layout: paper.layout },
        record,
      ),
    )
  }

  const print = (record: DocumentContent) =>
    finish(
      printJob(record, { logo: null, durabilityLabel: durabilityLabelSvg }),
      record.issuer,
      record,
    )

  const invoiceOf = (count: number, number: string | null = 'RE-2026-0040') =>
    content(
      { number },
      {
        lines: Array.from({ length: count }, (_, index) =>
          item(`Steckdose setzen, Raum ${String(index + 1)}`, 2000, 3850),
        ),
      },
    )

  const pagesOf = (pdf: PDFDocument) => pdf.getPages().map((_, index) => textOf(pdf, index))

  /** What Chromium printed as the footer, from the page count down, and what stands above it. */
  function partsOf(page: readonly Piece[]): { body: Piece[]; footer: Piece[] } {
    const from = page.findLast((piece) => piece.text.startsWith('Seite'))?.under ?? Number.NaN

    // The page count comes in pieces on one line.
    return {
      body: page.filter((piece) => piece.under < from - 0.1),
      footer: page.filter((piece) => piece.under >= from - 0.1),
    }
  }

  /** Every page ends its text above its footer, and the footer says the same on each. */
  function expectApart(pages: readonly (readonly Piece[])[], raise: number): void {
    for (const page of pages) {
      const { body, footer } = partsOf(page)
      const said = footer.map((piece) => piece.text)

      for (const detail of [
        'Hafenstraße 12',
        '20457 Hamburg',
        'Steuernummer 22/815/08154',
        'Deutsche Kreditbank',
        'IBAN DE02 1203 0000 0000 2020 51',
      ]) {
        expect(said).toContain(detail)
      }

      expect(body.length).toBeGreaterThan(0)
      expect(Math.max(...body.map((piece) => piece.under))).toBeLessThan(265 - raise)
      expect(Math.min(...footer.map((piece) => piece.under))).toBeGreaterThan(270 - raise)
      // Text of the page among the footer would stand there as one piece more.
      expect(footer).toHaveLength(partsOf(pages[0] ?? []).footer.length)
    }
  }

  /** The positions of an invoice in the order they are printed, over all pages. */
  const positionsOn = (pages: readonly (readonly Piece[])[]) =>
    pages.flat().flatMap((piece) => {
      const [, room] = /^Steckdose setzen, Raum (\d+)$/.exec(piece.text) ?? []

      return room === undefined ? [] : [Number(room)]
    })

  const papered = (pdf: PDFDocument) => picturesOf(pdf).map((under) => under !== null)

  /** An instruction of more than one page. */
  const longWords = Array.from(
    { length: 90 },
    (_, index) => `Absatz ${String(index + 1)}: Sie haben das Recht, diesen Vertrag zu widerrufen.`,
  ).join('\n\n')

  it('begins the text of the following pages where it is set, and leaves the first page as it is', async () => {
    const long = invoiceOf(40)
    const plain = textOf(await print(long), 0)
    const senderOf = (texts: ReturnType<typeof textOf>) =>
      texts.find((piece) => piece.text.startsWith('Elektro Nord GmbH ·'))?.under ?? Number.NaN

    // Without letter paper the name of the business stands right under the
    // margin of 15 mm, and the sender 30 mm further down.
    expect(plain[0]?.text).toBe('Elektro Nord GmbH')
    expect(plain[0]?.under).toBeGreaterThan(15)
    expect(plain[0]?.under).toBeLessThan(21)
    expect(senderOf(plain)).toBeGreaterThan(45)
    expect(senderOf(plain)).toBeLessThan(49)

    for (const top of [45, 62]) {
      const pdf = await print(onPaper(long, { followingPagesTopMm: top }))
      const [first, second] = [textOf(pdf, 0), textOf(pdf, 1)]

      // The base line of the head of the table, whose cells have 1.5 mm of room.
      expect(second[0]?.text).toBe('Pos.')
      expect(second[0]?.under).toBeGreaterThan(top + 1.5)
      expect(second[0]?.under).toBeLessThan(top + 6)

      // Where it stands without letter paper, but for the pixel by which
      // Chromium rounds a margin of the page and one of the print job apart.
      expect(Math.abs(senderOf(first) - senderOf(plain))).toBeLessThan(0.5)
      expect(first[0]?.under).toBeCloseTo(senderOf(first), 5)

      expectApart(pagesOf(pdf), 0)
    }
  }, 60_000)

  it('spares the labels of a guarantee and the notice of the Commission', async () => {
    const graphic = 'guarantee-notice-de-2025-09-25'
    const quote = {
      ...content(
        { kind: 'quote', number: 'AN-2026-0001', serviceFrom: null, serviceUntil: null },
        {
          lines: [
            item('Wärmepumpentrockner', 1000, 89_000, { durability: guarantee }),
            item('Waschmaschine', 1000, 79_000, { durability: { ...guarantee, model: 'MG 2' } }),
          ],
        },
      ),
      instructions: [
        instruction('Widerrufsbelehrung', null),
        instruction('Mitteilung zur Gewährleistung', graphic),
      ],
    }
    const official = streamsOf(await PDFDocument.load(await legalPage(graphic)))
    const everywhere = await print(onPaper(quote, { followingPagesTopMm: 80 }))

    // The quote, its instruction, two labels and the notice.
    expect(papered(everywhere)).toEqual([true, true, false, false, false])
    // The notice is the page of the Commission, stream for stream.
    expect(streamsOf(everywhere).at(-1)).toEqual(official[0])

    // On the first page alone, the instruction has none either, and begins as
    // far up as the labels. The footer is further up on all of them.
    const first = await print(
      onPaper(quote, { pages: 'first', followingPagesTopMm: 80, footerRaiseMm: 20 }),
    )
    const pages = pagesOf(first).slice(0, 4)

    expect(papered(first)).toEqual([true, false, false, false, false])
    expect(streamsOf(first).at(-1)).toEqual(official[0])
    expectApart(pages, 20)

    for (const page of pages.slice(1)) {
      expect(page[0]?.text).toMatch(/^Anlage /)
      expect(page[0]?.under).toBeGreaterThan(15)
      expect(page[0]?.under).toBeLessThan(21)
    }
  }, 60_000)

  it('lies on every page or on the first alone, where the others begin at the plain margin', async () => {
    const long = invoiceOf(40)
    const everywhere = await print(onPaper(long))
    const first = await print(onPaper(long, { pages: 'first' }))

    expect(papered(everywhere)).toEqual([true, true, true])
    expect(papered(first)[0]).toBe(true)
    expect(papered(first).slice(1)).toEqual(
      papered(first)
        .slice(1)
        .map(() => false),
    )
    expect(papered(first).length).toBeGreaterThan(1)

    for (const page of pagesOf(first).slice(1)) {
      expect(page[0]?.under).toBeGreaterThan(15)
      expect(page[0]?.under).toBeLessThan(21)
    }

    expect(textOf(first, 0).filter((piece) => !piece.text.startsWith('Seite'))).toHaveLength(
      textOf(everywhere, 0).filter((piece) => !piece.text.startsWith('Seite')).length,
    )

    // A document of one page is the same either way.
    const short = invoiceOf(2)
    const [one, other] = [
      await print(onPaper(short)),
      await print(onPaper(short, { pages: 'first' })),
    ]

    expect(papered(one)).toEqual([true])
    expect(papered(other)).toEqual([true])
    expect(pagesOf(other)).toEqual(pagesOf(one))
  }, 60_000)

  it('lies under the first page of an instruction printed by itself, and of those of a call', async () => {
    const layout = { pages: 'first', footerRaiseMm: 20 } as const
    const quote = onPaper(
      {
        ...content(
          { kind: 'quote', number: 'AN-2026-0002' },
          { lines: [item('Prüfung', 1000, 9_000)] },
        ),
        instructions: [{ ...instruction('Widerrufsbelehrung', null), text: longWords }],
      },
      layout,
    )
    const call = onPaper(callInstructions, layout)
    const assets = { logo: null, durabilityLabel: null }

    for (const pdf of [
      await finish(instructionSheet(quote, 0, assets), quote.issuer, null),
      await finish(callInstructionsJob(call, assets), call.issuer, null),
    ]) {
      const [head, ...following] = papered(pdf)
      const pages = pagesOf(pdf)

      expect(head).toBe(true)
      expect(following.length).toBeGreaterThan(0)
      expect(following).not.toContain(true)
      expectApart(pages, 20)

      for (const page of pages.slice(1)) {
        expect(page[0]?.under).toBeGreaterThan(15)
        expect(page[0]?.under).toBeLessThan(21)
      }
    }
  }, 60_000)

  it('leaves out the line with the sender, and every other word where it was', async () => {
    const short = invoiceOf(2)
    const isSender = (piece: Piece) => piece.text.startsWith('Elektro Nord GmbH ·')
    const withLine = textOf(await print(onPaper(short)), 0)
    const without = textOf(await print(onPaper(short, { senderLine: false })), 0)

    expect(withLine.filter(isSender)).toHaveLength(1)
    expect(without.filter(isSender)).toEqual([])

    const rest = withLine.filter((piece) => !isSender(piece))

    for (const line of ['Hausverwaltung Kramer GmbH', 'Mühlenkamp 8', '22303 Hamburg']) {
      expect(without.map((piece) => piece.text)).toContain(line)
    }

    expect(without.map((piece) => piece.text)).toEqual(rest.map((piece) => piece.text))

    for (const [index, piece] of without.entries()) {
      expect(Math.abs(piece.under - (rest[index]?.under ?? Number.NaN))).toBeLessThan(0.01)
      expect(Math.abs(piece.across - (rest[index]?.across ?? Number.NaN))).toBeLessThan(0.01)
    }
  }, 60_000)

  it('has the footer as much further up as it is set, and no text under it', async () => {
    const long = {
      ...invoiceOf(40),
      instructions: [{ ...instruction('Widerrufsbelehrung', null), text: longWords }],
    }
    const footers: Piece[][] = []

    for (const raise of [0, 8, 20]) {
      const pages = pagesOf(await print(onPaper(long, { footerRaiseMm: raise })))

      expectApart(pages, raise)
      expect(positionsOn(pages)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1))
      // The instruction goes over more than one page, and all of it is there.
      expect(pages.flat().filter((piece) => /^Absatz \d+:/.test(piece.text))).toHaveLength(90)
      footers.push(partsOf(pages[0] ?? []).footer.filter((piece) => /[A-Z]{2}/.test(piece.text)))
    }

    const [still, ...raised] = footers

    for (const [index, raise] of [8, 20].entries()) {
      const moved = raised[index] ?? []

      // The same words, each as much further up.
      expect(moved.map((piece) => piece.text)).toEqual(still?.map((piece) => piece.text))

      for (const [at, piece] of moved.entries()) {
        const up = (still?.[at]?.under ?? Number.NaN) - piece.under

        expect(Math.abs(up - raise)).toBeLessThan(0.5)
        expect(piece.across).toBeCloseTo(still?.[at]?.across ?? Number.NaN, 2)
      }
    }
  }, 60_000)

  it('keeps every position once with as little room as it can be set to', async () => {
    const pages = pagesOf(
      await print(onPaper(invoiceOf(40), { followingPagesTopMm: 80, footerRaiseMm: 20 })),
    )

    expectApart(pages, 20)
    expect(positionsOn(pages)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1))

    for (const page of pages.slice(1)) {
      expect(page[0]?.under).toBeGreaterThan(80)
    }
  }, 60_000)

  it('marks every page of a draft once, with the whole word, however little room there is', async () => {
    const pages = pagesOf(
      await print(onPaper(invoiceOf(75, null), { followingPagesTopMm: 80, footerRaiseMm: 20 })),
    )

    expect(pages.length).toBeGreaterThan(3)

    for (const page of pages) {
      // A letter cut off at the end of a page would begin the next one.
      const marks = page.filter((piece) => /^[ENTWURF]+$/.test(piece.text))

      expect(marks.map((piece) => piece.text)).toEqual(['ENTWURF'])
      // Its first letter is its lowest, and stands above the end of the text.
      expect(marks[0]?.under).toBeLessThan(245)
    }
  }, 60_000)
})
