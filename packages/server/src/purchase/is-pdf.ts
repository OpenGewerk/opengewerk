/** Whether the file is a PDF, whose mark may stand behind a few other bytes. */
export function isPdf(bytes: Uint8Array): boolean {
  const beginning = new TextDecoder('latin1').decode(bytes.subarray(0, 1024))

  // An XML may speak of a PDF at its beginning and is none.
  return beginning.includes('%PDF-') && !/^(?:\u00ef\u00bb\u00bf)?\s*</.test(beginning)
}
