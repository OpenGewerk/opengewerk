import { promisify } from 'node:util'
import { crc32, deflate, inflate, type InflateRaw } from 'node:zlib'

import {
  largestLetterPaper,
  type LetterPaperMediaType,
  letterPaperRatioTolerance,
  smallestLetterPaper,
} from '@opengewerk/domain'

/**
 * The picture of a letter paper (#1411), checked before it is stored and put
 * into the form a PDF takes. A PNG is unpacked whole; of a JPEG every section
 * is read up to its end marker, and its compressed data is not decoded.
 *
 * Read here and not left to the PDF library, for two reasons. The library
 * takes a picture whose data ends in the middle, and that would show only
 * once an invoice is issued and cannot be printed. And it unpacks and packs
 * a PNG again in one piece, which holds up the whole server for seconds. A
 * PDF reads the data of most PNGs as they are, so those go in untouched;
 * only one with transparency or interlacing is laid out anew, in small steps.
 */

/** A picture that cannot be a letter paper, with the sentence that says why. */
export class LetterPaperRefused extends Error {
  override readonly name = 'LetterPaperRefused'
}

/** A picture as a PDF embeds it: the stream and what its dictionary says. */
export interface EmbeddablePicture {
  readonly width: number
  readonly height: number
  readonly bitsPerComponent: number
  /** The colours of an indexed picture, three bytes each, or null. */
  readonly palette: Uint8Array | null
  readonly components: 1 | 3
  readonly filter: 'DCTDecode' | 'FlateDecode'
  readonly data: Uint8Array
}

const damaged =
  'Das Bild ist beschädigt oder unvollständig und lässt sich nicht ganz lesen. Bitte neu ' +
  'exportieren und noch einmal hochladen.'

const wrongFormat = 'Das Briefpapier muss ein PNG- oder JPEG-Bild sein.'

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/**
 * The media type of a picture, read from its first bytes rather than from the
 * header that came with it, or null for neither. A header is what the sender
 * claims; the bytes are what will have to be drawn.
 */
export function pictureMediaType(bytes: Uint8Array): LetterPaperMediaType | null {
  if (pngSignature.every((byte, index) => bytes[index] === byte)) {
    return 'image/png'
  }

  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? 'image/jpeg' : null
}

/** Refuses a page that is not A4 upright or too coarse or too fine to print. */
function checkDimensions(width: number, height: number): void {
  if (width > height) {
    throw new LetterPaperRefused(
      'Das Bild liegt quer. Das Briefpapier muss eine A4-Seite im Hochformat sein.',
    )
  }

  if (
    width < smallestLetterPaper.width ||
    height < smallestLetterPaper.height ||
    width > largestLetterPaper.width ||
    height > largestLetterPaper.height
  ) {
    throw new LetterPaperRefused(
      `Das Bild hat ${String(width)} × ${String(height)} Pixel. Erlaubt sind mindestens ` +
        `${String(smallestLetterPaper.width)} × ${String(smallestLetterPaper.height)} und höchstens ` +
        `${String(largestLetterPaper.width)} × ${String(largestLetterPaper.height)} Pixel.`,
    )
  }

  if (Math.abs(width / height / (210 / 297) - 1) > letterPaperRatioTolerance) {
    throw new LetterPaperRefused(
      'Das Seitenverhältnis passt nicht zu A4 im Hochformat. Bitte die ganze Seite ohne ' +
        'Beschnitt exportieren, etwa mit 2480 × 3508 Pixeln.',
    )
  }
}

/**
 * Reads a picture and hands it back as a PDF embeds it.
 *
 * `trusted` is for one that was checked when it was uploaded and comes out of
 * the store under its hash: what only the check needs is left out then.
 */
export async function readLetterPaper(
  bytes: Uint8Array,
  { trusted = false }: { readonly trusted?: boolean } = {},
): Promise<EmbeddablePicture> {
  switch (pictureMediaType(bytes)) {
    case 'image/png':
      return readPng(bytes, trusted)
    case 'image/jpeg':
      return readJpeg(bytes)
    case null:
      throw new LetterPaperRefused(wrongFormat)
  }
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/* JPEG */

/**
 * Comments and what applications add, such as Exif, XMP and content credentials:
 * where, when and with what a picture was made. Of the sections for applications
 * only JFIF (0xe0) and the one that says how the colours are kept (0xee) stay.
 */
const isAboutThePicture = (marker: number) =>
  marker === 0xfe || (marker >= 0xe1 && marker <= 0xef && marker !== 0xee)

/**
 * Walks a JPEG from its start to its end marker. Only baseline and
 * progressive with eight bits, in grey or in three colours: that is what
 * every reader of a PDF can draw. What follows the end marker, such as the
 * second picture some cameras append, stays out of the PDF, and so do the
 * sections that say something about the picture and draw nothing: every
 * customer gets the file, and none is to read where it was taken.
 */
function readJpeg(bytes: Uint8Array): EmbeddablePicture {
  const view = viewOf(bytes)
  let at = 2
  let frame: { width: number; height: number; components: 1 | 3 } | null = null
  let progressive = false
  let scans = 0
  /** The quantisation table each component of the frame names, by its id. */
  const quantisedBy = new Map<number, number>()
  const kept: Uint8Array[] = []
  let keptTo = 0
  const quantisation = new Set<number>()
  const huffman = new Set<number>()

  const byte = (offset: number) => {
    const value = bytes[offset]

    if (value === undefined) {
      throw new LetterPaperRefused(damaged)
    }

    return value
  }

  for (;;) {
    const section = at

    if (byte(at) !== 0xff) {
      throw new LetterPaperRefused(damaged)
    }

    // Any number of fill bytes may stand before a marker.
    while (byte(at) === 0xff) {
      at += 1
    }

    const marker = byte(at)

    at += 1

    if (marker === 0xd9) {
      break
    }

    // A second start, a restart outside a scan and a stuffed zero have no place here.
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      throw new LetterPaperRefused(damaged)
    }

    if (marker === 0x01) {
      continue
    }

    const length = (byte(at) << 8) | byte(at + 1)
    const end = at + length

    if (length < 2 || end > bytes.byteLength) {
      throw new LetterPaperRefused(damaged)
    }

    const body = bytes.subarray(at + 2, end)

    if (marker === 0xe1 && turnedByExif(body)) {
      throw new LetterPaperRefused(
        'Das JPEG trägt einen Drehvermerk, wie ihn Handys und Scanner setzen, und stünde gedreht ' +
          'auf dem Beleg. Bitte das Bild in einem Bildprogramm aufrecht speichern, oder als PNG.',
      )
    }

    if (isAboutThePicture(marker)) {
      kept.push(bytes.subarray(keptTo, section))
      keptTo = end
    }

    if (marker === 0xdb) {
      readQuantisation(body, quantisation)
    }

    if (marker === 0xc4) {
      readHuffman(body, huffman)
    }

    // The frame: SOF0 to SOF15, without the three tables that share the range.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (frame !== null || body.byteLength < 6) {
        throw new LetterPaperRefused(damaged)
      }

      const precision = body[0]
      const height = view.getUint16(at + 3)
      const width = view.getUint16(at + 5)
      const components = body[5] ?? 0

      if (components === 4) {
        throw new LetterPaperRefused(
          'Das JPEG ist in CMYK angelegt, also in Druckfarben. Bitte in RGB exportieren, am ' +
            'besten in sRGB.',
        )
      }

      if ((marker !== 0xc0 && marker !== 0xc2) || precision !== 8) {
        throw new LetterPaperRefused(
          'Diese seltene Art von JPEG lässt sich nicht drucken. Bitte als gewöhnliches JPEG mit ' +
            '8 Bit je Farbe speichern, oder als PNG.',
        )
      }

      if ((components !== 1 && components !== 3) || body.byteLength !== 6 + 3 * components) {
        throw new LetterPaperRefused(damaged)
      }

      checkDimensions(width, height)
      frame = { width, height, components }
      progressive = marker === 0xc2

      for (let index = 0; index < components; index += 1) {
        const sampling = body[7 + 3 * index] ?? 0
        const [across, down] = [sampling >> 4, sampling & 15]

        if (across < 1 || across > 4 || down < 1 || down > 4) {
          throw new LetterPaperRefused(damaged)
        }

        quantisedBy.set(body[6 + 3 * index] ?? 0, body[8 + 3 * index] ?? 0)
      }
    }

    at = end

    if (marker === 0xda) {
      const inScan = body[0] ?? 0

      if (
        frame === null ||
        inScan < 1 ||
        inScan > frame.components ||
        body.byteLength !== 4 + 2 * inScan ||
        !hasTables(body, progressive, quantisedBy, quantisation, huffman)
      ) {
        throw new LetterPaperRefused(damaged)
      }

      const start = at

      at = endOfScan(bytes, at)
      scans += 1

      if (at === start) {
        throw new LetterPaperRefused(damaged)
      }
    }
  }

  if (frame === null || scans === 0) {
    throw new LetterPaperRefused(damaged)
  }

  return {
    ...frame,
    bitsPerComponent: 8,
    palette: null,
    filter: 'DCTDecode',
    data:
      kept.length === 0
        ? bytes.subarray(0, at)
        : Buffer.concat([...kept, bytes.subarray(keptTo, at)]),
  }
}

/**
 * Whether every table a scan reads its components with is there by now. They
 * may come between the scans, so each scan is asked for its own. One of a
 * progressive picture has either the means, whose corrections are plain bits
 * without a table, or the rest.
 */
function hasTables(
  scan: Uint8Array,
  progressive: boolean,
  quantisedBy: ReadonlyMap<number, number>,
  quantisation: ReadonlySet<number>,
  huffman: ReadonlySet<number>,
): boolean {
  const inScan = scan[0] ?? 0
  const means = scan[1 + 2 * inScan] === 0
  const correction = (scan[3 + 2 * inScan] ?? 0) >> 4 !== 0
  const needsMeans = !progressive || (means && !correction)
  const needsRest = !progressive || !means

  for (let index = 0; index < inScan; index += 1) {
    const quantised = quantisedBy.get(scan[1 + 2 * index] ?? 0)
    const coded = scan[2 + 2 * index] ?? 0

    if (
      quantised === undefined ||
      !quantisation.has(quantised) ||
      (needsMeans && !huffman.has(coded >> 4)) ||
      (needsRest && !huffman.has(0x10 | (coded & 15)))
    ) {
      return false
    }
  }

  return true
}

/** Where the compressed data of a scan ends: at the first marker that is no restart. */
function endOfScan(bytes: Uint8Array, from: number): number {
  let at = from

  for (;;) {
    at = bytes.indexOf(0xff, at)

    if (at === -1 || at + 1 >= bytes.byteLength) {
      throw new LetterPaperRefused(damaged)
    }

    const next = bytes[at + 1] ?? 0

    // Any number of fill bytes may stand before a marker, a restart included.
    if (next === 0xff) {
      at += 1
      continue
    }

    if (next !== 0x00 && !(next >= 0xd0 && next <= 0xd7)) {
      return at
    }

    at += 2
  }
}

/** The tables of a DQT section, each with all of its 64 values. */
function readQuantisation(body: Uint8Array, tables: Set<number>): void {
  let at = 0

  while (at < body.byteLength) {
    const head = body[at] ?? 0

    at += 1 + (head >> 4 === 0 ? 64 : 128)
    tables.add(head & 15)
  }

  if (at !== body.byteLength) {
    throw new LetterPaperRefused(damaged)
  }
}

/** The tables of a DHT section, each with as many values as its counts say. */
function readHuffman(body: Uint8Array, tables: Set<number>): void {
  let at = 0

  while (at < body.byteLength) {
    const head = body[at] ?? 0
    const counts = body.subarray(at + 1, at + 17)

    at += 17 + counts.reduce((sum, count) => sum + count, 0)
    tables.add(head)
  }

  if (at !== body.byteLength) {
    throw new LetterPaperRefused(damaged)
  }
}

/** Whether an APP1 section is Exif and says the picture has to be turned (tag 0x0112). */
function turnedByExif(body: Uint8Array): boolean {
  if (Buffer.from(body.subarray(0, 6)).toString('latin1') !== 'Exif\0\0') {
    return false
  }

  const tiff = viewOf(body.subarray(6))

  if (tiff.byteLength < 8) {
    return false
  }

  const little = tiff.getUint16(0) === 0x4949
  const directory = tiff.getUint32(4, little)

  if (directory + 2 > tiff.byteLength) {
    return false
  }

  const entries = tiff.getUint16(directory, little)

  for (let index = 0; index < entries; index += 1) {
    const entry = directory + 2 + 12 * index

    if (entry + 12 > tiff.byteLength) {
      return false
    }

    if (tiff.getUint16(entry, little) === 0x0112) {
      const orientation = tiff.getUint16(entry + 8, little)

      return orientation >= 2 && orientation <= 8
    }
  }

  return false
}

/* PNG */

interface PngHeader {
  readonly width: number
  readonly height: number
  readonly depth: number
  /** 0 grey, 2 colour, 3 palette, 4 grey with alpha, 6 colour with alpha. */
  readonly colour: number
  readonly interlaced: boolean
}

/** The depths each colour type may have, by the PNG specification. */
const depths: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
}

const channels: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

/** The seven passes of an interlaced PNG: where each starts and how far it steps. */
const passes = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const

interface PngParts {
  readonly header: PngHeader
  readonly palette: Uint8Array | null
  readonly transparency: Uint8Array | null
  readonly packed: Uint8Array
}

function readPngHeader(body: Uint8Array): PngHeader {
  if (body.byteLength !== 13) {
    throw new LetterPaperRefused(damaged)
  }

  const view = viewOf(body)
  const depth = body[8] ?? 0
  const colour = body[9] ?? 0
  const interlace = body[12] ?? 0

  if (!depths[colour]?.includes(depth) || body[10] !== 0 || body[11] !== 0 || interlace > 1) {
    throw new LetterPaperRefused(damaged)
  }

  const header = {
    width: view.getUint32(0),
    height: view.getUint32(4),
    depth,
    colour,
    interlaced: interlace === 1,
  }

  checkDimensions(header.width, header.height)

  return header
}

/** Every chunk of a PNG, each held against its checksum, up to IEND. */
function readPngChunks(bytes: Uint8Array): PngParts {
  const view = viewOf(bytes)
  let at = pngSignature.length
  let header: PngHeader | null = null
  let palette: Uint8Array | null = null
  let transparency: Uint8Array | null = null
  const data: Uint8Array[] = []
  let dataEnded = false

  for (;;) {
    if (at + 12 > bytes.byteLength) {
      throw new LetterPaperRefused(damaged)
    }

    const length = view.getUint32(at)
    const end = at + 12 + length

    if (end > bytes.byteLength) {
      throw new LetterPaperRefused(damaged)
    }

    const type = Buffer.from(bytes.subarray(at + 4, at + 8)).toString('latin1')
    const body = bytes.subarray(at + 8, at + 8 + length)

    if (crc32(bytes.subarray(at + 4, at + 8 + length)) !== view.getUint32(end - 4)) {
      throw new LetterPaperRefused(damaged)
    }

    if ((type === 'IHDR') !== (header === null)) {
      throw new LetterPaperRefused(damaged)
    }

    if (type !== 'IDAT' && data.length > 0) {
      dataEnded = true
    }

    if (type === 'IHDR') {
      header = readPngHeader(body)
    } else if (type === 'PLTE') {
      if (palette !== null || data.length > 0 || length === 0 || length % 3 !== 0 || length > 768) {
        throw new LetterPaperRefused(damaged)
      }

      palette = body
    } else if (type === 'tRNS') {
      transparency = body
    } else if (type === 'acTL') {
      throw new LetterPaperRefused(
        'Das PNG ist animiert. Das Briefpapier muss ein einzelnes, stehendes Bild sein.',
      )
    } else if (type === 'IDAT') {
      if (dataEnded) {
        throw new LetterPaperRefused(damaged)
      }

      data.push(body)
    } else if (type === 'IEND') {
      break
    } else if (type.charAt(0) === type.charAt(0).toUpperCase()) {
      // A chunk nobody knows that says it is needed to draw the picture.
      throw new LetterPaperRefused(damaged)
    }

    at = end
  }

  if (header === null || data.length === 0 || (header.colour === 3 && palette === null)) {
    throw new LetterPaperRefused(damaged)
  }

  return {
    header,
    palette: header.colour === 3 ? palette : null,
    transparency: transparencyOf(header, palette, transparency),
    packed: data.length === 1 && data[0] ? data[0] : Buffer.concat(data),
  }
}

/** The transparency of a picture without an alpha channel, when it has the length it must have. */
function transparencyOf(
  header: PngHeader,
  palette: Uint8Array | null,
  chunk: Uint8Array | null,
): Uint8Array | null {
  if (chunk === null || header.colour > 3) {
    return null
  }

  const fits =
    header.colour === 0
      ? chunk.byteLength === 2
      : header.colour === 2
        ? chunk.byteLength === 6
        : chunk.byteLength <= (palette?.byteLength ?? 0) / 3

  if (!fits) {
    throw new LetterPaperRefused(damaged)
  }

  return chunk
}

/** The parts the data of a picture is laid out in: one, or up to seven when interlaced. */
interface PngPass {
  readonly width: number
  readonly height: number
  readonly rowBytes: number
  readonly left: number
  readonly top: number
  readonly acrossStep: number
  readonly downStep: number
}

function passesOf(header: PngHeader): readonly PngPass[] {
  const bits = header.depth * (channels[header.colour] ?? 1)
  const pass = (
    width: number,
    height: number,
    [left, top, acrossStep, downStep]: readonly [number, number, number, number],
  ) => ({
    width,
    height,
    rowBytes: Math.ceil((width * bits) / 8),
    left,
    top,
    acrossStep,
    downStep,
  })

  return header.interlaced
    ? passes.map((steps) =>
        pass(
          Math.ceil((header.width - steps[0]) / steps[2]),
          Math.ceil((header.height - steps[1]) / steps[3]),
          steps,
        ),
      )
    : [pass(header.width, header.height, [0, 0, 1, 1])]
}

const unpackAsync = promisify(
  (
    data: Uint8Array,
    length: number,
    done: (error: Error | null, result?: { buffer: Buffer; read: number }) => void,
  ) => {
    // One byte more than the picture has: longer data stops there, and never
    // fills the memory, whatever the file claims.
    inflate(data, { maxOutputLength: length + 1, info: true }, (error, result) => {
      if (error) {
        done(error)
        return
      }

      const { buffer, engine } = result as unknown as { buffer: Buffer; engine: InflateRaw }

      done(null, { buffer, read: engine.bytesWritten })
    })
  },
)

/** The unpacked rows, which have to be exactly as many bytes as the size of the picture asks for. */
async function unpacked(packed: Uint8Array, length: number) {
  let result: { buffer: Buffer; read: number } | undefined

  try {
    result = await unpackAsync(packed, length)
  } catch {
    throw new LetterPaperRefused(damaged)
  }

  if (result?.buffer.byteLength !== length) {
    throw new LetterPaperRefused(damaged)
  }

  return result
}

/** Lets everything else of the server have its turn between two pieces of work. */
const breather = () => new Promise<void>((resolve) => setImmediate(resolve))

/** How many rows are worked on in one go, a few milliseconds at most. */
const rowsAtOnce = 64

let unpacking: Promise<unknown> = Promise.resolve()

/**
 * One picture unpacked at a time in this process. The largest take some 200
 * MB while they are laid out anew, and several of those at once would be
 * memory the instance may not have.
 */
function inTurn<Result>(work: () => Promise<Result>): Promise<Result> {
  const mine = unpacking.then(work)

  unpacking = mine.catch(() => undefined)

  return mine
}

async function readPng(bytes: Uint8Array, trusted: boolean): Promise<EmbeddablePicture> {
  const { header, palette, transparency, packed } = readPngChunks(bytes)
  const parts = passesOf(header)
  const length = parts.reduce((sum, pass) => sum + pass.height * (pass.rowBytes + 1), 0)
  const plain = !header.interlaced && header.colour <= 3 && !(transparency && header.colour !== 3)

  if (plain) {
    if (!trusted) {
      await inTurn(async () => {
        const { buffer, read } = await unpacked(packed, length)

        // Bytes behind the end of the data would go into every PDF as they
        // are. Refused, so that what is tried here is what is printed later.
        if (read !== packed.byteLength) {
          throw new LetterPaperRefused(damaged)
        }

        checkFilters(buffer, parts)
      })
    }

    return {
      width: header.width,
      height: header.height,
      bitsPerComponent: header.depth,
      palette: palette && onWhite(palette, transparency),
      components: header.colour === 2 ? 3 : 1,
      filter: 'FlateDecode',
      data: packed,
    }
  }

  return inTurn(async () => {
    const { buffer } = await unpacked(packed, length)

    checkFilters(buffer, parts)

    return laidOut(header, palette, transparency, parts, buffer)
  })
}

/** Every row starts with the number of its filter, of which there are five. */
function checkFilters(rows: Uint8Array, parts: readonly PngPass[]): void {
  let at = 0

  for (const pass of parts) {
    for (let row = 0; row < pass.height; row += 1) {
      if ((rows[at] ?? 5) > 4) {
        throw new LetterPaperRefused(damaged)
      }

      at += pass.rowBytes + 1
    }
  }
}

/** The colours of a palette as they look on white paper. */
function onWhite(palette: Uint8Array, transparency: Uint8Array | null): Uint8Array {
  if (transparency === null) {
    return palette
  }

  return palette.map((value, index) => {
    const alpha = transparency[Math.floor(index / 3)] ?? 255

    return Math.round((value * alpha + 255 * (255 - alpha)) / 255)
  })
}

/** Takes the filter of one row back, in place; `before` is the row above it, or null. */
function unfilter(row: Uint8Array, before: Uint8Array | null, filter: number, step: number): void {
  const count = row.length

  switch (filter) {
    case 1:
      for (let at = step; at < count; at += 1) {
        row[at] = (row[at] as number) + (row[at - step] as number)
      }
      break
    case 2:
      if (before) {
        for (let at = 0; at < count; at += 1) {
          row[at] = (row[at] as number) + (before[at] as number)
        }
      }
      break
    case 3:
      for (let at = 0; at < count; at += 1) {
        const left = at >= step ? (row[at - step] as number) : 0
        const up = before ? (before[at] as number) : 0

        row[at] = (row[at] as number) + ((left + up) >> 1)
      }
      break
    case 4:
      for (let at = 0; at < count; at += 1) {
        const left = at >= step ? (row[at - step] as number) : 0
        const up = before ? (before[at] as number) : 0
        const corner = before && at >= step ? (before[at - step] as number) : 0

        row[at] = (row[at] as number) + paeth(left, up, corner)
      }
      break
  }
}

function paeth(left: number, up: number, corner: number): number {
  const toLeft = Math.abs(up - corner)
  const toUp = Math.abs(left - corner)
  const toCorner = Math.abs(left + up - 2 * corner)

  return toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner
}

/**
 * A picture with transparency or interlacing as a plain one: row by row, in
 * eight bits, and what is transparent as it looks on white paper. Nothing
 * lies below a letter paper but the sheet, so the page looks the same, and
 * the PDF needs no transparency, which PDF/A is most particular about.
 */
async function laidOut(
  header: PngHeader,
  palette: Uint8Array | null,
  transparency: Uint8Array | null,
  parts: readonly PngPass[],
  source: Uint8Array,
): Promise<EmbeddablePicture> {
  const { width, height, depth, colour } = header
  const from = channels[colour] ?? 1
  const to = colour === 2 || colour === 6 ? 3 : 1
  const step = Math.max(1, (depth * from) >> 3)
  const pixels = new Uint8Array(width * height * to)
  // Grey of fewer than eight bits is spread over the whole range; the number
  // of a colour in a palette stays the number it is.
  const scale = depth < 8 && colour !== 3 ? 255 / (2 ** depth - 1) : 1
  // A single colour of a picture without alpha that counts as transparent.
  const key =
    transparency && colour !== 3
      ? Array.from({ length: from }, (_, index) => viewOf(transparency).getUint16(2 * index))
      : null
  const wide = depth === 16
  let at = 0

  for (const pass of parts) {
    let before: Uint8Array | null = null

    for (let y = 0; y < pass.height; y += 1) {
      const filter = source[at] ?? 0
      const row = source.subarray(at + 1, at + 1 + pass.rowBytes)

      at += pass.rowBytes + 1

      if (pass.width === 0) {
        continue
      }

      unfilter(row, before, filter, step)
      before = row

      let target = ((pass.top + y * pass.downStep) * width + pass.left) * to

      for (let x = 0; x < pass.width; x += 1) {
        if (depth < 8) {
          const bit = x * depth
          const value = ((row[bit >> 3] as number) >> (8 - depth - (bit & 7))) & ((1 << depth) - 1)

          pixels[target] = key?.[0] === value ? 255 : value * scale
        } else {
          const offset = x * step
          let alpha = 255

          if (from > to) {
            alpha = row[offset + to * (wide ? 2 : 1)] as number
          } else if (key !== null) {
            alpha = key.every(
              (value, index) =>
                value ===
                (wide
                  ? ((row[offset + 2 * index] as number) << 8) |
                    (row[offset + 2 * index + 1] as number)
                  : row[offset + index]),
            )
              ? 0
              : 255
          }

          for (let part = 0; part < to; part += 1) {
            const value = row[offset + (wide ? 2 * part : part)] as number

            pixels[target + part] =
              alpha === 255 ? value : Math.round((value * alpha + 255 * (255 - alpha)) / 255)
          }
        }

        target += pass.acrossStep * to
      }

      if (y % rowsAtOnce === rowsAtOnce - 1) {
        await breather()
      }
    }
  }

  return {
    width,
    height,
    bitsPerComponent: 8,
    palette: palette && onWhite(palette, transparency),
    components: to,
    filter: 'FlateDecode',
    data: await packed(pixels, width * to, height, to, palette === null),
  }
}

/**
 * Packs rows of pixels again the way a PNG does. Each row takes the filter
 * that leaves the least, as PNG writers choose it: without, the data of a
 * photograph would grow far beyond the file it came from.
 */
async function packed(
  pixels: Uint8Array,
  rowBytes: number,
  height: number,
  step: number,
  filtered: boolean,
): Promise<Uint8Array> {
  const rows = new Uint8Array((rowBytes + 1) * height)
  const tries = [new Uint8Array(rowBytes), new Uint8Array(rowBytes), new Uint8Array(rowBytes)]

  for (let y = 0; y < height; y += 1) {
    const from = y * rowBytes
    const into = y * (rowBytes + 1)
    const row = pixels.subarray(from, from + rowBytes)

    if (!filtered || y === 0) {
      rows.set(row, into + 1)
      continue
    }

    const [sub, up, best] = tries as [Uint8Array, Uint8Array, Uint8Array]
    const above = from - rowBytes
    let subSum = 0
    let upSum = 0
    let bestSum = 0

    for (let at = 0; at < rowBytes; at += 1) {
      const value = pixels[from + at] as number
      const left = at >= step ? (pixels[from + at - step] as number) : 0
      const top = pixels[above + at] as number
      const corner = at >= step ? (pixels[above + at - step] as number) : 0
      const a = (value - left) & 255
      const b = (value - top) & 255
      const c = (value - paeth(left, top, corner)) & 255

      sub[at] = a
      up[at] = b
      best[at] = c
      subSum += a < 128 ? a : 256 - a
      upSum += b < 128 ? b : 256 - b
      bestSum += c < 128 ? c : 256 - c
    }

    const [filter, chosen] =
      upSum <= subSum && upSum <= bestSum ? [2, up] : subSum <= bestSum ? [1, sub] : [4, best]

    rows[into] = filter as number
    rows.set(chosen as Uint8Array, into + 1)

    if (y % rowsAtOnce === rowsAtOnce - 1) {
      await breather()
    }
  }

  return promisify<Uint8Array, Buffer>(deflate)(rows)
}
