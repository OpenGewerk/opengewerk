// Not the whole foundation: a process that reads one invoice would start five times as slow.
import { storedMediaType } from '@opengewerk/platform-server/media-type'

/** The name of a file as somebody outside wrote it, without its folders and what cannot be seen. */
export function plainFileName(name: string): string {
  const last = name.split(/[\\/]/).at(-1) ?? ''
  const plain = [...last.replace(/\p{C}/gu, '').trim()].slice(0, 255).join('')

  return plain === '' ? 'Datei' : plain
}

/**
 * The name with one of these endings, the first of them added where it has
 * none. By the ending a computer decides what it does with a file, and so it
 * says what the file is and not what somebody outside wrote: a script that
 * mentions a PDF is no longer one that starts.
 */
export function endingIn(name: string, endings: readonly [string, ...string[]]): string {
  const plain = plainFileName(name)

  // Also where the name is long enough to be cut: what is left ends in it.
  return endings.some((ending) => plain.toLowerCase().endsWith(`.${ending}`))
    ? plain
    : `${[...plain].slice(0, 240).join('')}.${endings[0]}`
}

const byContent: Readonly<Record<string, readonly [string, ...string[]]>> = {
  'application/pdf': ['pdf'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'image/heic': ['heic'],
  'image/heif': ['heif', 'heic'],
}

/**
 * The name of a paper inside an invoice, by its first bytes. What they do not
 * tell keeps the ending of a kind EN 16931 and XRechnung allow, which a
 * computer opens and does not start; every other one becomes `.bin`.
 */
export const paperName = (name: string, beginning: Uint8Array): string =>
  endingIn(
    name,
    byContent[storedMediaType(beginning, 'application/octet-stream')] ?? [
      'bin',
      'csv',
      'xlsx',
      'ods',
      'xml',
      'txt',
    ],
  )
