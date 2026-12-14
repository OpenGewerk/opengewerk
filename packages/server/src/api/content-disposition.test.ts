import { describe, expect, it } from 'vitest'

import { encodedFileName } from './content-disposition.js'

describe('a file name in a Content-Disposition header (#1277)', () => {
  it('encodes what RFC 5987 does not allow in a value, the characters encodeURIComponent leaves too', () => {
    expect(encodedFileName("Widerruf (Muster) zu Angebot AN-2026-0001's *.pdf")).toBe(
      'Widerruf%20%28Muster%29%20zu%20Angebot%20AN-2026-0001%27s%20%2A.pdf',
    )
  })

  it('keeps umlauts as UTF-8 and leaves the characters a value may hold', () => {
    expect(encodedFileName('Prüfbericht_Zähler-1.pdf')).toBe('Pr%C3%BCfbericht_Z%C3%A4hler-1.pdf')
  })
})
