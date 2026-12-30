import type { LetterheadField, LetterPaperLayout } from '@opengewerk/domain'
import { linkTo, request, type RequestedFile, requestFile } from '@opengewerk/platform-web/sync'

/**
 * The letterhead of the business, as the server keeps it.
 *
 * Read and written straight at the route, like the other settings. It is not a
 * record a device carries into a cellar: a document is printed on the server,
 * and the letterhead is only ever changed at a desk.
 */
export type LetterheadView = Readonly<Record<LetterheadField, string | null>> & {
  /**
   * The name of the business, as the top bar and the choice of business show
   * it, and printed when the name for the documents is empty (#276).
   */
  readonly businessName: string
  readonly logo: { readonly mediaType: string; readonly sizeBytes: number } | null
  /** The letter paper in use and the draft that is not (#1411). */
  readonly paper: {
    readonly active: LetterPaperView | null
    readonly draft: LetterPaperView | null
  }
}

/** A letter paper as the server describes it: which picture, and the layout on it. */
export interface LetterPaperView {
  readonly sha256: string
  readonly mediaType: string
  readonly sizeBytes: number
  readonly layout: LetterPaperLayout
}

/** What the letterhead is read under, its logo and its letter paper with it. */
export const letterheadKey = ['letterhead'] as const

const path = '/settings/letterhead'

const logoPath = `${path}/logo`

/**
 * Where the logo can be looked at, for an `<img>` on the settings screen. The
 * size in the address makes a new logo a new address, so the browser does not
 * show the old one from its cache.
 */
export function logoAddress(sizeBytes: number): string {
  return linkTo(`${logoPath}?size=${String(sizeBytes)}`)
}

export function letterhead(): Promise<LetterheadView> {
  return request<LetterheadView>(path)
}

/** The whole letterhead, and the name of the business that goes with it. */
export function saveLetterhead(
  values: Readonly<Record<LetterheadField, string>>,
  businessName: string,
): Promise<LetterheadView> {
  return request<LetterheadView>(path, {
    method: 'PUT',
    body: JSON.stringify({ ...values, businessName }),
  })
}

/**
 * Sends the logo as the image it is. The server reads PNG and JPEG from the
 * bytes and refuses anything else, whatever the type says.
 */
export function uploadLogo(file: Blob): Promise<LetterheadView> {
  return request<LetterheadView>(logoPath, {
    method: 'PUT',
    body: file,
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
  })
}

export function removeLogo(): Promise<LetterheadView> {
  return request<LetterheadView>(logoPath, { method: 'DELETE' })
}

const paperPath = `${path}/paper`

/** Where a letter paper can be looked at. The hash makes a new picture a new address. */
export function paperAddress(which: 'active' | 'draft', paper: LetterPaperView): string {
  return linkTo(`${paperPath}/${which}?v=${paper.sha256}`)
}

/**
 * What a button was pressed for: the picture and the whole layout as they are
 * kept. The server refuses it when somebody else changed them in the meantime.
 */
function seen(paper: LetterPaperView) {
  return { seen: { sha256: paper.sha256, layout: paper.layout } }
}

/** Sends a letter paper as the image it is; it becomes the draft. */
export function uploadPaper(file: Blob): Promise<LetterheadView> {
  return request<LetterheadView>(`${paperPath}/draft`, {
    method: 'PUT',
    body: file,
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
  })
}

/** Lays documents out anew on a letter paper, which makes a draft of it. */
export function changePaperLayout(
  paper: LetterPaperView,
  layout: LetterPaperLayout,
): Promise<LetterheadView> {
  return request<LetterheadView>(`${paperPath}/layout`, {
    method: 'PUT',
    body: JSON.stringify({ ...seen(paper), layout }),
  })
}

/** Uses the draft, drops the draft, or takes the paper in use out of use. */
export function decidePaper(
  what: 'activate' | 'discard' | 'remove',
  paper: LetterPaperView,
): Promise<LetterheadView> {
  return request<LetterheadView>(`${paperPath}/${what}`, {
    method: 'POST',
    body: JSON.stringify(seen(paper)),
  })
}

/** A made up document on a letter paper, laid out like this, as the PDF a real one becomes. */
export function previewPaper(
  paper: LetterPaperView,
  layout: LetterPaperLayout,
): Promise<RequestedFile> {
  const inAddress = (value: unknown) => encodeURIComponent(JSON.stringify(value))

  return requestFile(
    `${paperPath}/preview?seen=${inAddress(seen(paper).seen)}&layout=${inAddress(layout)}`,
    'application/pdf',
  )
}
