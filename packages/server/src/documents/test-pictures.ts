import { crc32, deflateSync } from 'node:zlib'

/**
 * Pictures for the tests of the letter paper (#1411), built here rather than
 * kept as files: which kinds of PNG and JPEG are taken and which are refused
 * is the question, and a file does not say what it is. All of them are
 * invented and show nothing but colour.
 */

/** A4 upright at 300 dots per inch, what most programs export. */
export const a4 = { width: 2480, height: 3508 } as const

/** One chunk of a PNG, with its length and its checksum. */
export function pngChunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const length = Buffer.alloc(4)
  const crc = Buffer.alloc(4)

  length.writeUInt32BE(data.byteLength)
  crc.writeUInt32BE(crc32(body))

  return Buffer.concat([length, body, crc])
}

export interface PngKind {
  readonly width?: number
  readonly height?: number
  /** 0 grey, 2 colour, 3 palette, 4 grey with alpha, 6 colour with alpha. */
  readonly colour?: 0 | 2 | 3 | 4 | 6
  readonly depth?: 1 | 2 | 4 | 8 | 16
  readonly interlaced?: boolean
  /** The chunk `tRNS`, for a picture without an alpha channel. */
  readonly transparency?: Uint8Array
  /** Chunks between the head and the data. */
  readonly extra?: readonly Buffer[]
  /** Changes the rows before they are packed. */
  readonly rows?: (rows: Buffer) => Buffer
  /** Changes the packed data. */
  readonly data?: (data: Buffer) => Buffer
}

const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as const

/** Where the seven passes of an interlaced PNG start and how far they step. */
const adam7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const

/** The filter of a PNG for one byte, from what lies left of it, above it and at the corner. */
function predicted(filter: number, left: number, up: number, corner: number): number {
  switch (filter) {
    case 1:
      return left
    case 2:
      return up
    case 3:
      return (left + up) >> 1
    case 4: {
      const base = left + up - corner
      const [a, b, c] = [Math.abs(base - left), Math.abs(base - up), Math.abs(base - corner)]

      return a <= b && a <= c ? left : b <= c ? up : corner
    }
    default:
      return 0
  }
}

/**
 * A PNG whose colours change along both sides, in bands, with every filter in
 * turn from row to row.
 */
export function pngPicture(kind: PngKind = {}): Buffer {
  const { width, height, colour, depth } = { ...a4, colour: 2 as const, depth: 8 as const, ...kind }
  const parts = channels[colour]
  const highest = 2 ** depth - 1
  const step = Math.max(1, (parts * depth) >> 3)
  const passes = kind.interlaced ? adam7 : ([[0, 0, 1, 1]] as const)
  const packedRows: Buffer[] = []

  const sample = (x: number, y: number, part: number) =>
    // Four colours in the palette; elsewhere the whole range.
    colour === 3
      ? ((x >> 6) + (y >> 6)) % Math.min(4, highest + 1)
      : Math.floor((((x >> 5) * 7 + (y >> 5) * 13 + part * 60) % 256) * (highest / 255))

  for (const [left, top, across, down] of passes) {
    const columns = Math.ceil((width - left) / across)
    const rowBytes = Math.ceil((columns * parts * depth) / 8)
    let before = Buffer.alloc(rowBytes)

    for (let y = top, count = 0; y < height; y += down, count += 1) {
      const row = Buffer.alloc(rowBytes)

      for (let column = 0; column < columns; column += 1) {
        for (let part = 0; part < parts; part += 1) {
          const value = sample(left + column * across, y, part)

          if (depth === 16) {
            row.writeUInt16BE(value, (column * parts + part) * 2)
          } else {
            const bit = (column * parts + part) * depth

            row[bit >> 3] = (row[bit >> 3] ?? 0) | (value << (8 - depth - (bit & 7)))
          }
        }
      }

      const filter = count % 5
      const packed = Buffer.alloc(rowBytes + 1)

      packed[0] = filter

      for (let at = 0; at < rowBytes; at += 1) {
        packed[at + 1] =
          (row[at] ?? 0) -
          predicted(
            filter,
            at >= step ? (row[at - step] ?? 0) : 0,
            before[at] ?? 0,
            at >= step ? (before[at - step] ?? 0) : 0,
          )
      }

      packedRows.push(packed)
      before = row
    }
  }

  const header = Buffer.alloc(13)

  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([depth, colour, 0, 0, kind.interlaced ? 1 : 0], 8)

  const rows = Buffer.concat(packedRows)
  const data = deflateSync(kind.rows?.(rows) ?? rows)

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    ...(kind.extra ?? []),
    ...(colour === 3
      ? [
          pngChunk(
            'PLTE',
            Buffer.from(
              [255, 255, 255, 15, 118, 110, 217, 119, 6, 19, 78, 74].slice(
                0,
                3 * Math.min(4, highest + 1),
              ),
            ),
          ),
        ]
      : []),
    ...(kind.transparency ? [pngChunk('tRNS', kind.transparency)] : []),
    pngChunk('IDAT', kind.data?.(data) ?? data),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

export interface JpegKind {
  readonly width?: number
  readonly height?: number
  /** One for grey, three for colour, four for CMYK. */
  readonly components?: 1 | 3 | 4
  /** The marker of the frame: 0xc0 baseline, 0xc2 progressive, anything else a rare kind. */
  readonly frame?: number
  readonly precision?: number
  /** The value of the Exif tag that says how the picture has to be turned. */
  readonly orientation?: number
}

function jpegSection(marker: number, body: readonly number[] | Uint8Array): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]),
    Buffer.from(body),
  ])
}

/**
 * A JPEG of one flat colour. Every block carries its mean and nothing else,
 * and every mean but the first is the one before: two bits a block.
 */
export function jpegPicture(kind: JpegKind = {}): Buffer {
  const { width, height, components, frame, precision } = {
    ...a4,
    components: 3 as const,
    frame: 0xc0,
    precision: 8,
    ...kind,
  }
  const progressive = frame === 0xc2
  const ids = Array.from({ length: components }, (_, index) => index + 1)
  const blocks = Math.ceil(width / 8) * Math.ceil(height / 8)
  // The mean of the first block of each component: "10", then eight bits.
  // After every mean of a baseline scan one zero says that nothing follows.
  const closing = progressive ? '' : '0'
  const first = ids.map((id) => `10${id === 1 ? '11000000' : '10010000'}${closing}`).join('')
  const bits = Buffer.alloc(
    Math.ceil((first.length + (blocks - 1) * components * (progressive ? 1 : 2)) / 8),
  )

  for (const [index, bit] of [...first].entries()) {
    if (bit === '1') {
      bits[index >> 3] = (bits[index >> 3] ?? 0) | (128 >> (index & 7))
    }
  }

  const exif =
    kind.orientation === undefined
      ? []
      : [
          jpegSection(0xe1, [
            ...Buffer.from('Exif\0\0MM\0*', 'latin1'),
            ...[0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, kind.orientation, 0, 0],
            ...[0, 0, 0, 0],
          ]),
        ]

  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...exif,
    jpegSection(0xdb, [0, ...Array.from({ length: 64 }, () => 4)]),
    jpegSection(frame, [
      precision,
      height >> 8,
      height & 255,
      width >> 8,
      width & 255,
      components,
      ...ids.flatMap((id) => [id, 0x11, 0]),
    ]),
    // The means: "0" for no change, "10" for one of eight bits. The rest: "0" for nothing.
    jpegSection(0xc4, [0x00, 1, 1, ...Array.from({ length: 14 }, () => 0), 0, 8]),
    jpegSection(0xc4, [0x10, 1, ...Array.from({ length: 15 }, () => 0), 0]),
    jpegSection(0xda, [components, ...ids.flatMap((id) => [id, 0]), 0, progressive ? 0 : 63, 0]),
    bits,
    Buffer.from([0xff, 0xd9]),
  ])
}
