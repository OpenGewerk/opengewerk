/**
 * A file name as the value of `filename*` in a Content-Disposition header
 * (RFC 6266 with RFC 5987): UTF-8, percent-encoded. `encodeURIComponent`
 * leaves ' ( ) * as they are, which RFC 5987 does not allow in such a value;
 * a heading or a title with one of them would give a header a strict reader
 * refuses (#1277). One place for every download, so that all of them name
 * their files the same way.
 */
export function encodedFileName(name: string): string {
  return encodeURIComponent(name).replaceAll(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}
