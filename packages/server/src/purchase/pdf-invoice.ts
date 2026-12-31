import { AsyncLocalStorage } from 'node:async_hooks'
import { inflateSync } from 'node:zlib'

import {
  decodePDFRawStream,
  PDFArray,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
} from '@cantoo/pdf-lib'

import { largestInvoiceXmlBytes, UnreadableInvoice } from './invoice-xml.js'

/**
 * The invoice inside the PDF of ZUGFeRD and Factur-X (#337), out of a file
 * somebody else made.
 *
 * Half a megabyte of PDF can hold half a gigabyte of nothing: what is packed
 * in it is unpacked within a budget, and of the papers attached only the one
 * that is the invoice. How long that takes is up to the file, so it is done
 * in a process that can be ended (`read-received.ts`), and only there.
 */

/**
 * The names an invoice has inside a PDF: ZUGFeRD from 2.1 and Factur-X, an
 * XRechnung in its own profile, and ZUGFeRD 2.0. Where a PDF carries several,
 * the first in this order is the invoice.
 */
const embeddedNames = ['factur-x.xml', 'xrechnung.xml', 'zugferd-invoice.xml']

/** The most entries looked at among the attached papers: a tree may lead in a circle. */
const mostEntries = 10_000

interface Budget {
  left: number
}

const budget = new AsyncLocalStorage<Budget>()

class TooMuchPacked extends Error {}

/**
 * Every stream the library unpacks grows through this one function. Counted
 * there, the budget holds for a file however it names its streams; without a
 * budget, as for the PDFs OpenGewerk writes itself, nothing changes.
 */
function countUnpacking(): void {
  type Growing = { ensureBuffer?: (requested: number) => Uint8Array }

  const sample = PDFContext.create().flateStream('.') as PDFRawStream
  let owner = decodePDFRawStream(sample) as unknown as Growing | null

  while (owner !== null && !Object.hasOwn(owner, 'ensureBuffer')) {
    owner = Object.getPrototypeOf(owner) as Growing | null
  }

  const grow = owner?.ensureBuffer

  if (!owner || !grow) {
    throw new Error('The PDF library unpacks its streams another way than this one counts.')
  }

  owner.ensureBuffer = function (this: { buffer: Uint8Array }, requested: number) {
    const held = budget.getStore()
    const before = this.buffer.byteLength

    // A buffer that grows at least doubles, however little is asked for.
    if (held !== undefined && requested > before) {
      held.left -= Math.max(requested - before, before)

      if (held.left < 0) {
        throw new TooMuchPacked('The file holds more than its budget once it is unpacked.')
      }
    }

    return grow.call(this, requested)
  }
}

countUnpacking()

/** The XML of the invoice in a PDF, or `UnreadableInvoice` with the reason there is none. */
export async function invoiceInPdf(pdf: Uint8Array, held: Budget): Promise<Uint8Array> {
  let looked: AttachedPapers

  try {
    looked = attachedPapers(
      await budget.run(held, () => PDFDocument.load(pdf, { updateMetadata: false })),
    )
  } catch {
    throw held.left < 0
      ? tooLarge()
      : new UnreadableInvoice(
          'Das PDF lässt sich nicht öffnen. Ist es mit einem Passwort geschützt, bitte eine Fassung ohne anfordern.',
        )
  }

  // The library goes on past a stream it cannot unpack.
  if (held.left < 0) {
    throw tooLarge()
  }

  for (const name of embeddedNames) {
    const found = looked.papers.find((each) => each.names.includes(name))

    if (found) {
      return unpacked(found.paper, held)
    }
  }

  throw new UnreadableInvoice(
    looked.all
      ? 'In diesem PDF steckt keine E-Rechnung. Es ist eine gewöhnliche Rechnung als PDF.'
      : 'Das PDF listet mehr Dateien auf, als OpenGewerk durchsucht. Bitte die XML-Datei der E-Rechnung anfordern.',
  )
}

const tooLarge = () =>
  new UnreadableInvoice(
    'Das PDF ist ausgepackt viel größer als eine Rechnung und wird nicht gelesen.',
  )

interface AttachedPaper {
  /** What it is called: the names of the file, and the key it is listed under. */
  readonly names: readonly string[]
  readonly paper: PDFDict
}

interface AttachedPapers {
  readonly papers: readonly AttachedPaper[]
  /** Whether that is all of them, and not only as many as anybody looks through. */
  readonly all: boolean
}

/**
 * The papers attached to a document, out of the whole tree of names and the
 * list of associated files, each with every name it has. Nothing of them is
 * unpacked, and one that is broken keeps nobody from the others. Every entry
 * looked up counts, whether it is a paper, a branch or neither.
 */
function attachedPapers(document: PDFDocument): AttachedPapers {
  const papers: AttachedPaper[] = []
  const seen = new Set<PDFDict>()
  const waiting: PDFDict[] = []
  let left = mostEntries
  const take = (key: unknown, paper: unknown) => {
    if (paper instanceof PDFDict) {
      papers.push({ names: namesOf(key, paper), paper })
    }
  }
  const visit = (node: unknown) => {
    if (node instanceof PDFDict && !seen.has(node)) {
      seen.add(node)
      waiting.push(node)
    }
  }
  /** The entries of a list, as many as are left to look at. */
  const each = (list: unknown, step: number, look: (at: number, list: PDFArray) => void) => {
    if (list instanceof PDFArray) {
      for (let at = 0; at + step <= list.size() && left > 0; at += step) {
        left -= 1
        look(at, list)
      }
    }
  }
  const names = document.catalog.lookup(PDFName.of('Names'))

  visit(names instanceof PDFDict ? names.lookup(PDFName.of('EmbeddedFiles')) : undefined)

  for (let node = waiting.pop(); node !== undefined; node = waiting.pop()) {
    each(node.lookup(PDFName.of('Names')), 2, (at, list) => {
      take(list.lookup(at), list.lookup(at + 1))
    })
    each(node.lookup(PDFName.of('Kids')), 1, (at, list) => {
      visit(list.lookup(at))
    })
  }

  each(document.catalog.lookup(PDFName.of('AF')), 1, (at, list) => {
    take(null, list.lookup(at))
  })

  return { papers, all: left > 0 }
}

/** The names of a paper, in small letters: its own first, then the key it is listed under. */
function namesOf(key: unknown, paper: PDFDict): readonly string[] {
  return [paper.lookup(PDFName.of('UF')), paper.lookup(PDFName.of('F')), key].flatMap((each) => {
    if (!(each instanceof PDFString || each instanceof PDFHexString)) {
      return []
    }

    try {
      return [each.decodeText().trim().toLowerCase()]
    } catch {
      return []
    }
  })
}

/**
 * The bytes of a paper: as they lie there, or inflated, up to what an invoice
 * may weigh and to what is left of the budget. They count as well: whoever
 * takes in several files keeps the invoices of all of them until the end.
 */
function unpacked(paper: PDFDict, budget: Budget): Uint8Array {
  const file = paper.lookup(PDFName.of('EF'))
  const stream =
    file instanceof PDFDict
      ? [file.lookup(PDFName.of('F')), file.lookup(PDFName.of('UF'))].find(
          (each) => each instanceof PDFRawStream,
        )
      : undefined

  if (stream === undefined) {
    throw damaged()
  }

  const packed = packingOf(stream)

  if (packed === 'other') {
    throw damaged()
  }

  const bytes = packed === 'none' ? stream.contents : inflated(stream.contents, budget)

  if (bytes.byteLength > budget.left) {
    throw tooLarge()
  }

  budget.left -= bytes.byteLength

  return bytes
}

function inflated(packed: Uint8Array, budget: Budget): Uint8Array {
  const most = Math.min(largestInvoiceXmlBytes, budget.left)

  try {
    // At least one byte: the library takes no zero.
    const bytes = inflateSync(packed, { maxOutputLength: Math.max(1, most) })

    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  } catch (error) {
    if (error instanceof RangeError) {
      // Unpacked up to there all the same, which the next file pays as well.
      budget.left -= most

      throw tooLarge()
    }

    throw damaged()
  }
}

const damaged = () =>
  new UnreadableInvoice(
    'Die E-Rechnung in diesem PDF ist beschädigt oder so gepackt, dass OpenGewerk sie nicht liest. Bitte die XML-Datei anfordern.',
  )

/** How a stream is packed: not at all, with Flate as every program does, or another way. */
function packingOf(stream: PDFRawStream): 'none' | 'flate' | 'other' {
  const filter = stream.dict.lookup(PDFName.of('Filter'))
  const filters =
    filter instanceof PDFArray
      ? Array.from({ length: Math.min(filter.size(), 2) }, (_, at) => filter.lookup(at))
      : filter === undefined
        ? []
        : [filter]

  if (filters.length === 0) {
    return 'none'
  }

  // A predictor is for pictures and tables, and no program puts one on a file.
  return filters.length === 1 &&
    (filters[0] === PDFName.of('FlateDecode') || filters[0] === PDFName.of('Fl')) &&
    stream.dict.lookup(PDFName.of('DecodeParms')) === undefined
    ? 'flate'
    : 'other'
}
