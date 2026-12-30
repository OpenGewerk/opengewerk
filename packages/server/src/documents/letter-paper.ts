import {
  type PDFContext,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFPage,
  PDFRawStream,
  PDFRef,
} from '@cantoo/pdf-lib'
import {
  type DocumentContent,
  largestLetterPaperBytes,
  type LetterPaperLayout,
} from '@opengewerk/domain'

import { withLegalPages } from './legal-graphics.js'
import {
  type EmbeddablePicture,
  LetterPaperRefused,
  readLetterPaper,
} from './letter-paper-image.js'
import { hasAnnexes, legalPagesOf, withoutPaperMark } from './template.js'

/**
 * The letter paper of a business behind the pages of a printed document
 * (#1411).
 *
 * Laid under after printing and not as a picture in the page: what stands in
 * a page of Chromium ends at its margins, and the footer lives in one of them.
 * Here it goes into the file once, and every page draws it before anything
 * else. A stream of its own at the front, because what Chromium wrote changes
 * how things are drawn, and whatever comes after it would lie over the text.
 */

/** What the picture is called among the resources of a page. */
const pictureName = 'OpenGewerkPaper'

/** The pages of a print that carry no letter paper, by their place in the file. */
export interface PagesWithoutPaper {
  /** Every page after the first. */
  readonly following: boolean
  /** From this name of a place on, see `withoutPaperMark`, or null for none. */
  readonly fromMark: string | null
  /** So many at the end, which are swapped for pages the law prescribes. */
  readonly last: number
}

const noPages: PagesWithoutPaper = { following: false, fromMark: null, last: 0 }

/**
 * A printed PDF with the picture behind its pages, to the edge of each.
 * Everything Chromium wrote stays as it is, byte for byte.
 */
export async function withLetterPaper(
  printed: Uint8Array,
  picture: Uint8Array,
  without: PagesWithoutPaper = noPages,
): Promise<Uint8Array> {
  return under(printed, await readLetterPaper(picture, { trusted: true }), without)
}

async function under(
  printed: Uint8Array,
  picture: EmbeddablePicture,
  without: PagesWithoutPaper,
): Promise<Uint8Array> {
  const document = await PDFDocument.load(printed, { updateMetadata: false })
  const pages = document.getPages()
  const papered = pages.slice(
    0,
    Math.min(
      pages.length - without.last,
      without.following ? 1 : pages.length,
      without.fromMark === null ? pages.length : pageOf(document, without.fromMark),
    ),
  )
  const image = embedded(document.context, picture)
  const drawings = new Map<string, PDFRef>()

  for (const page of papered) {
    lieUnder(document.context, page, image, drawings)
  }

  return document.save()
}

/** The picture as an object of the file, in the bytes it was read in. */
function embedded(context: PDFContext, picture: EmbeddablePicture): PDFRef {
  const { width, height, bitsPerComponent, components, palette, filter, data } = picture
  const colours = components === 3 ? 'DeviceRGB' : 'DeviceGray'
  const image = context.stream(data, {
    Type: 'XObject',
    Subtype: 'Image',
    Width: width,
    Height: height,
    BitsPerComponent: bitsPerComponent,
    ColorSpace:
      palette === null
        ? colours
        : [
            'Indexed',
            'DeviceRGB',
            palette.byteLength / 3 - 1,
            context.register(context.stream(palette)),
          ],
    Filter: filter,
    ...(filter === 'FlateDecode'
      ? {
          // The rows as a PNG filters them, which a PDF reads by itself.
          DecodeParms: {
            Predictor: 15,
            Colors: components,
            BitsPerComponent: bitsPerComponent,
            Columns: width,
          },
        }
      : {}),
  })

  return context.register(image)
}

/** Puts the picture in front of everything a page draws, as decoration and no content. */
function lieUnder(
  context: PDFContext,
  page: PDFPage,
  image: PDFRef,
  drawings: Map<string, PDFRef>,
): void {
  const { x, y, width, height } = page.getMediaBox()
  const operators =
    `/Artifact BMC\nq\n${String(width)} 0 0 ${String(height)} ${String(x)} ${String(y)} cm\n` +
    `/${pictureName} Do\nQ\nEMC\n`
  const drawing = drawings.get(operators) ?? context.register(context.stream(operators))

  drawings.set(operators, drawing)

  const contents = page.node.get(PDFName.of('Contents'))
  const before = contents instanceof PDFRef ? context.lookup(contents) : contents
  const streams =
    before instanceof PDFArray ? before.asArray() : contents === undefined ? [] : [contents]

  page.node.set(PDFName.of('Contents'), context.obj([drawing, ...streams]))

  // By hand rather than with the helper of the library, which would wrap the
  // streams of the page into two more of its own.
  const resources = page.node.Resources() ?? context.obj({})
  const pictures = resources.lookupMaybe(PDFName.of('XObject'), PDFDict) ?? context.obj({})

  pictures.set(PDFName.of(pictureName), image)
  resources.set(PDFName.of('XObject'), pictures)
  page.node.set(PDFName.of('Resources'), resources)
}

/** The place of the page a name in the file points to. */
function pageOf(document: PDFDocument, mark: string): number {
  const places = document.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict)
  const place = places?.lookupMaybe(PDFName.of(mark), PDFArray)
  const target = place?.get(0)
  const index = document.getPages().findIndex((page) => page.ref === target)

  if (index === -1) {
    // Better no print than a letter paper behind a label nothing may be added to.
    throw new Error('In dem gedruckten PDF fehlt die Stelle, ab der kein Briefpapier liegt.')
  }

  return index
}

/** The letter paper a print goes on: its picture, and how a document is laid out on it. */
export interface PaperUnderPrint {
  readonly picture: Uint8Array
  readonly layout: LetterPaperLayout
}

/**
 * A finished print of a document: its letter paper under it, and then the
 * pages the law prescribes in place of the empty ones at its end. In this
 * order, so that the letter paper never reaches such a page. Every way a
 * document is printed goes through here, and so do the samples the CI hands
 * to Mustang.
 *
 * The layout comes with the picture and not out of `content`, which a sheet
 * of its own has none of.
 */
export async function finishedPrint(
  printed: Uint8Array,
  paper: PaperUnderPrint | null,
  content: DocumentContent | null,
): Promise<Uint8Array> {
  const legalPages = content === null ? [] : legalPagesOf(content)
  const papered =
    paper === null
      ? printed
      : await withLetterPaper(printed, paper.picture, {
          following: paper.layout.pages === 'first',
          fromMark: content !== null && hasAnnexes(content) ? withoutPaperMark : null,
          last: legalPages.length,
        })

  return withLegalPages(papered, legalPages)
}

/**
 * Checks a picture somebody uploads as a letter paper: reads it
 * (`readLetterPaper`) and lays it under an empty page once, so that what would
 * stop the print of an invoice stops the upload instead. Throws `LetterPaperRefused`.
 */
export async function checkLetterPaper(bytes: Uint8Array): Promise<void> {
  const picture = await readLetterPaper(bytes)

  // Laid out anew, a small file can become many times larger, and it goes into
  // every PDF for good. So what is put there keeps the limit of the upload.
  if (picture.data.byteLength > largestLetterPaperBytes) {
    throw new LetterPaperRefused(
      `Das Bild ist im PDF größer als ${String(largestLetterPaperBytes / 1_000_000)} MB, weil es ` +
        'Transparenz enthält oder zeilenversetzt (interlaced) gespeichert ist. Bitte ohne beides ' +
        'speichern, oder als JPEG.',
    )
  }

  const document = await PDFDocument.create()

  document.addPage([595.92, 841.92])

  try {
    const tried = await PDFDocument.load(await under(await document.save(), picture, noPages))
    const image = tried.getPage(0).node.Resources()?.lookup(PDFName.of('XObject'), PDFDict)

    if (!(image?.lookup(PDFName.of(pictureName)) instanceof PDFRawStream)) {
      throw new Error('The picture is not among the resources of the page.')
    }
  } catch (cause) {
    throw new LetterPaperRefused(
      'Das Bild lässt sich nicht in ein PDF einbetten. Bitte neu exportieren und noch einmal ' +
        'hochladen.',
      { cause },
    )
  }
}
