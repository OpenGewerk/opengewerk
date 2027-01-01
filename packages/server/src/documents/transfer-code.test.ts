import {
  decodePDFRawStream,
  PDFArray,
  PDFDocument,
  PDFName,
  type PDFObject,
  type PDFPage,
  PDFRawStream,
  rgb,
} from '@cantoo/pdf-lib'
import {
  type DocumentContent,
  type IssuerContent,
  numberedContent,
  reminderCancellationOf,
  transferText,
} from '@opengewerk/domain'
import { readRendererConfiguration, rendererFor } from '@opengewerk/platform-server'
import {
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  QRCodeReader,
  ResultMetadataType,
  RGBLuminanceSource,
} from '@zxing/library'
import { describe, expect, it } from 'vitest'

import { ciiInvoice } from './cii.js'
import { printJob } from './template.js'
import {
  cancellation,
  cashDiscount,
  content,
  correction,
  finalInvoice,
  issuer,
  item,
  partlyPaid,
} from './test-samples.js'

/**
 * The sentence, the e-invoice and the QR code a customer transfers the money
 * by (#1466, #1468): that all three say the same, and that a reader finds in
 * the code what the document froze. The last part reads it out of the
 * finished PDF and runs against the real renderer, where one is set up, as in
 * the CI job "E-Rechnung gegen KoSIT und Mustang".
 */

const html = (record: DocumentContent) =>
  printJob(record, { logo: null, durabilityLabel: null }).html

/** A picture in shades of grey, a byte for each of its points. */
interface Picture {
  readonly width: number
  readonly height: number
  readonly points: Uint8ClampedArray
}

/** A white picture with rectangles on it, given in its points: a later one covers those before it. */
function drawn(
  width: number,
  height: number,
  squares: readonly {
    readonly x: number
    readonly y: number
    readonly wide: number
    readonly high: number
    readonly dark?: boolean
  }[],
): Picture {
  const points = new Uint8ClampedArray(width * height).fill(255)

  for (const { x, y, wide, high, dark = true } of squares) {
    for (
      let row = Math.max(0, Math.round(y));
      row < Math.min(height, Math.round(y + high));
      row += 1
    ) {
      points.fill(
        dark ? 0 : 255,
        row * width + Math.max(0, Math.round(x)),
        row * width + Math.max(0, Math.min(width, Math.round(x + wide))),
      )
    }
  }

  return { width, height, points }
}

/** What a reader finds in the QR code of a picture and how much of it may go missing, or null where there is none. */
function read({
  width,
  height,
  points,
}: Picture): { readonly said: string; readonly level: unknown } | null {
  const source = new RGBLuminanceSource(points, width, height)

  try {
    const result = new QRCodeReader().decode(
      new BinaryBitmap(new HybridBinarizer(source)),
      new Map([[DecodeHintType.TRY_HARDER, true]]),
    )

    return {
      said: result.getText(),
      level: result.getResultMetadata().get(ResultMetadataType.ERROR_CORRECTION_LEVEL),
    }
  } catch {
    return null
  }
}

/** The code in the page before it is printed, or null where it has none. */
function readInPage(page: string) {
  const svg = /<div class="transfer"><svg [^>]*viewBox="0 0 (\d+) \1".*?<path d="([^"]+)"/su.exec(
    page,
  )

  if (svg === null) {
    return null
  }

  const scale = 4
  const size = Number(svg[1]) * scale

  return read(
    drawn(
      size,
      size,
      [...(svg[2] ?? '').matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(([, x, y]) => ({
        x: Number(x) * scale,
        y: Number(y) * scale,
        wide: scale,
        high: scale,
      })),
    ),
  )
}

const readCode = (picture: Picture) => read(picture)?.said ?? null
const codeInPage = (page: string) => readInPage(page)?.said ?? null

const said = (name: string, amount: string, reference: string, bic = '') =>
  [
    'BCD',
    '002',
    '1',
    'SCT',
    bic,
    name,
    'DE89370400440532013000',
    `EUR${amount}`,
    '',
    '',
    reference,
  ].join('\n')

const payee: IssuerContent = {
  ...issuer,
  name: 'Elektro Müller & Söhne',
  iban: 'DE89 3704 0044 0532 0130 00',
  bic: null,
}

/** An invoice of 45,51 € with the QR code, of a business with umlauts and without a BIC. */
function invoice(change: Partial<DocumentContent> = {}): DocumentContent {
  const record = content(
    { number: null },
    { lines: [item('Steckdose tauschen', 1000, 3_824)], issuer: payee },
  )

  return { ...numberedContent(record, 'RE-2026-0042', true), ...change }
}

/** The same document of a business that has the QR code switched on. */
const withCode = (record: DocumentContent): DocumentContent =>
  numberedContent(record, String(record.number), true)

/** A reminder of 1.142,00 € that asks for 49,61 € on top. */
function reminder(): DocumentContent {
  const claim = { netCents: 4_961, taxCents: 0, grossCents: 4_961, byRate: [] }
  const record = content({ kind: 'dunning_notice', number: null }, { lines: [] })

  const asked: DocumentContent = {
    ...record,
    issuer: payee,
    billed: claim,
    totals: { ...record.totals, ...claim },
    dunning: {
      levelPosition: 2,
      levelName: '1. Mahnung',
      payUntil: '2026-10-16',
      invoices: [
        {
          number: 'RE-2026-0219',
          documentDate: '2026-09-05',
          dueOn: '2026-09-19',
          openCents: 114_200,
          defaultSince: '2026-09-25',
          defaultBy: 'reminder',
          interestDays: 14,
          basisPoints: 1_052,
          interestCents: 461,
          flatSumCents: 4_000,
        },
      ],
      feeCents: 500,
      interestCents: 461,
      flatSumCents: 4_000,
      openCents: 119_161,
    },
  }

  return numberedContent(asked, 'MA-2026-0007', true)
}

describe('what a customer transfers the money by', () => {
  it('is the same number in the sentence, in the e-invoice and in the QR code', () => {
    const record = invoice()
    const page = html(record)

    expect(record.billed.grossCents).toBe(4_551)
    expect(page).toContain(
      'Bitte geben Sie bei der Überweisung die Rechnungsnummer RE-2026-0042 an.',
    )
    expect(ciiInvoice(record, 'en16931')).toContain(
      '<ram:PaymentReference>RE-2026-0042</ram:PaymentReference>',
    )
    expect(codeInPage(page)).toBe(said('Elektro Müller & Söhne', '45.51', 'RE-2026-0042'))
    // At the level the guideline names, also where a better one had room.
    expect(readInPage(page)?.level).toBe('M')
    // And the one that was frozen, whatever else says a number by then.
    const frozen = invoice({ transfer: { reference: 'RE-1', amountCents: 100, code: true } })

    expect(html(frozen)).toContain('die Rechnungsnummer RE-1 an.')
    expect(ciiInvoice(frozen, 'en16931')).toContain('>RE-1</ram:PaymentReference>')
    expect(codeInPage(html(frozen))).toBe(said('Elektro Müller & Söhne', '1.00', 'RE-1'))
  })

  it('names what a final invoice still asks for, and its own number', () => {
    // 10.000,00 € net of work, of which the progress invoices took some off.
    const rest = content(
      { number: 'RE-2026-0077' },
      { lines: [item('Elektroinstallation', 1000, 1_000_000)], deductions: partlyPaid.deductions },
    )
    const { grossCents } = rest.billed

    expect(rest.deductions.length).toBeGreaterThan(0)
    expect(grossCents).toBeGreaterThan(0)
    expect(grossCents).toBeLessThan(1_190_000)
    expect(rest.transfer).toEqual({
      reference: 'RE-2026-0077',
      amountCents: grossCents,
      code: false,
    })
    expect(
      codeInPage(html(withCode(rest)))
        ?.split('\n')
        .slice(7),
    ).toEqual([`EUR${(grossCents / 100).toFixed(2)}`, '', '', 'RE-2026-0077'])
    expect(ciiInvoice(rest, 'xrechnung')).toContain(
      '<ram:PaymentReference>RE-2026-0077</ram:PaymentReference>',
    )
  })

  it('names the whole amount beside a cash discount, and says what to do about it', () => {
    const page = html(withCode(cashDiscount))

    expect(codeInPage(page)).toContain('\nEUR1475.60\n')
    expect(page).toContain('Wenn Sie Skonto abziehen, ändern Sie dort den Betrag.')
    expect(html(invoice())).not.toContain('Skonto')
  })

  it('names all a reminder asks for with its own number, and says how to pay only one invoice', () => {
    const page = html(reminder())

    expect(page).toContain(
      'Bitte geben Sie bei der Überweisung die Nummer MA-2026-0007 an. ' +
        'Zahlen Sie nur eine einzelne Rechnung, geben Sie deren Nummer an.',
    )
    expect(codeInPage(page)).toBe(said('Elektro Müller & Söhne', '1191.61', 'MA-2026-0007'))
  })

  it('is on nothing that asks for no money', () => {
    const { bic: _, ...rest } = payee
    const cancelled = reminderCancellationOf(reminder(), {
      number: 'MA-2026-0009',
      documentDate: '2026-10-12',
      issuer: { ...rest, bic: null },
    })
    const draft = content({ number: null }, { lines: [item('Steckdose', 1000, 3_824)] })
    const quote = content(
      { kind: 'quote', number: 'AN-2026-0001' },
      { lines: [item('Steckdose', 1000, 3_824)] },
    )

    // The final invoice of the samples gives money back.
    for (const without of [finalInvoice, cancellation, correction, cancelled, draft, quote]) {
      const page = html(without)

      expect(without.transfer).toBeNull()
      expect(page).not.toContain('bei der Überweisung')
      expect(codeInPage(page)).toBeNull()
      expect(page).not.toContain('class="transfer"')
    }
  })

  it('has the sentence and no code where the business wants none or has no IBAN', () => {
    const off = invoice({
      transfer: { reference: 'RE-2026-0042', amountCents: 4_551, code: false },
    })
    const withoutAccount = invoice({ issuer: { ...payee, iban: null } })

    for (const record of [off, withoutAccount]) {
      const page = html(record)

      expect(page).toContain(
        transferText(record.kind, record.transfer as NonNullable<typeof record.transfer>),
      )
      expect(page).not.toContain('class="transfer"')
    }
  })
})

type Matrix = readonly [number, number, number, number, number, number]

/** One transformation after another, as a PDF has them. */
const after = (one: Matrix, other: Matrix): Matrix => [
  one[0] * other[0] + one[1] * other[2],
  one[0] * other[1] + one[1] * other[3],
  one[2] * other[0] + one[3] * other[2],
  one[2] * other[1] + one[3] * other[3],
  one[4] * other[0] + one[5] * other[2] + other[4],
  one[4] * other[1] + one[5] * other[3] + other[5],
]

/** The rectangle around something, in points of the picture. */
interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** What a PDF keeps with `q`: how it places and fills, and what of it is seen. */
interface State {
  readonly matrix: Matrix
  readonly dark: boolean
  /** How wide a line is drawn. */
  readonly line: number
  readonly seen: Box
}

/** What two rectangles have in common: nothing where the one ends before the other begins. */
const within = (one: Box, other: Box): Box => ({
  left: Math.max(one.left, other.left),
  top: Math.max(one.top, other.top),
  right: Math.min(one.right, other.right),
  bottom: Math.min(one.bottom, other.bottom),
})

/**
 * The filled rectangles of a page as a picture, twenty points a millimetre: what
 * a QR code is made of, and what may lie over it. Reads the operators that fill
 * a shape or clip to one, and takes a picture, a line and a text for white: a
 * code under one is gone. What lies in a group of its own, as Chromium makes one for what is
 * partly transparent, it does not find at all.
 */
function pictureOf(document: PDFDocument, index: number): Picture {
  const page = document.getPage(index)
  const contents = page.node.Contents()
  const words = (contents instanceof PDFArray ? contents.asArray() : [contents])
    .map((entry) => document.context.lookup(entry) as PDFRawStream)
    .map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1'))
    .join('\n')
    .split(/\s+/)
  const scale = (20 * 25.4) / 72
  const kept: State[] = []
  const squares: { x: number; y: number; wide: number; high: number; dark: boolean }[] = []
  let state: State = {
    matrix: [1, 0, 0, 1, 0, 0],
    dark: true,
    line: 1,
    seen: { left: 0, top: 0, right: Infinity, bottom: Infinity },
  }
  let isClip = false
  let operands: number[] = []
  let shapes: [number, number][][] = []
  let text = { matrix: [1, 0, 0, 1, 0, 0] as Matrix, size: 0, signs: 0 }

  const boxOf = (shape: readonly (readonly [number, number])[]): Box => {
    const placed = shape.map(([x, y]) => after([1, 0, 0, 1, x, y], state.matrix))
    const across = placed.map((each) => each[4] * scale)
    const down = placed.map((each) => (page.getHeight() - each[5]) * scale)

    return {
      left: Math.min(...across),
      top: Math.min(...down),
      right: Math.max(...across),
      bottom: Math.max(...down),
    }
  }
  const paint = (box: Box, dark: boolean) => {
    const { left, top, right, bottom } = within(box, state.seen)

    if (right > left && bottom > top) {
      squares.push({ x: left, y: top, wide: right - left, high: bottom - top, dark })
    }
  }

  for (const word of words) {
    const value = Number(word)

    if (word !== '' && Number.isFinite(value)) {
      operands.push(value)
      continue
    }

    // Chromium writes its text by the glyphs of a font, four digits each.
    for (const [, signs = ''] of word.matchAll(/<([0-9A-Fa-f]+)>/g)) {
      text = { ...text, signs: text.signs + signs.length / 4 }
    }

    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = operands

    if (word === 'q') {
      kept.push(state)
    } else if (word === 'Q') {
      state = kept.pop() ?? state
    } else if (word === 'cm') {
      state = { ...state, matrix: after([a, b, c, d, e, f], state.matrix) }
    } else if (word === 'rg') {
      state = { ...state, dark: a + b + c < 1.5 }
    } else if (word === 'g') {
      state = { ...state, dark: a < 0.5 }
    } else if (word === 'BT') {
      text = { ...text, matrix: [1, 0, 0, 1, 0, 0] }
    } else if (word === 'Td' || word === 'TD') {
      text = { ...text, matrix: after([1, 0, 0, 1, a, b], text.matrix) }
    } else if (word === 'Tf') {
      text = { ...text, size: a }
    } else if (word === 'Tm') {
      text = { ...text, matrix: [a, b, c, d, e, f] }
    } else if (word === 'Tj' || word === 'TJ') {
      // About as wide as its signs are: half as wide as high.
      const corner = (x: number, y: number): [number, number] => {
        const [, , , , across, up] = after([1, 0, 0, 1, x, y], text.matrix)

        return [across, up]
      }

      paint(boxOf([corner(0, 0), corner((text.signs * text.size) / 2, text.size * 0.7)]), false)
      text = { ...text, signs: 0 }
    } else if (word === 'w') {
      state = { ...state, line: a }
    } else if (word === 'm') {
      shapes.push([[a, b]])
    } else if (word === 'l') {
      shapes.at(-1)?.push([a, b])
    } else if (['c', 'v', 'y'].includes(word)) {
      // A curve stays between its points.
      shapes.at(-1)?.push([a, b], [c, d], ...(word === 'c' ? [[e, f] as [number, number]] : []))
    } else if (word === 're') {
      shapes.push([
        [a, b],
        [a + c, b + d],
      ])
    } else if (word === 'Do') {
      // A picture fills the square of one by one, wherever that is placed.
      paint(
        boxOf([
          [0, 0],
          [1, 1],
        ]),
        false,
      )
    } else if (word === 'W' || word === 'W*') {
      isClip = true
    } else if ([...fills, ...strokes, 'n'].includes(word)) {
      const boxes = shapes.map(boxOf)

      for (const box of fills.includes(word) ? boxes : []) {
        paint(box, state.dark)
      }

      // A line covers what is under it, and may be as wide as the page. All that it goes
      // around counts as covered: rather a code too few is read than one that is not there.
      for (const shape of strokes.includes(word) ? shapes : []) {
        const wide = state.line / 2

        paint(
          boxOf(
            shape.flatMap(([x, y]) => [
              [x - wide, y - wide] as const,
              [x + wide, y + wide] as const,
            ]),
          ),
          false,
        )
      }

      // Chromium clips to one rectangle. Between several this would see what is not there.
      if (isClip) {
        if (boxes.length > 1) {
          throw new Error('clips to more than one shape, which is not read here')
        }

        const around: Box = {
          left: Math.min(...boxes.map((box) => box.left)),
          top: Math.min(...boxes.map((box) => box.top)),
          right: Math.max(...boxes.map((box) => box.right)),
          bottom: Math.max(...boxes.map((box) => box.bottom)),
        }

        state = { ...state, seen: within(state.seen, around) }
        isClip = false
      }

      shapes = []
    } else if (unread.includes(word)) {
      throw new Error(`paints with ${word}, which is not read here`)
    }

    operands = []
  }

  return drawn(Math.round(page.getWidth() * scale), Math.round(page.getHeight() * scale), squares)
}

/** What fills a shape in a PDF, alone or with a line around it. */
const fills = ['f', 'F', 'f*', 'B', 'B*', 'b', 'b*']

/** What draws a line along a shape, alone or with the shape filled. */
const strokes = ['S', 's', 'B', 'B*', 'b', 'b*']

/** What paints or sets a color in a way that is not read here. */
const unread = ['sh', 'k', 'sc', 'scn', 'BI', "'", '"']

/** A picture of one point, white and with nothing to see through it. */
const aWhitePicture =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4//8/AAX+Av4zEpUUAAAAAElFTkSuQmCC'

describe.runIf(process.env['RENDERER_URL'])('the QR code in the finished PDF', () => {
  const render = rendererFor(readRendererConfiguration())

  it.each([
    ['of an invoice', invoice()],
    ['of a reminder', reminder()],
    ['with a BIC', invoice({ issuer: { ...payee, bic: 'COBADEFFXXX' } })],
    [
      // The most the guideline allows, whose squares are the smallest, beside a
      // number no line has room for: it must not push the code off the page.
      'with as much as goes in',
      invoice({
        issuer: { ...payee, name: 'ü'.repeat(70) },
        transfer: { reference: 'R'.repeat(140), amountCents: 14_550, code: true },
      }),
    ],
  ])('says what was frozen, %s', async (_, record) => {
    const pdf = await PDFDocument.load(
      await render(printJob(record, { logo: null, durabilityLabel: null })),
    )
    const found = pdf
      .getPages()
      .map((_page, index) => readCode(pictureOf(pdf, index)))
      .filter((code) => code !== null)
    const { reference, amountCents } = record.transfer as NonNullable<typeof record.transfer>

    expect(found).toEqual([
      said(
        record.issuer.name,
        (amountCents / 100).toFixed(2),
        reference,
        record.issuer.bic ?? undefined,
      ),
    ])
  })

  it('is not read where the page is clipped to nothing, nor guessed between two clips', async () => {
    const made = await render(printJob(invoice(), { logo: null, durabilityLabel: null }))
    const clippedTo = async (clip: string) => {
      const pdf = await PDFDocument.load(made)
      const { node } = pdf.getPage(0)
      const contents = node.Contents()

      expect(contents).toBeDefined()
      node.set(
        PDFName.of('Contents'),
        pdf.context.obj([
          pdf.context.register(pdf.context.flateStream(`${clip} W n `)),
          ...(contents instanceof PDFArray
            ? contents.asArray()
            : [node.get(PDFName.of('Contents')) as PDFObject]),
        ]),
      )

      return pdf
    }

    expect(readCode(pictureOf(await clippedTo('0 0 600 850 re'), 0))).not.toBeNull()
    expect(readCode(pictureOf(await clippedTo('0 0 0 0 re'), 0))).toBeNull()

    const margins = await clippedTo('0 0 10 850 re 590 0 10 850 re')

    expect(() => pictureOf(margins, 0)).toThrow('more than one shape')
  })

  it('is not read where something lies over it, or where it is not to be seen', async () => {
    const job = printJob(invoice(), { logo: null, durabilityLabel: null })
    const made = await render(job)

    expect(readCode(pictureOf(await PDFDocument.load(made), 0))).not.toBeNull()

    for (const cover of [
      (page: PDFPage) => {
        page.drawRectangle({ width: 600, height: 850, color: rgb(1, 1, 1) })
      },
      (page: PDFPage) => {
        // Filled and drawn around in one.
        const white = rgb(1, 1, 1)

        page.drawRectangle({
          width: 600,
          height: 850,
          color: white,
          borderColor: white,
          borderWidth: 1,
        })
      },
      (page: PDFPage) => {
        // A line as wide as the page is high.
        const [start, end] = [
          { x: 0, y: 425 },
          { x: 600, y: 425 },
        ]

        page.drawLine({ start, end, thickness: 850, color: rgb(1, 1, 1) })
      },
      (page: PDFPage) => {
        page.drawText('M'.repeat(40), { x: 0, y: 0, size: 850, color: rgb(1, 1, 1) })
      },
      async (page: PDFPage) => {
        page.drawImage(await page.doc.embedPng(aWhitePicture), { width: 600, height: 850 })
      },
    ]) {
      const pdf = await PDFDocument.load(made)

      await cover(pdf.getPage(0))
      expect(readCode(pictureOf(await PDFDocument.load(await pdf.save()), 0))).toBeNull()
    }

    const hidden = await render({
      ...job,
      html: job.html.replace('</head>', '<style>.transfer { opacity: 0 }</style></head>'),
    })

    expect(readCode(pictureOf(await PDFDocument.load(hidden), 0))).toBeNull()
  })
})
